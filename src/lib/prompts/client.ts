import { getAccessToken } from '@/lib/supabase/auth';
export { normalizePromptAccount } from './normalize';

export class PromptRequestError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message || 'The Prompt Library is temporarily unavailable.');
  }
}

export async function promptRequest<T>(path: string, body?: object): Promise<T> {
  const token = getAccessToken();
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(token ? {Authorization:`Bearer ${token}`} : {}), ...(body ? {'Content-Type':'application/json'} : {}) },
    body: body ? JSON.stringify(body) : undefined, cache:'no-store',
  });
  const payload = await response.json().catch(()=>({}));
  if (!response.ok) throw new PromptRequestError(payload.code || 'PROMPT_UNAVAILABLE',payload.message);
  return payload as T;
}
