import { deadlineSignal, REQUEST_DEADLINES } from '@/lib/security/request-deadline';
import { getAccessToken } from '@/lib/supabase/auth';
export class FlipApiError extends Error { constructor(message:string,readonly requestRejected=false,readonly code=''){super(message);} }
export async function flipApi<T = Record<string, unknown>>(path: string, init: RequestInit = {}): Promise<T> {
 const token = getAccessToken();
 let response: Response;
 try { response = await fetch(path, { ...init, cache: 'no-store', signal: deadlineSignal(init.method && init.method !== 'GET' ? REQUEST_DEADLINES.browserMutation : REQUEST_DEADLINES.browserRead, init.signal), headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers } }); } catch { throw new FlipApiError('Request timed out or disconnected. Check or recover the existing request before trying a new transaction.'); }
 const data = await response.json().catch(() => ({}));
 if (!response.ok) {
  const message = data.message || (data.code === 'AUTH_REQUIRED' ? 'Your sign-in session expired. Please sign in again, then retry.' : data.code === 'INVALID_ORIGIN' ? 'Unable to verify this request. Please refresh the page and try again.' : data.code || 'Request could not be completed');
  throw new FlipApiError(`${message}${data.diagnosticId ? ` Reference: ${data.diagnosticId}` : ''}`, [400,401,403,409,429].includes(response.status), typeof data.code === 'string' ? data.code : '');
 }
 return data;
}
export const flipPost = <T = Record<string, unknown>>(body: unknown, signal?: AbortSignal) => flipApi<T>('/api/diamond-flip', { method: 'POST', body: JSON.stringify(body), signal });
export const diamondFormat = (value: string | undefined) => BigInt(value || '0').toLocaleString();
export function countdownText(seconds: number) {
 const days = Math.floor(seconds / 86400);
 return `${days ? `${days}d ` : ''}${String(Math.floor(seconds % 86400 / 3600)).padStart(2,'0')}:${String(Math.floor(seconds % 3600 / 60)).padStart(2,'0')}:${String(seconds % 60).padStart(2,'0')}`;
}
