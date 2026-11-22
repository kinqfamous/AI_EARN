'use client';

import { useEffect, useRef, useState } from 'react';
import { ChatRequestError, deletePersistentConversation, getPersistentChatHistory, getServerChatState, importPersistentChatHistory, streamChat, type ChatContextMessage } from '@/lib/chat/client';
import { DEVELOPMENT_USER_ID, localChatStorage, newChatId } from '@/lib/chat/local-storage';
import { getAuthSession, subscribeAuthState } from '@/lib/supabase/auth';
import { contextForChatRequest, latestTwoMessages, messagesForConversation } from '@/lib/chat/selectors';
import type { ChatMessage, Conversation, DailyChatSnapshot } from '@/lib/chat/types';

const localUtcDay = () => new Date().toISOString().slice(0, 10);
const currentLocalUserId = () => getAuthSession()?.user?.id ?? DEVELOPMENT_USER_ID;
const now = () => new Date().toISOString();
function recoverInterrupted(snapshot: DailyChatSnapshot): DailyChatSnapshot {
  const messages = snapshot.messages.map((message) => {
    if ((message.status !== 'pending' && message.status !== 'streaming') || Date.now() - Date.parse(message.createdAt) < 5 * 60_000) return message;
    const failed = { ...message, status: 'failed' as const };
    localChatStorage.upsertMessage(failed);
    return failed;
  });
  return { ...snapshot, messages };
}

export function useDailyChat(onCompleted: (diamondsCredited: number) => void, onEligibilityChanged: () => void, enabled: boolean) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState('');
  const serverDay = useRef<{ day: string; browserDay: string } | null>(null);
  const userIdRef = useRef(currentLocalUserId());
  const conversationsRef = useRef(conversations);
  const messagesRef = useRef(messages);
  const activeRef = useRef(activeConversationId);
  const generatingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const daySyncSequence = useRef(0);
  const daySyncInFlight = useRef<Promise<void> | null>(null);
  const historyLoadSequence = useRef(0);

  const saveConversation = (conversation: Conversation) => {
    localChatStorage.upsertConversation(conversation);
    conversationsRef.current = [conversation, ...conversationsRef.current.filter((item) => item.id !== conversation.id)]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    setConversations(conversationsRef.current);
  };

  const saveMessage = (message: ChatMessage) => {
    localChatStorage.upsertMessage(message);
    const index = messagesRef.current.findIndex((item) => item.id === message.id);
    messagesRef.current = index < 0
      ? [...messagesRef.current, message]
      : messagesRef.current.map((item) => item.id === message.id ? message : item);
    setMessages(messagesRef.current);
  };

  const installSnapshot = (snapshot: DailyChatSnapshot) => {
    const recovered = recoverInterrupted(snapshot);
    for (const conversation of recovered.conversations) localChatStorage.upsertConversation(conversation);
    for (const message of recovered.messages) localChatStorage.upsertMessage(message);
    conversationsRef.current = recovered.conversations;
    messagesRef.current = recovered.messages;
    const selected = recovered.conversations.find((item) => item.id === activeRef.current) ?? recovered.conversations[0];
    activeRef.current = selected?.id ?? null;
    setConversations(recovered.conversations);
    setMessages(recovered.messages);
    setActiveConversationId(activeRef.current);
  };

  const loadPersistentHistory = async (userId: string) => {
    const sequence = ++historyLoadSequence.current;
    const local = recoverInterrupted(localChatStorage.getRecent(userId));
    if (sequence === historyLoadSequence.current) installSnapshot(local);
    try {
      let remote = await getPersistentChatHistory();
      if (sequence !== historyLoadSequence.current || userId !== userIdRef.current) return;
      if (!remote.legacyImportComplete && local.conversations.length) {
        const existingIds = new Set(remote.conversations.map((conversation) => conversation.id));
        const missing = local.conversations.filter((conversation) => !existingIds.has(conversation.id));
        if (missing.length) {
          const ids = new Set(missing.map((conversation) => conversation.id));
          await importPersistentChatHistory({ conversations: missing, messages: local.messages.filter((message) => ids.has(message.conversationId)) });
          remote = await getPersistentChatHistory();
        }
      }
      if (sequence === historyLoadSequence.current && userId === userIdRef.current) {
        const localConversationIds = new Set(local.conversations.map(item => item.id));
        const localMessageIds = new Set(local.messages.map(item => item.id));
        const conversations = new Map(remote.conversations.map(item => [item.id, item]));
        for (const item of conversationsRef.current) {
          if (!conversations.has(item.id) && (item.source === 'draft' || item.source === 'unverified' || !localConversationIds.has(item.id))) {
            conversations.set(item.id, item);
          }
        }
        const messages = new Map(remote.messages.map(item => [item.id, item]));
        for (const item of messagesRef.current) {
          if (!conversations.has(item.conversationId) || messages.get(item.id)?.status === 'complete') continue;
          const source = conversations.get(item.conversationId)?.source;
          if (source === 'draft' || source === 'unverified' || item.status !== 'complete' || !localMessageIds.has(item.id)) {
            messages.set(item.id, item);
          }
        }
        installSnapshot({ conversations: [...conversations.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
          messages: [...messages.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)) });
      }
    } catch (cause) {
      if (sequence === historyLoadSequence.current && userId === userIdRef.current && !generatingRef.current) {
        setError(cause instanceof Error ? cause.message : 'Your saved chat history could not be loaded.');
      }
    }
  };

  const currentDay = () => {
    const browserDay = localUtcDay();
    return serverDay.current?.browserDay === browserDay ? serverDay.current.day : browserDay;
  };

  const syncServerDay = () => {
    if (daySyncInFlight.current) return;
    const requestedUserId = currentLocalUserId();
    const sequence = ++daySyncSequence.current;
    const browserDay = localUtcDay();
    const request = getServerChatState().then(state => {
      if (sequence === daySyncSequence.current && requestedUserId === currentLocalUserId() && browserDay === localUtcDay()) {
        serverDay.current = { day: state.utcDate, browserDay };
      }
    }).catch(() => { /* The POST verifies the UTC day independently. */ }).finally(() => {
      if (daySyncInFlight.current === request) daySyncInFlight.current = null;
    });
    daySyncInFlight.current = request;
  };

  const invalidatePendingLoads = () => { ++historyLoadSequence.current; ++daySyncSequence.current; };
  useEffect(() => {
    if (!enabled) { abortRef.current?.abort(); return; }
    userIdRef.current = currentLocalUserId();
    void loadPersistentHistory(userIdRef.current);
    void syncServerDay();
    const syncLocalUser = () => {
      const nextUserId = currentLocalUserId();
      if (nextUserId === userIdRef.current) return;
      abortRef.current?.abort();
      finishGeneration();
      userIdRef.current = nextUserId;
      ++daySyncSequence.current;
      daySyncInFlight.current = null;
      serverDay.current = null;
      setError('');
      if (nextUserId !== DEVELOPMENT_USER_ID) { void loadPersistentHistory(nextUserId); void syncServerDay(); }
      else installSnapshot({ conversations: [], messages: [] });
    };
    const unsubscribe = subscribeAuthState(syncLocalUser);
    const onVisibility = () => { if (document.visibilityState === 'visible') { syncLocalUser(); void syncServerDay(); } };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onVisibility);
    return () => { unsubscribe(); document.removeEventListener('visibilitychange', onVisibility); window.removeEventListener('online', onVisibility); abortRef.current?.abort(); invalidatePendingLoads(); daySyncInFlight.current = null; };
    // The chat store intentionally lives once in the app shell.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  const finishGeneration = () => { abortRef.current = null; generatingRef.current = false; setIsGenerating(false); };

  const requestAnswer = async (conversation: Conversation, userMessage: ChatMessage, restoreDraft?: () => void) => {
    const requestDay = conversation.utcDate;
    const requestUser = userIdRef.current;
    const assistantMessage: ChatMessage = { id: userMessage.assistantMessageId ?? newChatId(), conversationId: conversation.id, role: 'assistant', content: '', createdAt: now(), status: 'streaming' };
    saveMessage(assistantMessage);
    const conversationMessages = messagesRef.current.filter((message) => message.conversationId === conversation.id);
    const bounded: ChatContextMessage[] = contextForChatRequest(conversationMessages, userMessage.id);
    const controller = new AbortController();
    let timedOut = false;
    const timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, 90_000);
    abortRef.current = controller;
    const isCurrent = () => abortRef.current === controller && requestUser === currentLocalUserId();
    setError('');
    let diamondsCredited = 0;
    let historySaved = false;
    try {
      await streamChat({
        conversationId: conversation.id, chatRequestId: userMessage.id, assistantMessageId: assistantMessage.id,
        utcDate: requestDay, conversationTitle: conversation.title, conversationCreatedAt: conversation.createdAt,
        userMessageCreatedAt: userMessage.createdAt, messages: bounded,
        ...(userMessage.promptLaunchId ? { promptLaunchId: userMessage.promptLaunchId } : {}),
      }, controller.signal, (event) => {
        if (!isCurrent()) return;
        if (event.event === 'chunk') {
          const text = typeof event.data.text === 'string' ? event.data.text : '';
          if (!text) return;
          const current = messagesRef.current.find((message) => message.id === assistantMessage.id) ?? assistantMessage;
          saveMessage({ ...current, content: current.content + text, status: 'streaming' });
        } else if (event.event === 'done' && typeof event.data.diamondsCredited === 'number' && Number.isSafeInteger(event.data.diamondsCredited) && event.data.diamondsCredited >= 0) {
          diamondsCredited = event.data.diamondsCredited;
          historySaved = event.data.historySaved === true;
        }
      });
      if (!isCurrent()) return;
      const result = messagesRef.current.find((message) => message.id === assistantMessage.id) ?? assistantMessage;
      if (!result.content.trim()) throw new ChatRequestError('Gemini returned an empty response. Please retry.', 'EMPTY_RESPONSE');
      const completedAssistant = { ...result, status: 'complete' as const };
      const completedUser = { ...userMessage, status: 'complete' as const };
      saveMessage(completedAssistant);
      saveMessage(completedUser);
      if (historySaved) saveConversation({ ...conversation, source: 'verified' });
      else {
        saveConversation({ ...conversation, source: 'unverified' });
        setError('Your reply was completed, but account history could not be saved. Keep this browser open and contact support if it continues.');
      }
      onCompleted(diamondsCredited);
    } catch (failure) {
      if (!isCurrent()) return;
      const stopped = controller.signal.aborted && !timedOut;
      const current = messagesRef.current.find((message) => message.id === assistantMessage.id) ?? assistantMessage;
      saveMessage({ ...current, status: stopped ? 'stopped' : 'failed' });
      saveMessage({ ...userMessage, status: stopped ? 'stopped' : 'failed' });
      const code = failure instanceof ChatRequestError ? failure.code : undefined;
      if (code && ['DAILY_CHAT_LIMIT', 'FREE_ROLLING_CAP', 'REWARD_CAPACITY_EXHAUSTED', 'DAY_CHANGED'].includes(code)) {
        onEligibilityChanged();
        restoreDraft?.();
      }
      if (code === 'DAY_CHANGED') {
        ++daySyncSequence.current;
        serverDay.current = { day: failure instanceof ChatRequestError && failure.utcDate ? failure.utcDate : localUtcDay(), browserDay: localUtcDay() };
      }
      if (!stopped) {
        const requestId = failure instanceof ChatRequestError ? failure.requestId : undefined;
        const message = timedOut ? 'Chat took too long to respond. Retry this message.' :
          failure instanceof ChatRequestError ? failure.message : 'The chat connection was interrupted. Retry this message.';
        setError(requestId ? `${message} (Reference: ${requestId})` : message);
      }
      if (code === 'CHAT_ALREADY_REWARDED' || code === 'CHAT_COMPLETION_UNCONFIRMED' ||
          code === 'INCOMPLETE_STREAM' || code === 'PROMPT_LAUNCH_UNAVAILABLE' || (code === undefined && !stopped)) {
        const remote = await getPersistentChatHistory().catch(() => null);
        if (!isCurrent()) return;
        const completed = remote?.messages.find(item => item.id === userMessage.id && item.status === 'complete');
        const reply = remote?.messages.find(item => item.id === assistantMessage.id && item.status === 'complete');
        if (completed && reply) {
          saveConversation({ ...conversation, source: 'verified' });
          saveMessage(completed);
          saveMessage(reply);
          setError('');
          onCompleted(0);
        } else if (code === 'CHAT_ALREADY_REWARDED') {
          onCompleted(0);
        }
      }
    } finally {
      window.clearTimeout(timer);
      if (abortRef.current === controller) finishGeneration();
    }
  };

  // The POST reserves capacity before generation. Browser history and dashboard
  // reads can lag a concurrent reservation and are display data only.
  const sendMessage = (rawText: string, promptLaunchId?: string, restoreDraft?: () => void): boolean => {
    const content = rawText.trim();
    if (!enabled || !content || generatingRef.current || userIdRef.current !== currentLocalUserId()) return false;
    if (content.length > 3_000) { setError('Please keep your message under 3,000 characters.'); return false; }
    generatingRef.current = true;
    setIsGenerating(true);
    const today = currentDay();
    const existing = conversationsRef.current.find((conversation) => conversation.id === activeRef.current && conversation.utcDate === today && (conversation.source === 'verified' || conversation.source === 'draft'));
    const time = now();
    const conversation: Conversation = existing
      ? { ...existing, updatedAt: time }
      : { id: newChatId(), userId: userIdRef.current, title: content.slice(0, 48), utcDate: today, createdAt: time, updatedAt: time, source: 'draft' };
    saveConversation(conversation);
    activeRef.current = conversation.id;
    setActiveConversationId(conversation.id);
    const userMessage: ChatMessage = { id: promptLaunchId ?? newChatId(), conversationId: conversation.id,
      role: 'user', content, createdAt: time, status: 'pending', assistantMessageId: newChatId(), ...(promptLaunchId ? { promptLaunchId } : {}) };
    saveMessage(userMessage);
    void requestAnswer(conversation, userMessage, restoreDraft);
    return true;
  };

  const retryMessage = async (userMessageId: string): Promise<void> => {
    if (!enabled || generatingRef.current || userIdRef.current !== currentLocalUserId()) return;
    const message = messagesRef.current.find((item) => item.id === userMessageId);
    if (!message || message.role !== 'user' || !['failed', 'stopped'].includes(message.status)) return;
    const conversation = conversationsRef.current.find((item) => item.id === message.conversationId && item.utcDate === currentDay() &&
      (item.source === 'verified' || item.source === 'draft'));
    if (!conversation) { setError('This message cannot be retried in the current UTC day.'); return; }
    generatingRef.current = true;
    setIsGenerating(true);
    const pending = { ...message, status: 'pending' as const, assistantMessageId: message.assistantMessageId ?? newChatId() };
    saveMessage(pending);
    await requestAnswer(conversation, pending);
  };

  const stopGeneration = () => abortRef.current?.abort();
  const newChat = () => { stopGeneration(); activeRef.current = null; setActiveConversationId(null); setError(''); };
  const selectConversation = (id: string) => { if (conversationsRef.current.some((item) => item.id === id)) { activeRef.current = id; setActiveConversationId(id); setError(''); } };
  const deleteConversation = async (id: string) => {
    if (activeRef.current === id) stopGeneration();
    const conversation = conversationsRef.current.find((item) => item.id === id);
    try { await deletePersistentConversation(id, conversation?.source === 'draft' ? 'verified' : conversation?.source); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'This conversation could not be deleted.'); return; }
    localChatStorage.deleteConversation(id);
    conversationsRef.current = conversationsRef.current.filter((item) => item.id !== id);
    messagesRef.current = messagesRef.current.filter((item) => item.conversationId !== id);
    setConversations(conversationsRef.current);
    setMessages(messagesRef.current);
    if (activeRef.current === id) { activeRef.current = conversationsRef.current[0]?.id ?? null; setActiveConversationId(activeRef.current); }
  };

  const accountConversations = conversations.filter(conversation => conversation.userId === currentLocalUserId());
  const activeConversation = accountConversations.find(conversation => conversation.id === activeConversationId);
  const activeId = activeConversation?.id ?? null;
  const activeMessages = messagesForConversation(messages, activeId);
  const activeSource = activeConversation?.source;
  return { conversations: accountConversations, activeConversationId: activeId, activeMessages,
    latestTwo: activeSource === 'verified' || activeSource === 'draft' ? latestTwoMessages(activeMessages) : [],
    isGenerating, error, sendMessage, retryMessage, stopGeneration, newChat, selectConversation, deleteConversation };
}
