import { unavailableSupply, type SupplyResponse } from './supply';

export const SUPPLY_REFRESH_MS = 300_000;
export const SUPPLY_REQUEST_TIMEOUT_MS = 12_000;
const valueKeys = ['totalSupply', 'circulatingSupply', 'totalBurned', 'stakedLocked'] as const;

export function parsePublicSupply(raw: unknown): SupplyResponse {
  if (!raw || typeof raw !== 'object') throw new Error('INVALID_SUPPLY_RESPONSE');
  const row = raw as Record<string, unknown>;
  if (row.status === 'unavailable' || row.status === 'unreconciled') return unavailableSupply(row.status);
  if (row.status !== 'verified' || valueKeys.some(key => typeof row[key] !== 'string' || !/^\d+$/.test(row[key] as string))) {
    throw new Error('INVALID_SUPPLY_RESPONSE');
  }
  const [total, circulating, burned, locked] = valueKeys.map(key => BigInt(row[key] as string));
  if (total !== circulating + locked + burned) return unavailableSupply('unreconciled');
  if (typeof row.dataTimestamp !== 'string' || !Number.isFinite(Date.parse(row.dataTimestamp))) throw new Error('INVALID_SUPPLY_TIMESTAMP');
  return { status: 'verified', totalSupply: String(total), circulatingSupply: String(circulating), totalBurned: String(burned), stakedLocked: String(locked), dataTimestamp: row.dataTimestamp };
}

// The deadline covers fetch AND body parsing, even if a response body stalls.
export async function fetchPublicSupply(
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  timeoutMs = SUPPLY_REQUEST_TIMEOUT_MS,
): Promise<SupplyResponse> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort: (reason: Error) => void = () => {};
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const onAbort = () => { controller.abort(); rejectAbort(new Error('SUPPLY_REQUEST_ABORTED')); };
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) onAbort();
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('SUPPLY_REQUEST_TIMEOUT')); }, timeoutMs);
  });
  try {
    return await Promise.race([
      (async () => {
        const response = await fetcher('/api/public/roadmap/supply', {
          signal: controller.signal, credentials: 'omit', cache: 'no-store', headers: { Accept: 'application/json' },
        });
        // HTML catch-all pages and gateway errors must leave loading too.
        if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('INVALID_SUPPLY_CONTENT_TYPE');
        const result = parsePublicSupply(await response.json());
        return response.ok ? result : unavailableSupply(result.status === 'unreconciled' ? 'unreconciled' : 'unavailable');
      })(),
      deadline, aborted,
    ]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}
