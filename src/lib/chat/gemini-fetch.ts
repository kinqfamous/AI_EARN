const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export const isGeminiRetryableStatus = (status: number) => RETRYABLE_STATUS.has(status);

export class GeminiAttemptTimeoutError extends Error {
  readonly status = 504;
  constructor() { super('Gemini request attempt timed out'); this.name = 'GeminiAttemptTimeoutError'; }
}

export type GeminiRetryFetchOptions = {
  attempts?: number;
  attemptTimeoutMs?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  random?: () => number;
  fetcher?: typeof fetch;
  sleep?: (milliseconds: number, signal?: AbortSignal | null) => Promise<void>;
  onAttempt?: (status: number | null, attempt: number) => void;
};

export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

function abortError(signal: AbortSignal) {
  return signal.reason instanceof Error ? signal.reason : new DOMException('The request was aborted.', 'AbortError');
}

function wait(milliseconds: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, milliseconds);
    const onAbort = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(abortError(signal!)); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createGeminiRetryFetch(options: GeminiRetryFetchOptions = {}): typeof fetch {
  const attempts = Math.max(1, Math.min(3, Math.floor(options.attempts ?? 3)));
  const attemptTimeoutMs = Math.max(1, options.attemptTimeoutMs ?? 10_000);
  const initialDelayMs = Math.max(0, options.initialDelayMs ?? 250);
  const maxDelayMs = Math.max(initialDelayMs, options.maxDelayMs ?? 4_000);
  const random = options.random ?? Math.random;
  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
  const sleep = options.sleep ?? wait;

  return async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const parentSignal = init.signal;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (parentSignal?.aborted) throw abortError(parentSignal);
      const controller = new AbortController();
      let timedOut = false;
      const forwardAbort = () => controller.abort(parentSignal?.reason);
      parentSignal?.addEventListener('abort', forwardAbort, { once: true });
      const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, attemptTimeoutMs);
      let response: Response;
      try {
        response = await fetcher(input, { ...init, signal: controller.signal });
      } catch (error) {
        clearTimeout(timeout);
        parentSignal?.removeEventListener('abort', forwardAbort);
        if (parentSignal?.aborted) throw abortError(parentSignal);
        options.onAttempt?.(null, attempt);
        if (attempt >= attempts) {
          if (timedOut) throw new GeminiAttemptTimeoutError();
          throw error;
        }
        const baseDelay = Math.min(maxDelayMs, initialDelayMs * 2 ** (attempt - 1));
        const delay = Math.min(maxDelayMs, Math.round(baseDelay * (0.75 + Math.max(0, Math.min(1, random())) * 0.5)));
        await sleep(delay, parentSignal);
        continue;
      }
      clearTimeout(timeout);
      parentSignal?.removeEventListener('abort', forwardAbort);
      options.onAttempt?.(response.status, attempt);
      if (response.ok || !isGeminiRetryableStatus(response.status) || attempt >= attempts) return response;

      const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
      // Do not violate Retry-After just to stay within our small retry budget.
      // In that case return the provider response and let the caller see its 429/503.
      if (retryAfter !== null && retryAfter > maxDelayMs) return response;
      await response.body?.cancel().catch(() => {});
      const baseDelay = Math.min(maxDelayMs, initialDelayMs * 2 ** (attempt - 1));
      const jitteredDelay = Math.round(baseDelay * (0.75 + Math.max(0, Math.min(1, random())) * 0.5));
      const delay = Math.min(maxDelayMs, Math.max(retryAfter ?? 0, jitteredDelay));
      await sleep(delay, parentSignal);
    }
    throw new Error('Gemini retry loop ended unexpectedly');
  };
}
