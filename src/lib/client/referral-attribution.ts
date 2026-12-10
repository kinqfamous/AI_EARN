export type ReferralAttributionOutcome =
  | 'ATTRIBUTED'
  | 'ALREADY_ATTRIBUTED'
  | 'INVALID_CODE'
  | 'SELF_REFERRAL'
  | 'REFERRER_LIMIT_REACHED'
  | 'ATTRIBUTION_LOCKED'
  | 'TEMPORARY_FAILURE';

export type ReferralAttributionResult = {
  outcome: ReferralAttributionOutcome;
  reason: string;
  attempts: number;
};

type SavedReferralState = ReferralAttributionResult & { code: string };
type Attribution = {
  userId: string;
  code: string;
  result?: ReferralAttributionResult;
  requests: Map<string, Promise<ReferralAttributionResult>>;
};

const normalize = (code: string) => code.trim().toUpperCase();
const stateStorageKey = (userId: string) => `aiearn-referral-attribution-state:${userId}`;
const legacyNoticeStorageKey = (userId: string) => `aiearn-referral-result:${userId}`;
const maxAttempts = 5;
const maxAttemptsPerRun = 3;
const retryDelays = [300, 1200];
const permanentOutcomes = new Set<ReferralAttributionOutcome>([
  'ATTRIBUTED', 'ALREADY_ATTRIBUTED', 'INVALID_CODE', 'SELF_REFERRAL',
  'REFERRER_LIMIT_REACHED', 'ATTRIBUTION_LOCKED',
]);

export function pendingReferralStorageKey(userId: string) {
  return `aiearn-pending-referral:${userId}`;
}

export function readPendingReferralCode(userId: string, fallback = '') {
  try {
    const saved = sessionStorage.getItem(pendingReferralStorageKey(userId));
    return normalize(saved || fallback);
  } catch {
    return normalize(fallback);
  }
}

export function savePendingReferralCode(userId: string, code: string) {
  try { sessionStorage.setItem(pendingReferralStorageKey(userId), normalize(code)); } catch { /* Auth metadata remains the fallback. */ }
}

export function clearPendingReferralCode(userId: string) {
  try { sessionStorage.removeItem(pendingReferralStorageKey(userId)); } catch { /* Storage may be unavailable. */ }
}

function removeLegacyNotice(userId: string) {
  try { localStorage.removeItem(legacyNoticeStorageKey(userId)); } catch { /* Browser storage can be unavailable. */ }
}

export function readReferralAttributionState(userId: string, code: string): ReferralAttributionResult | null {
  removeLegacyNotice(userId);
  try {
    const saved = JSON.parse(localStorage.getItem(stateStorageKey(userId)) || 'null') as Partial<SavedReferralState> | null;
    if (!saved || saved.code !== normalize(code) || typeof saved.outcome !== 'string') return null;
    const allowed: ReferralAttributionOutcome[] = [
      'ATTRIBUTED', 'ALREADY_ATTRIBUTED', 'INVALID_CODE', 'SELF_REFERRAL',
      'REFERRER_LIMIT_REACHED', 'ATTRIBUTION_LOCKED', 'TEMPORARY_FAILURE',
    ];
    if (!allowed.includes(saved.outcome as ReferralAttributionOutcome)) return null;
    return {
      outcome: saved.outcome as ReferralAttributionOutcome,
      reason: typeof saved.reason === 'string' ? saved.reason : 'UNKNOWN',
      attempts: Number.isInteger(saved.attempts) ? Math.max(0, Number(saved.attempts)) : 0,
    };
  } catch { return null; }
}

export function saveReferralAttributionState(userId: string, code: string, result: ReferralAttributionResult) {
  removeLegacyNotice(userId);
  try {
    localStorage.setItem(stateStorageKey(userId), JSON.stringify({ code: normalize(code), ...result } satisfies SavedReferralState));
  } catch { /* The database RPC remains authoritative if storage is unavailable. */ }
}

function resultForReason(reason: unknown, attempts: number): ReferralAttributionResult {
  const outcome = typeof reason === 'string' && [
    'ATTRIBUTED', 'ALREADY_ATTRIBUTED', 'INVALID_CODE', 'SELF_REFERRAL',
    'REFERRER_LIMIT_REACHED', 'ATTRIBUTION_LOCKED',
  ].includes(reason) ? reason as ReferralAttributionOutcome : 'TEMPORARY_FAILURE';
  return { outcome, reason: typeof reason === 'string' ? reason : 'UNAVAILABLE', attempts };
}

export function referralAttributionResult(reason: unknown, attempts = 1): ReferralAttributionResult {
  return resultForReason(reason, attempts);
}

export function createReferralAttribution(fetchImpl: typeof fetch = fetch, wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const active = new Map<string, Attribution>();

  const submit = (userId: string, token: string, rawCode: string): Promise<ReferralAttributionResult> => {
    const code = normalize(rawCode);
    const key = `${userId}:${code}`;
    const previous = readReferralAttributionState(userId, code);
    if (previous && permanentOutcomes.has(previous.outcome)) return Promise.resolve(previous);

    let entry = active.get(key);
    if (!entry) {
      entry = { userId, code, requests: new Map() };
      active.set(key, entry);
    }
    if (entry.result && permanentOutcomes.has(entry.result.outcome)) return Promise.resolve(entry.result);
    const pending = entry.requests.get(token);
    if (pending) return pending;

    const priorAttempts = previous?.attempts ?? entry.result?.attempts ?? 0;
    if (priorAttempts >= maxAttempts) {
      const exhausted = previous ?? entry.result ?? { outcome: 'TEMPORARY_FAILURE' as const, reason: 'RETRY_LIMIT_REACHED', attempts: maxAttempts };
      saveReferralAttributionState(userId, code, exhausted);
      entry.result = exhausted;
      return Promise.resolve(exhausted);
    }

    const request = (async () => {
      let result: ReferralAttributionResult = previous ?? { outcome: 'TEMPORARY_FAILURE', reason: 'NOT_ATTEMPTED', attempts: priorAttempts };
      let attemptsThisRun = 0;
      while (attemptsThisRun < maxAttemptsPerRun && result.attempts < maxAttempts) {
        if (attemptsThisRun > 0) await wait(retryDelays[attemptsThisRun - 1] ?? retryDelays.at(-1)!);
        attemptsThisRun += 1;
        const attempts = result.attempts + 1;
        try {
          const response = await fetchImpl('/api/referrals/attribute', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ referralCode: code }),
            cache: 'no-store',
            signal: AbortSignal.timeout(15_000),
          });
          const payload = await response.json().catch(() => ({})) as { reason?: unknown; code?: unknown };
          result = response.ok
            ? resultForReason(payload.reason, attempts)
            : { outcome: 'TEMPORARY_FAILURE', reason: typeof payload.code === 'string' ? payload.code : `HTTP_${response.status}`, attempts };
        } catch {
          result = { outcome: 'TEMPORARY_FAILURE', reason: 'NETWORK_OR_TIMEOUT', attempts };
        }
        saveReferralAttributionState(userId, code, result);
        if (result.outcome !== 'TEMPORARY_FAILURE') {
          clearPendingReferralCode(userId);
          break;
        }
      }
      entry!.result = result;
      return result;
    })().finally(() => { entry!.requests.delete(token); });
    entry.requests.set(token, request);
    return request;
  };

  return { submit };
}
