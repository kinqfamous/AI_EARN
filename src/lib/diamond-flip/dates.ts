/** Explicitly zoned ISO timestamps only; PostgreSQL emits offsets and microseconds. */
export function timestampMillis(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match || +match[2] > 23 || +match[3] > 59 || +match[4] > 59) return null;
  const date = new Date(`${match[1]}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== match[1]) return null;
  if (match[6] !== 'Z' && (+match[6].slice(1,3) > 23 || +match[6].slice(4) > 59)) return null;
  const result = Date.parse(value);
  return Number.isFinite(result) ? result : null;
}

export function normalizeTimestamps(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeTimestamps);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,normalizeTimestamps(item)]));
  const ms = timestampMillis(value);
  return ms === null ? value : new Date(ms).toISOString();
}

export function safeCountdown(value: unknown, now: number): number | null {
  const ms = timestampMillis(value);
  return ms === null || !Number.isFinite(now) ? null : Math.max(0,Math.ceil((ms-now)/1000));
}

export function displayTimestamp(value: unknown): string {
  const ms = timestampMillis(value);
  return ms === null ? 'Timestamp unavailable — refresh status' : new Date(ms).toLocaleString();
}
