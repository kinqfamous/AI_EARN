'use client';

import { useEffect, useRef, useState } from 'react';
import { ChatRequestError, getServerChatState, streamChat, type ChatContextMessage } from '@/lib/chat/client';
import { DEVELOPMENT_USER_ID, localChatStorage, newChatId } from '@/lib/chat/local-storage';
import { completedPromptCount, latestTwoMessages, messagesForConversation } from '@/lib/chat/selectors';
import type { ChatMessage, Conversation, DailyChatSnapshot } from '@/lib/chat/types';

const localUtcDay = () => new Date().toISOString().slice(0, 10);
const now = () => new Date().toISOString();
const promptsSinceReset = (messages: readonly ChatMessage[], resetAt: string | null) =>
  completedPromptCount(resetAt ? messages.filter((message) => message.createdAt > resetAt) : messages);

function recoverInterrupted(snapshot: DailyChatSnapshot): DailyChatSnapshot {
  const messages = snapshot.messages.map((message) => {
    if (message.status !== 'pending' && message.status !== 'streaming') return message;
    const failed = { ...message, status: 'failed' as const };
    localChatStorage.upsertMessage(failed);
    return failed;
  });
  return { ...snapshot, messages };
}

export function useDailyChat(onCompleted: (userMessageId: string, utcDate: string) => void) {
  const [utcDate, setUtcDate] = useState(localUtcDay());
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState('');
  const [quotaResetAt, setQuotaResetAt] = useState<string | null>(null);
  const dateRef = useRef(utcDate);
  const conversationsRef = useRef(conversations);
  const messagesRef = useRef(messages);
  const activeRef = useRef(activeConversationId);
  const generatingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const daySyncSequence = useRef(0);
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

  const applyDay = (day: string) => {
    if (day === dateRef.current) return;
    abortRef.current?.abort();
    dateRef.current = day;
    const snapshot = recoverInterrupted(localChatStorage.getDay(DEVELOPMENT_USER_ID, day));
    conversationsRef.current = snapshot.conversations;
    messagesRef.current = snapshot.messages;
    activeRef.current = snapshot.conversations[0]?.id ?? null;
    setUtcDate(day);
    setConversations(snapshot.conversations);
    setMessages(snapshot.messages);
    setActiveConversationId(activeRef.current);
    setError('');
  };

  const syncServerDay = async (): Promise<string> => {
    const sequence = ++daySyncSequence.current;
    let day = localUtcDay();
    let latestResetAt: string | null = quotaResetAtRef.current;
    try {
      const state = await getServerChatState();
      day = state.utcDate;
      latestResetAt = state.quotaResetAt;
    } catch { /* Local day is a development-only fallback. */ }
    if (sequence !== daySyncSequence.current) return dateRef.current;
    quotaResetAtRef.current = latestResetAt;
    setQuotaResetAt(latestResetAt);
    applyDay(day);
    return dateRef.current;
  };

  useEffect(() => {
    const snapshot = recoverInterrupted(localChatStorage.getDay(DEVELOPMENT_USER_ID, dateRef.current));
    conversationsRef.current = snapshot.conversations;
    messagesRef.current = snapshot.messages;
    activeRef.current = snapshot.conversations[0]?.id ?? null;
    setConversations(snapshot.conversations);
    setMessages(snapshot.messages);
    setActiveConversationId(activeRef.current);
    void syncServerDay();
    const interval = window.setInterval(() => { void syncServerDay(); }, 30_000);
    const onVisibility = () => { if (document.visibilityState === 'visible') void syncServerDay(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', onVisibility); abortRef.current?.abort(); };
    // The chat store intentionally lives once in the app shell.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finishGeneration = () => { abortRef.current = null; generatingRef.current = false; setIsGenerating(false); };

  const requestAnswer = async (conversation: Conversation, userMessage: ChatMessage) => {
    const requestDay = dateRef.current;
    const assistantMessage: ChatMessage = { id: newChatId(), conversationId: conversation.id, role: 'assistant', content: '', createdAt: now(), status: 'streaming' };
    saveMessage(assistantMessage);
    const conversationMessages = messagesRef.current.filter((message) => message.conversationId === conversation.id);
    const userIndex = conversationMessages.findIndex((message) => message.id === userMessage.id);
    const context: ChatContextMessage[] = conversationMessages.slice(0, userIndex + 1)
      .filter((message) => ((message.status === 'complete') || message.id === userMessage.id))
      .filter((message) => message.id !== assistantMessage.id)
      .map((message) => ({ role: message.role, content: message.content }));
    let bounded = context.slice(-16);
    while (bounded.length > 1 && bounded.reduce((count, message) => count + message.content.length, 0) > 12_000) bounded = bounded.slice(1);
    const controller = new AbortController();
    abortRef.current = controller;
    setError('');
    try {
      await streamChat({ conversationId: conversation.id, utcDate: requestDay, messages: bounded }, controller.signal, (event) => {
        if (dateRef.current !== requestDay) return;
        if (event.event === 'chunk') {
          const text = typeof event.data.text === 'string' ? event.data.text : '';
          if (!text) return;
          const current = messagesRef.current.find((message) => message.id === assistantMessage.id) ?? assistantMessage;
          saveMessage({ ...current, content: current.content + text, status: 'streaming' });
        }
      });
      if (dateRef.current !== requestDay) return;
      const result = messagesRef.current.find((message) => message.id === assistantMessage.id) ?? assistantMessage;
      if (!result.content.trim()) throw new ChatRequestError('Gemini returned an empty response. Please retry.', 'EMPTY_RESPONSE');
      saveMessage({ ...result, status: 'complete' });
      saveMessage({ ...userMessage, status: 'complete' });
      onCompleted(userMessage.id, requestDay);
    } catch (failure) {
      const stopped = controller.signal.aborted;
      const current = messagesRef.current.find((message) => message.id === assistantMessage.id) ?? assistantMessage;
      if (dateRef.current === requestDay) {
        saveMessage({ ...current, status: stopped ? 'stopped' : 'failed' });
        saveMessage({ ...userMessage, status: stopped ? 'stopped' : 'failed' });
      } else {
        localChatStorage.upsertMessage({ ...current, status: stopped ? 'stopped' : 'failed' });
        localChatStorage.upsertMessage({ ...userMessage, status: stopped ? 'stopped' : 'failed' });
      }
      if (failure instanceof ChatRequestError && failure.code === 'DAY_CHANGED') {
        applyDay(failure.utcDate || localUtcDay());
      } else if (!stopped && dateRef.current === requestDay) {
        setError(failure instanceof Error ? failure.message : 'The AI request failed. Please retry.');
      }
    } finally { finishGeneration(); }
  };

  const sendMessage = async (rawText: string, maxChatsPerDay: number): Promise<void> => {
    const content = rawText.trim();
    if (!content || generatingRef.current) return;
    if (content.length > 3_000) { setError('Please keep your message under 3,000 characters.'); return; }
    generatingRef.current = true;
    setIsGenerating(true);
    const today = await syncServerDay();
    const used = promptsSinceReset(messagesRef.current, quotaResetAtRef.current);
    if (used >= maxChatsPerDay) { setError('Daily chat limit reached. Resets at 00:00 UTC.'); finishGeneration(); return; }
    const existing = conversationsRef.current.find((conversation) => conversation.id === activeRef.current && conversation.utcDate === today);
    const time = now();
    const conversation: Conversation = existing
      ? { ...existing, updatedAt: time }
      : { id: newChatId(), userId: DEVELOPMENT_USER_ID, title: content.slice(0, 48), utcDate: today, createdAt: time, updatedAt: time };
    saveConversation(conversation);
    activeRef.current = conversation.id;
    setActiveConversationId(conversation.id);
    const userMessage: ChatMessage = { id: newChatId(), conversationId: conversation.id, role: 'user', content, createdAt: time, status: 'pending' };
    saveMessage(userMessage);
    await requestAnswer(conversation, userMessage);
  };

  const retryMessage = async (userMessageId: string, maxChatsPerDay: number): Promise<void> => {
    if (generatingRef.current) return;
    const message = messagesRef.current.find((item) => item.id === userMessageId);
    if (!message || message.role !== 'user' || !['failed', 'stopped'].includes(message.status)) return;
    generatingRef.current = true;
    setIsGenerating(true);
    const today = await syncServerDay();
    const conversation = conversationsRef.current.find((item) => item.id === message.conversationId && item.utcDate === today);
    const used = promptsSinceReset(messagesRef.current, quotaResetAtRef.current);
    if (!conversation || used >= maxChatsPerDay) { setError('This message cannot be retried in the current UTC day.'); finishGeneration(); return; }
    const pending = { ...message, status: 'pending' as const };
    saveMessage(pending);
    await requestAnswer(conversation, pending);
  };

  const stopGeneration = () => abortRef.current?.abort();
  const newChat = () => { stopGeneration(); activeRef.current = null; setActiveConversationId(null); setError(''); };
  const selectConversation = (id: string) => { if (conversationsRef.current.some((item) => item.id === id)) { activeRef.current = id; setActiveConversationId(id); setError(''); } };
  const deleteConversation = (id: string) => {
    if (activeRef.current === id) stopGeneration();
    localChatStorage.deleteConversation(id);
    conversationsRef.current = conversationsRef.current.filter((item) => item.id !== id);
    messagesRef.current = messagesRef.current.filter((item) => item.conversationId !== id);
    setConversations(conversationsRef.current);
    setMessages(messagesRef.current);
    if (activeRef.current === id) { activeRef.current = conversationsRef.current[0]?.id ?? null; setActiveConversationId(activeRef.current); }
  };

  const activeMessages = messagesForConversation(messages, activeConversationId);
  const dailyChats = promptsSinceReset(messages, quotaResetAt);
  return { utcDate, conversations, activeConversationId, activeMessages, latestTwo: latestTwoMessages(activeMessages), dailyChats, isGenerating, error, sendMessage, retryMessage, stopGeneration, newChat, selectConversation, deleteConversation };
}
