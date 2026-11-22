import { z } from 'zod';
import type { ChatMessage, ChatStorage, Conversation, DailyChatSnapshot } from './types';

export const CHAT_RETENTION_DAYS = 30;
export const DEVELOPMENT_USER_ID = 'local-development-user';
const STORAGE_KEY = 'aiearn-development-chat-v1';

const conversationSchema = z.object({
  id: z.string(), userId: z.string(), title: z.string(), utcDate: z.string(), createdAt: z.string(), updatedAt: z.string(), source: z.enum(['verified', 'unverified', 'legacy', 'draft']).optional(),
});
const messageSchema = z.object({
  id: z.string(), conversationId: z.string(), role: z.enum(['user', 'assistant']), content: z.string(), createdAt: z.string(), status: z.enum(['pending', 'streaming', 'complete', 'failed', 'stopped']),
  promptLaunchId: z.string().optional(), assistantMessageId: z.string().optional(),
});
const dataSchema = z.object({ conversations: z.array(conversationSchema), messages: z.array(messageSchema) });
type StoredData = z.infer<typeof dataSchema>;

function read(): StoredData {
  if (typeof window === 'undefined') return { conversations: [], messages: [] };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { conversations: [], messages: [] };
    return dataSchema.parse(JSON.parse(raw));
  } catch { return { conversations: [], messages: [] }; }
}

function write(data: StoredData): void {
  if (typeof window === 'undefined') return;
  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - CHAT_RETENTION_DAYS);
  const oldestDate = cutoff.toISOString().slice(0, 10);
  const conversations = data.conversations.filter((conversation) => conversation.utcDate >= oldestDate);
  const keptIds = new Set(conversations.map((conversation) => conversation.id));
  const messages = data.messages.filter((message) => keptIds.has(message.conversationId));
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ conversations, messages })); } catch { /* Storage may be unavailable or full. */ }
}

export const localChatStorage: ChatStorage = {
  getRecent(userId): DailyChatSnapshot {
    const data = read();
    const cutoff = new Date();
    cutoff.setUTCDate(cutoff.getUTCDate() - CHAT_RETENTION_DAYS);
    const oldestDate = cutoff.toISOString().slice(0, 10);
    const conversations = data.conversations.filter((item) => item.userId === userId && item.utcDate >= oldestDate)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 100);
    const ids = new Set(conversations.map((item) => item.id));
    const messages = data.messages.filter((item) => ids.has(item.conversationId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { conversations, messages };
  },
  getDay(userId, utcDate): DailyChatSnapshot {
    const data = read();
    const conversations = data.conversations
      .filter((conversation) => conversation.userId === userId && conversation.utcDate === utcDate)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const ids = new Set(conversations.map((conversation) => conversation.id));
    return { conversations, messages: data.messages.filter((message) => ids.has(message.conversationId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)) };
  },
  upsertConversation(conversation: Conversation): void {
    const data = read();
    const index = data.conversations.findIndex((item) => item.id === conversation.id);
    if (index < 0) data.conversations.push(conversation);
    else data.conversations[index] = conversation;
    write(data);
  },
  upsertMessage(message: ChatMessage): void {
    const data = read();
    const index = data.messages.findIndex((item) => item.id === message.id);
    if (index < 0) data.messages.push(message);
    else data.messages[index] = message;
    write(data);
  },
  deleteConversation(conversationId: string): void {
    const data = read();
    write({ conversations: data.conversations.filter((item) => item.id !== conversationId), messages: data.messages.filter((item) => item.conversationId !== conversationId) });
  },
};

export function newChatId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `00000000-0000-4000-8000-${Math.random().toString(16).slice(2).padEnd(12, '0').slice(0, 12)}`;
}
