const prefix = 'aiearn:dashboard-display:';
const version = 2;

export type DashboardSections = {
  balance: { total: string };
  earned: { day: string; amount: number };
  plans: { count: number; validUntil: number };
  chat: { day: string; validUntil: number; used: number; limit: number; configuredLimit?: number; remaining: number; budget: number; rollingCapacity?: number; policyActive: boolean };
};

export const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export const utcDay = (time = Date.now()) => new Date(time).toISOString().slice(0, 10);
const keyFor = (userId: string, section: string) => `${prefix}v${version}:${userId}:${section}`;

function valid(section: keyof DashboardSections, value: Record<string, unknown>, now: number) {
  if (!value || typeof value !== 'object') return false;
  switch (section) {
    case 'balance': return typeof value.total === 'string' && /^\d+(?:\.\d+)?$/.test(value.total);
    case 'earned': return value.day === utcDay(now) && count(value.amount);
    case 'plans': return count(value.count) && typeof value.validUntil === 'number' && Number.isFinite(value.validUntil) && value.validUntil > now;
    case 'chat': return value.day === utcDay(now) && typeof value.validUntil === 'number' && Number.isFinite(value.validUntil) && value.validUntil > now &&
      count(value.used) && count(value.limit) && count(value.remaining) && count(value.budget) && typeof value.policyActive === 'boolean';
  }
}

export function readDashboardSection<K extends keyof DashboardSections>(userId: string, section: K, now = Date.now()) {
  try {
    const raw = window.localStorage.getItem(keyFor(userId, section));
    if (!raw || raw.length > 2048) return null;
    const record = JSON.parse(raw);
    if (record.version !== version || record.userId !== userId || !count(record.verifiedAt) ||
      record.verifiedAt > now || !valid(section, record.value, now)) return null;
    const value = record.value;
    const display = {
      balance: () => ({ total: value.total }),
      earned: () => ({ day: value.day, amount: value.amount }),
      plans: () => ({ count: value.count, validUntil: value.validUntil }),
      chat: () => ({ day: value.day, validUntil: value.validUntil, used: value.used, limit: value.limit,
        configuredLimit: value.configuredLimit, remaining: value.remaining, budget: value.budget,
        rollingCapacity: value.rollingCapacity, policyActive: value.policyActive }),
    };
    return { verifiedAt: record.verifiedAt, value: display[section]() as DashboardSections[K] };
  } catch { return null; }
}

export function writeDashboardSection<K extends keyof DashboardSections>(userId: string, section: K, value: DashboardSections[K], verifiedAt = Date.now(), requestedAt = verifiedAt) {
  try {
    const key = keyFor(userId, section);
    let previous;
    try { previous = JSON.parse(window.localStorage.getItem(key) ?? 'null'); } catch { /* Replace corrupt records. */ }
    if (previous?.version === version && previous.userId === userId && count(previous.requestedAt) &&
      previous.requestedAt > requestedAt && previous.requestedAt <= Date.now()) return;
    window.localStorage.setItem(key, JSON.stringify({ version, userId, verifiedAt, requestedAt, value }));
  } catch { /* Storage is optional. */ }
}

export function clearDashboardSection(userId: string, section: keyof DashboardSections) {
  try { window.localStorage.removeItem(keyFor(userId, section)); } catch { /* Storage is optional. */ }
}

export function clearDashboardDisplaySnapshot(userId?: string) {
  try {
    const storage = window.localStorage;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (key?.startsWith(prefix) && (!userId || key === `${prefix}v1:${userId}` || key.startsWith(`${prefix}v2:${userId}:`))) {
        storage.removeItem(key);
      }
    }
  } catch { /* Storage is optional. */ }
}
