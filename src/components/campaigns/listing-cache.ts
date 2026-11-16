// Memory only: never persist personalized listings or share them between sessions.
const retention = 5 * 60_000;
export const revalidateAfter = 60_000;
type Entry<T> = { data?: T; updatedAt: number; pending?: Promise<T> };
export function createListingCache<T>() {
  const entries = new Map<string, Entry<T>>();
  const read = (key: string) => {
    const entry = entries.get(key);
    if (entry && !entry.pending && Date.now() - entry.updatedAt > retention) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };
  return {
    read,
    load(key: string, fetcher: () => Promise<T>) {
      const existing = read(key);
      if (existing?.pending) return existing.pending;
      const entry = existing ?? { updatedAt: 0 };
      entries.set(key, entry);
      // Bound retained pages, while keeping active requests deduplicated.
      for (const [oldKey, old] of entries) {
        if (entries.size <= 8) break;
        if (!old.pending && oldKey !== key) entries.delete(oldKey);
      }
      const pending = Promise.resolve().then(fetcher).then((data) => {
        entry.data = data;
        entry.updatedAt = Date.now();
        return data;
      }).finally(() => { entry.pending = undefined; });
      entry.pending = pending;
      return pending;
    },
  };
}
