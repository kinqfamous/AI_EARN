import type { ChatRole } from './types';
import { getAccessToken } from '../supabase/auth.ts';

function sessionHeaders(): HeadersInit {
  if (typeof window === 'undefined') return {};
  const token = getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export type ChatContextMessage = { role: ChatRole; content: string };
export type ChatRequest = { conversationId: string; utcDate: string; messages: ChatContextMessage[] };
type ChatEvent = { event: 'meta' | 'chunk' | 'done'; data: Record<string, unknown> };

export class ChatRequestError extends Error {
  readonly code: string;
  readonly utcDate?: string;
  constructor(message: string, code: string, utcDate?: string) {
    super(message);
    this.code = code;
    this.utcDate = utcDate;
  }
}

export async function getServerChatState(): Promise<{ utcDate: string; quotaResetAt: string | null }> {
  const response = await fetch('/api/chat', { headers: sessionHeaders(), cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error('Chat date service is unavailable');
  const data: unknown = await response.json();
  if (typeof data !== 'object' || data === null || !('utcDate' in data) || typeof data.utcDate !== 'string') throw new Error('Invalid chat date response');
  return { utcDate: data.utcDate, quotaResetAt: 'quotaResetAt' in data && typeof data.quotaResetAt === 'string' ? data.quotaResetAt : null };
}

export async function getServerUtcDate(): Promise<string> {
  return (await getServerChatState()).utcDate;
}

export async function streamChat(request: ChatRequest, signal: AbortSignal, onEvent: (event: ChatEvent) => void): Promise<void> {
  const response = await fetch('/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...sessionHeaders() }, body: JSON.stringify(request),
    signal, cache: 'no-store', credentials: 'same-origin',
  });
  if (!response.ok) {
    let detail: { code?: string; message?: string; utcDate?: string } = {};
    try { detail = await response.json(); } catch { /* Use fallback message. */ }
    throw new ChatRequestError(detail.message || 'The AI service is unavailable.', detail.code || 'HTTP_ERROR', detail.utcDate);
  }
  if (!response.body) throw new ChatRequestError('The AI response could not be streamed.', 'NO_STREAM');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let doneReceived = false;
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
            throw new ChatRequestError(String(data.message || 'The AI request failed.'), String(data.code || (event === 'day_changed' ? 'DAY_CHANGED' : 'STREAM_ERROR')), typeof data.utcDate === 'string' ? data.utcDate : undefined);
          }
          if (event === 'done') doneReceived = true;
          if (event === 'meta' || event === 'chunk' || event === 'done') onEvent({ event, data });
        }
        separator = buffer.indexOf('\n\n');
      }
    }
    if (!doneReceived) throw new ChatRequestError('The AI response ended early. Please retry.', 'INCOMPLETE_STREAM');
  } finally { reader.releaseLock(); }
}
