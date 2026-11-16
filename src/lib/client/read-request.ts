// Share active GET reads only. Private financial responses are never retained.
const pending = new Map<string, Promise<unknown>>();
export function shareRead<T>(key: string, read: () => Promise<T>): Promise<T> {
  const existing = pending.get(key);
  if (existing) return existing as Promise<T>;
  const request = Promise.resolve().then(read).finally(() => {
    if (pending.get(key) === request) pending.delete(key);
  });
  pending.set(key, request);
  return request;
}

export function readJson<T>(path: string, token?: string | null): Promise<T> {
  return shareRead(`${token ?? 'public'}:${path}`, async () => {
    const response = await fetch(path, {
      cache: 'no-store', signal: AbortSignal.timeout(15_000),
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(typeof data.code === 'string' ? data.code : 'READ_UNAVAILABLE') as Error & { status: number };
      error.status = response.status;
      throw error;
    }
    return data as T;
  });
}
