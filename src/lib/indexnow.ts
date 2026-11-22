import 'server-only';

export const INDEXNOW_HOST = 'aiearn.chat';
export const INDEXNOW_ORIGIN = `https://${INDEXNOW_HOST}`;
export const INDEXNOW_KEY_PATH = '/1ad3556254bc06eda104297042aadc4c2f26548399f7b5f8d342c575b956a0cb.txt';
export const INDEXNOW_KEY = '1ad3556254bc06eda104297042aadc4c2f26548399f7b5f8d342c575b956a0cb';
const ENDPOINT = 'https://api.indexnow.org/indexnow';
const MAX_BATCH_SIZE = 100;
const WINDOW_MS = 5 * 60_000;
const MAX_REQUESTS_PER_WINDOW = 8;
const MAX_RETRIES = 1;
const REQUEST_TIMEOUT_MS = 1200;

export type IndexNowResult = { submitted: string[]; skipped: string[]; status: number | null };
type SubmissionOptions = {
  paths: unknown[];
  /** Exact public documentation paths currently present in the approved sitemap. */
  approvedDocPaths?: readonly string[];
  eventId: string;
  fetcher?: typeof fetch;
  now?: () => number;
  log?: (data: Record<string, unknown>) => void;
};

// Per warm server instance deduplication/rate limiting. Publishing events are
// rare; this also limits duplicate requests if a Netlify function is retried.
const sentEvents = new Map<string, number>();
const requestTimes: number[] = [];

const DOC_PATH = /^\/docs\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function canonicalPublicIndexNowUrl(value: unknown, approvedDocPaths: readonly string[] = []): string | null {
  if (typeof value !== 'string' || value.length > 180 || !value.startsWith('/') || value.startsWith('//')) return null;
  if (value === '/' || value === '/roadmap') return `${INDEXNOW_ORIGIN}${value}`;
  if (DOC_PATH.test(value) && approvedDocPaths.includes(value)) return `${INDEXNOW_ORIGIN}${value}`;
  return null;
}

function remember(mapKey: string, now: number) {
  sentEvents.set(mapKey, now);
  if (sentEvents.size > 1000) {
    const oldest = [...sentEvents.entries()].sort((a, b) => a[1] - b[1]).slice(0, sentEvents.size - 800);
    for (const [key] of oldest) sentEvents.delete(key);
  }
}

async function postBatch(urlList: string[], fetcher: typeof fetch, key: string): Promise<number> {
  const body = JSON.stringify({ host: INDEXNOW_HOST, key, keyLocation: `${INDEXNOW_ORIGIN}${INDEXNOW_KEY_PATH}`, urlList });
  let lastStatus: number | null = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetcher(ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json' },
        body, signal: controller.signal, cache: 'no-store',
      });
      lastStatus = response.status;
      if (response.status === 200 || response.status === 202) return response.status;
      if (response.status < 500 && response.status !== 429) break;
    } catch {
      // A timeout/network failure is retried a bounded number of times.
    } finally { clearTimeout(timeout); }
    if (attempt < MAX_RETRIES) await new Promise(resolve => setTimeout(resolve, 120 * (attempt + 1)));
  }
  throw Object.assign(new Error('INDEXNOW_UPSTREAM_FAILURE'), { status: lastStatus });
}

/** Submit only canonical paths in the public allowlist. Never throws to publisher callers. */
export async function submitIndexNow(options: SubmissionOptions): Promise<IndexNowResult> {
  const key = process.env.INDEXNOW_KEY?.trim() || INDEXNOW_KEY;
  const now = options.now ?? Date.now;
  const log = options.log ?? (data => console.info('[indexnow]', data));
  const unique = [...new Set(options.paths.map(path => canonicalPublicIndexNowUrl(path, options.approvedDocPaths)).filter((url): url is string => Boolean(url)))].slice(0, MAX_BATCH_SIZE);
  const skipped: string[] = [];
  const pending: string[] = [];
  for (const url of unique) {
    const dedupeKey = `${url}|${options.eventId}`;
    if (sentEvents.has(dedupeKey)) skipped.push(new URL(url).pathname);
    else pending.push(url);
  }
  if (!pending.length) return { submitted: [], skipped: [...skipped, ...options.paths.map(path => canonicalPublicIndexNowUrl(path, options.approvedDocPaths)).filter((x): x is string => Boolean(x)).map(url => new URL(url).pathname)] , status: null };

  const clock = now();
  while (requestTimes.length && clock - requestTimes[0] >= WINDOW_MS) requestTimes.shift();
  if (requestTimes.length >= MAX_REQUESTS_PER_WINDOW) {
    log({ result: 'rate_limited', count: pending.length });
    return { submitted: [], skipped: [...skipped, ...pending.map(url => new URL(url).pathname)], status: null };
  }
  if (!/^[a-f0-9]{8,128}$/i.test(key) || key !== INDEXNOW_KEY) {
    log({ result: 'configuration_error', code: 'INVALID_INDEXNOW_KEY' });
    return { submitted: [], skipped: [...skipped, ...pending.map(url => new URL(url).pathname)], status: null };
  }

  requestTimes.push(clock);
  try {
    const status = await postBatch(pending, options.fetcher ?? fetch, key);
    for (const url of pending) remember(`${url}|${options.eventId}`, clock);
    log({ result: 'accepted', count: pending.length, status });
    return { submitted: pending.map(url => new URL(url).pathname), skipped, status };
  } catch (error) {
    const status = typeof error === 'object' && error && 'status' in error ? (error as { status?: number }).status ?? null : null;
    log({ result: 'failed', count: pending.length, status, code: 'UPSTREAM_FAILURE' });
    return { submitted: [], skipped: [...skipped, ...pending.map(url => new URL(url).pathname)], status };
  }
}

export function resetIndexNowStateForTests() {
  sentEvents.clear();
  requestTimes.length = 0;
}
