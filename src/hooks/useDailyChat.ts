'use client';

import { useEffect, useRef, useState } from 'react';
import { ChatRequestError, deletePersistentConversation, getPersistentChatHistory, getServerChatState, importPersistentChatHistory, streamChat, type ChatContextMessage } from '@/lib/chat/client';
import { DEVELOPMENT_USER_ID, localChatStorage, newChatId } from '@/lib/chat/local-storage';
import { getAuthSession, subscribeAuthState } from '@/lib/supabase/auth';
import { completedPromptCount, contextForChatRequest, latestTwoMessages, messagesForConversation } from '@/lib/chat/selectors';
import type { ChatMessage, Conversation, DailyChatSnapshot } from '@/lib/chat/types';

const localUtcDay = () => new Date().toISOString().slice(0, 10);
const currentLocalUserId = () => getAuthSession()?.user?.id ?? DEVELOPMENT_USER_ID;
const now = () => new Date().toISOString();
const promptsSinceReset = (messages: readonly ChatMessage[], resetAt: string | null, conversations: readonly Conversation[]) => {
  const boundary = resetAt ?? `${localUtcDay()}T00:00:00.000Z`;
  const eligibleIds = new Set(conversations.filter((conversation) => conversation.source === 'verified' || conversation.source === 'draft').map((conversation) => conversation.id));
  return completedPromptCount(messages.filter((message) => eligibleIds.has(message.conversationId) && message.createdAt > boundary));
};

function recoverInterrupted(snapshot: DailyChatSnapshot): DailyChatSnapshot {
  const messages = snapshot.messages.map((message) => {
    if ((message.status !== 'pending' && message.status !== 'streaming') || Date.now() - Date.parse(message.createdAt) < 5 * 60_000) return message;
    const failed = { ...message, status: 'failed' as const };
    localChatStorage.upsertMessage(failed);
    return failed;
  });
  return { ...snapshot, messages };
}

export function useDailyChat(onCompleted: (userMessageId: string, utcDate: string, diamondsCredited: number) => void, onEligibilityChanged?: () => void, enabled = true) {
  const [utcDate, setUtcDate] = useState(localUtcDay());
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState('');
  const [quotaResetAt, setQuotaResetAt] = useState<string | null>(null);
  const dateRef = useRef(utcDate);
  const userIdRef = useRef(currentLocalUserId());
  const conversationsRef = useRef(conversations);
  const messagesRef = useRef(messages);
  const activeRef = useRef(activeConversationId);
  const generatingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const daySyncSequence = useRef(0);
  const daySyncInFlight = useRef<Promise<string> | null>(null);
  const historyLoadSequence = useRef(0);
  const quotaResetAtRef = useRef<string | null>(null);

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
      if (sequence === historyLoadSequence.current && userId === userIdRef.current) { installSnapshot(remote); setError(''); }
    } catch (cause) {
      if (sequence === historyLoadSequence.current && userId === userIdRef.current) {
        setError(cause instanceof Error ? cause.message : 'Your saved chat history could not be loaded.');
      }
    }
  };

  const applyDay = (day: string) => {
    if (day === dateRef.current) return;
    dateRef.current = day;
    setUtcDate(day);
    setError('');
  };

  const syncServerDay = async (): Promise<string> => {
    if (daySyncInFlight.current) return daySyncInFlight.current;
    const requestedUserId = currentLocalUserId();
    const request = (async () => {
    const sequence = ++daySyncSequence.current;
    let day = localUtcDay();
    let latestResetAt = dateRef.current === day ? quotaResetAtRef.current : null;
    try {
      const state = await getServerChatState();
      day = state.utcDate;
      latestResetAt = state.quotaResetAt;
    } catch { /* Local day is a development-only fallback. */ }
    if (sequence !== daySyncSequence.current || requestedUserId !== currentLocalUserId()) return dateRef.current;
    quotaResetAtRef.current = latestResetAt;
    setQuotaResetAt(latestResetAt);
    applyDay(day);
    return dateRef.current;
    })();
    daySyncInFlight.current = request;
    try { return await request; }
    finally { if (daySyncInFlight.current === request) daySyncInFlight.current = null; }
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
      userIdRef.current = nextUserId;
      ++daySyncSequence.current;
      daySyncInFlight.current = null;
      quotaResetAtRef.current = null;
      setQuotaResetAt(null);
      if (nextUserId !== DEVELOPMENT_USER_ID) { void loadPersistentHistory(nextUserId); void syncServerDay(); }
      else installSnapshot({ conversations: [], messages: [] });
    };
    const unsubscribe = subscribeAuthState(syncLocalUser);
    const interval = window.setInterval(() => { if (document.visibilityState === 'visible') void syncServerDay(); }, 30_000);
    const onVisibility = () => { if (document.visibilityState === 'visible') { syncLocalUser(); void syncServerDay(); } };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onVisibility);
    return () => { unsubscribe(); window.clearInterval(interval); document.removeEventListener('visibilitychange', onVisibility); window.removeEventListener('online', onVisibility); abortRef.current?.abort(); invalidatePendingLoads(); daySyncInFlight.current = null; };
    // The chat store intentionally lives once in the app shell.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  const finishGeneration = () => { abortRef.current = null; generatingRef.current = false; setIsGenerating(false); };

  const requestAnswer = async (conversation: Conversation, userMessage: ChatMessage) => {
    const requestDay = dateRef.current;
    const requestUser = userIdRef.current;
    const assistantMessage: ChatMessage = { id: newChatId(), conversationId: conversation.id, role: 'assistant', content: '', createdAt: now(), status: 'streaming' };
    saveMessage(assistantMessage);
    const conversationMessages = messagesRef.current.filter((message) => message.conversationId === conversation.id);
    const bounded: ChatContextMessage[] = contextForChatRequest(conversationMessages, userMessage.id);
    const controller = new AbortController();
    abortRef.current = controller;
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
        if (dateRef.current !== requestDay || requestUser !== currentLocalUserId()) return;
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
      if (dateRef.current !== requestDay || requestUser !== currentLocalUserId()) return;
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
      onCompleted(userMessage.id, requestDay, diamondsCredited);
    } catch (failure) {
      if (requestUser !== currentLocalUserId()) return;
      if (failure instanceof ChatRequestError && ['DAILY_CHAT_LIMIT', 'FREE_ROLLING_CAP', 'REWARD_CAPACITY_EXHAUSTED', 'DAY_CHANGED'].includes(failure.code)) onEligibilityChanged?.();
      const stopped = controller.signal.aborted;
      const current = messagesRef.current.find((message) => message.id === assistantMessage.id) ?? assistantMessage;
      const failedAssistant = { ...current, status: stopped ? 'stopped' as const : 'failed' as const };
      const failedUser = { ...userMessage, status: stopped ? 'stopped' as const : 'failed' as const };
      if (dateRef.current === requestDay) {
        saveMessage(failedAssistant);
        saveMessage(failedUser);
      } else {
        localChatStorage.upsertMessage(failedAssistant);
        localChatStorage.upsertMessage(failedUser);
      }
      if (failure instanceof ChatRequestError && failure.code === 'DAY_CHANGED') {
        applyDay(failure.utcDate || localUtcDay());
      } else if (!stopped && dateRef.current === requestDay) {
        const message = failure instanceof Error ? failure.message : 'The AI request failed. Please retry.';
        const requestId = failure instanceof ChatRequestError ? failure.requestId : undefined;
        setError(requestId ? `${message} (Reference: ${requestId})` : message);
      }
    } finally { finishGeneration(); }
  };

  const sendMessage = async (rawText: string, maxChatsPerDay: number, promptLaunchId?: string): Promise<void> => {
    const content = rawText.trim();
    if (!content || generatingRef.current) return;
    if (content.length > 3_000) { setError('Please keep your message under 3,000 characters.'); return; }
    generatingRef.current = true;
    setIsGenerating(true);
    const requestUser = currentLocalUserId();
    const today = await syncServerDay();
    if (requestUser !== currentLocalUserId()) { finishGeneration(); return; }
    const used = promptsSinceReset(messagesRef.current, quotaResetAtRef.current, conversationsRef.current);
    if (used >= maxChatsPerDay) { setError('Daily chat limit reached. Resets at 00:00 UTC.'); finishGeneration(); return; }
    const existing = conversationsRef.current.find((conversation) => conversation.id === activeRef.current && conversation.utcDate === today && (conversation.source === 'verified' || conversation.source === 'draft'));
    const time = now();
    const conversation: Conversation = existing
      ? { ...existing, updatedAt: time }
      : { id: newChatId(), userId: userIdRef.current, title: content.slice(0, 48), utcDate: today, createdAt: time, updatedAt: time, source: 'draft' };
    saveConversation(conversation);
    activeRef.current = conversation.id;
    setActiveConversationId(conversation.id);
    const userMessage: ChatMessage = { id: promptLaunchId ?? newChatId(), conversationId: conversation.id,
      role: 'user', content, createdAt: time, status: 'pending', ...(promptLaunchId ? { promptLaunchId } : {}) };
    saveMessage(userMessage);
    await requestAnswer(conversation, userMessage);
  };

  const retryMessage = async (userMessageId: string, maxChatsPerDay: number): Promise<void> => {
    if (generatingRef.current) return;
    const message = messagesRef.current.find((item) => item.id === userMessageId);
    if (!message || message.role !== 'user' || !['failed', 'stopped'].includes(message.status)) return;
    generatingRef.current = true;
    setIsGenerating(true);
    const requestUser = currentLocalUserId();
    const today = await syncServerDay();
    if (requestUser !== currentLocalUserId()) { finishGeneration(); return; }
    const conversation = conversationsRef.current.find((item) => item.id === message.conversationId && item.utcDate === today && (item.source === 'verified' || item.source === 'draft'));
    const used = promptsSinceReset(messagesRef.current, quotaResetAtRef.current, conversationsRef.current);
    if (!conversation || used >= maxChatsPerDay) { setError('This message cannot be retried in the current UTC day.'); finishGeneration(); return; }
    const pending = { ...message, status: 'pending' as const };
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
  const dailyChats = promptsSinceReset(messages, quotaResetAt, accountConversations);
  const activeSource = activeConversation?.source;
  return { utcDate, conversations: accountConversations, activeConversationId: activeId, activeMessages,
    latestTwo: activeSource === 'verified' || activeSource === 'draft' ? latestTwoMessages(activeMessages) : [],
    dailyChats, isGenerating, error, sendMessage, retryMessage, stopGeneration, newChat, selectConversation, deleteConversation };
}
