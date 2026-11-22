import type { ChatRole, Conversation, DailyChatSnapshot } from './types';
import { clearAuthSession, getAccessToken, getAuthSession, refreshRejectedAccessToken } from '../supabase/auth.ts';
import { shareRead } from '../client/read-request.ts';

function sessionHeaders(): HeadersInit {
  if (typeof window === 'undefined') return {};
  const token = getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export type ChatContextMessage = { role: ChatRole; content: string };
export type ChatRequest = {
  conversationId: string; chatRequestId: string; utcDate: string; messages: ChatContextMessage[];
  promptLaunchId?: string;
  conversationTitle: string; conversationCreatedAt: string; userMessageCreatedAt: string; assistantMessageId: string;
};
type ChatEvent = { event: 'meta' | 'chunk' | 'done'; data: Record<string, unknown> };

export class ChatRequestError extends Error {
  readonly code: string;
  readonly utcDate?: string;
  readonly requestId?: string;
  constructor(message: string, code: string, utcDate?: string, requestId?: string) {
    super(message);
    this.code = code;
    this.utcDate = utcDate;
    this.requestId = requestId;
  }
}

export async function getServerChatState(): Promise<{ utcDate: string; quotaResetAt: string | null }> {
  const token = getAccessToken();
  return shareRead(`chat-state:${token}`, () => withReadDeadline(async signal => {
    const response = await fetch('/api/chat', { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store', credentials: 'same-origin', signal });
    if (!response.ok) throw new Error('Chat date service is unavailable');
    const data: unknown = await response.json();
    if (typeof data !== 'object' || data === null || !('utcDate' in data) || typeof data.utcDate !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(data.utcDate)) throw new Error('Invalid chat date response');
    return { utcDate: data.utcDate, quotaResetAt: 'quotaResetAt' in data && typeof data.quotaResetAt === 'string' ? data.quotaResetAt : null };
  }));
}

export async function getServerUtcDate(): Promise<string> {
  return (await getServerChatState()).utcDate;
}

export async function getPersistentChatHistory(): Promise<DailyChatSnapshot> {
  const token = getAccessToken();
  return shareRead(`chat-history:${token}`, () => withReadDeadline(async signal => {
    const response = await fetch('/api/chat/history', { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store', credentials: 'same-origin', signal });
    if (!response.ok) throw new Error('Chat history could not be loaded from your account.');
    const data = await response.json() as DailyChatSnapshot;
    if (!Array.isArray(data.conversations) || !Array.isArray(data.messages)) throw new Error('Chat history response is invalid.');
    return data;
  }));
}

async function withReadDeadline<T>(read: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try { return await read(controller.signal); }
  finally { clearTimeout(timeout); }
}

export async function importPersistentChatHistory(snapshot: DailyChatSnapshot): Promise<void> {
  const conversations = snapshot.conversations.slice(0, 50);
  const ids = new Set(conversations.map((item) => item.id));
  let contentChars = 0;
  const messages = snapshot.messages.filter((item) => ids.has(item.conversationId) && item.content.trim().length > 0)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).filter((item) => {
      if (contentChars + item.content.length > 150_000) return false;
      contentChars += item.content.length;
      return true;
    }).slice(0, 300).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const response = await fetch('/api/chat/history', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...sessionHeaders() },
    body: JSON.stringify({ mode: 'legacy_import', conversations, messages }), cache: 'no-store', credentials: 'same-origin',
  });
  if (!response.ok) throw new Error('Existing browser chat history could not be copied to your account.');
}

export async function deletePersistentConversation(conversationId: string, source: Conversation['source']): Promise<void> {
  const response = await fetch(`/api/chat/history?id=${encodeURIComponent(conversationId)}&source=${encodeURIComponent(source ?? 'unverified')}`, {
    method: 'DELETE', headers: sessionHeaders(), cache: 'no-store', credentials: 'same-origin',
  });
  if (!response.ok) throw new Error('This conversation could not be deleted from your account.');
}

export async function streamChat(
  request: ChatRequest,
  signal: AbortSignal,
  onEvent: (event: ChatEvent) => void,
  recovery: { refresh: typeof refreshRejectedAccessToken; clear: typeof clearAuthSession } = {
    refresh: refreshRejectedAccessToken, clear: clearAuthSession,
  },
): Promise<void> {
  const account = getAuthSession()?.user.id;
  const body = JSON.stringify(request);
  const send = (token?: string) => fetch('/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : sessionHeaders()) }, body,
    signal, cache: 'no-store', credentials: 'same-origin',
  });
  let response = await send();
  let initialError: { code?: string; message?: string; requestId?: string } = {};
  if (response.status === 401) {
    initialError = await response.clone().json().catch(() => ({}));
    if (initialError.code === 'SESSION_TOKEN_REJECTED') {
      let refreshedSession;
      try { refreshedSession = await recovery.refresh(); }
      catch {
        throw new ChatRequestError('Your session could not be refreshed right now. Retry shortly; you may need to sign in again if this continues.', 'AUTH_REFRESH_TEMPORARY', undefined, initialError.requestId || response.headers.get('x-correlation-id') || undefined);
      }
      if (!refreshedSession?.access_token) {
        throw new ChatRequestError('Your sign-in session is invalid. Sign in again to continue.', 'SESSION_REAUTH_REQUIRED', undefined, initialError.requestId || response.headers.get('x-correlation-id') || undefined);
      }
      if (signal.aborted || (account && (getAuthSession()?.user.id !== account || refreshedSession.user.id !== account))) {
        throw new ChatRequestError('The chat session changed. Send your message again.', 'SESSION_CHANGED');
      }
      response = await send(refreshedSession.access_token);
      if (response.status === 401) {
        const retryError = await response.clone().json().catch(() => ({})) as { code?: string; requestId?: string };
        if (retryError.code === 'SESSION_TOKEN_REJECTED' && getAuthSession()?.user.id === account) {
          recovery.clear();
          throw new ChatRequestError('Supabase rejected the refreshed session. Sign in again to continue.', 'SESSION_REAUTH_REQUIRED', undefined, retryError.requestId || response.headers.get('x-correlation-id') || undefined);
        }
      }
    }
  }
  if (!response.ok) {
    const detail: { code?: string; message?: string; utcDate?: string; requestId?: string } = initialError;
    try { Object.assign(detail, await response.json()); } catch { /* Use fallback message. */ }
    throw new ChatRequestError(detail.message || 'The AI service is unavailable.', detail.code || 'HTTP_ERROR', detail.utcDate, detail.requestId || response.headers.get('x-correlation-id') || undefined);
  }
  if (!response.body) throw new ChatRequestError('The AI response could not be streamed.', 'NO_STREAM');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let separator = buffer.indexOf('\n\n');
      while (separator >= 0) {
        const packet = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const event = packet.split('\n').find((line) => line.startsWith('event: '))?.slice(7);
        const dataLine = packet.split('\n').find((line) => line.startsWith('data: '))?.slice(6);
        if (event && dataLine) {
          let data: Record<string, unknown>;
          try { data = JSON.parse(dataLine) as Record<string, unknown>; } catch { throw new ChatRequestError('The AI response was malformed.', 'BAD_STREAM'); }
          if (event === 'error' || event === 'day_changed') {
            throw new ChatRequestError(String(data.message || 'The AI request failed.'), String(data.code || (event === 'day_changed' ? 'DAY_CHANGED' : 'STREAM_ERROR')), typeof data.utcDate === 'string' ? data.utcDate : undefined, typeof data.requestId === 'string' ? data.requestId : undefined);
          }
          if (event === 'meta' || event === 'chunk' || event === 'done') onEvent({ event, data });
          if (event === 'done') return;
        }
        separator = buffer.indexOf('\n\n');
      }
    }
    throw new ChatRequestError('The AI response ended early. Please retry.', 'INCOMPLETE_STREAM');
  } finally { reader.releaseLock(); }
}
