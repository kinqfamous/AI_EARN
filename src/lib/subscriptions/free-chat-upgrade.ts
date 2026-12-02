import type { EntitlementSummary, SubscriptionEntitlement } from './entitlements';

type ReportedSubscription = Omit<SubscriptionEntitlement, 'eligibleDiamondRate' | 'diamondsPerEligibleChat'> & {
  eligibleDiamondRate?: number;
  diamondsPerEligibleChat?: number;
};
export type AuthoritativeChatEntitlements = Omit<EntitlementSummary, 'activeSubscriptions'> & {
  activeSubscriptions: ReportedSubscription[];
  dailyChats?: number;
};
export type EntitlementLoadState = {
  userId: string;
  status: 'loading' | 'ready' | 'error';
  validUntil: number;
};
export type FreeChatUpgrade = { reason: 'daily' | 'reward'; used: number; limit: number; nextEligibleAt?: string | null };

const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function readChatAllowance(raw: unknown, requestedAt: number, now: number) {
  const value = raw as (AuthoritativeChatEntitlements & { dailyChats: number }) | null;
  const day = new Date(now).toISOString().slice(0, 10);
  const serverTime = Date.parse(value?.serverTime ?? '');
  if (!value || !Number.isFinite(serverTime) || new Date(serverTime).toISOString().slice(0, 10) !== day ||
      !count(value.dailyChats) || !count(value.dailyChatLimit) || !count(value.eligibleDiamondsPerChat) ||
      (value.remainingRewardSlots !== undefined && !count(value.remainingRewardSlots)) ||
      typeof value.isFreeFallback !== 'boolean' || !Array.isArray(value.activeSubscriptions) ||
      value.activeSubscriptionCount !== value.activeSubscriptions.length ||
      !value.activeSubscriptions.every(item => item && Date.parse(item.expiresAt) > serverTime &&
        count(item.remainingDiamondCapacity) && count(item.dailyChatLimit) &&
        (value.policyActive === true || count(item.eligibleDiamondRate)))) {
    throw new Error('INVALID_CHAT_ALLOWANCE');
  }
  if (value.policyActive === true && (!count(value.remainingRewardSlots) || !count(value.dailyDiamondPotential))) {
    throw new Error('INVALID_POLICY_ALLOWANCE');
  }
  const rewardSlots = value.remainingRewardSlots ?? (value.policyActive === false
    ? value.eligibleDiamondsPerChat > 0 ? Math.max(0, value.dailyChatLimit - value.dailyChats) : 0
    : value.dailyChatLimit);
  const combinedRemaining = value.combinedChatRemaining ?? Math.min(
    Math.max(0, value.dailyChatLimit - value.dailyChats), rewardSlots,
  );
  const combinedLimit = value.combinedChatLimit ?? value.dailyChats + combinedRemaining;
  if (!count(combinedLimit) || !count(combinedRemaining)) throw new Error('INVALID_COMBINED_CHAT_ALLOWANCE');
  const budget = value.dailyDiamondPotential ??
    (value.isFreeFallback ? value.eligibleDiamondsPerChat * value.dailyChatLimit :
      value.activeSubscriptions.reduce((sum, item) => sum +
        Math.min(item.remainingDiamondCapacity, item.eligibleDiamondRate! * item.dailyChatLimit), 0));
  if (!count(budget)) throw new Error('INVALID_CHAT_BUDGET');
  const midnight = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
  const validUntil = Math.min(midnight, entitlementValidUntil(value, requestedAt),
    ...value.activeSubscriptions.map(item => Date.parse(item.expiresAt)));
  if (validUntil <= now) throw new Error('EXPIRED_CHAT_ALLOWANCE');
  return {
    entitlements: { ...value, combinedChatLimit: combinedLimit, combinedChatRemaining: combinedRemaining, dailyDiamondPotential: budget },
    daily: { day, validUntil, used: value.dailyChats, limit: combinedLimit, configuredLimit: value.dailyChatLimit,
      budget, rollingCapacity: value.rollingDiamondCapacityRemaining ?? value.freeRemainingThirtyDayCapacity ?? value.remainingRewardSlots ?? 0,
      remaining: combinedRemaining,
      policyActive: value.policyActive === true },
  };
}

export function entitlementSnapshotCurrent(
  snapshot: EntitlementLoadState | null,
  entitlements: AuthoritativeChatEntitlements,
  authenticatedUserId: string | null,
  utcDate: string,
  now = Date.now(),
): boolean {
  const serverTime = Date.parse(entitlements.serverTime ?? '');
  return Boolean(authenticatedUserId && snapshot?.userId === authenticatedUserId && snapshot.status === 'ready' &&
    Number.isFinite(snapshot.validUntil) && now < snapshot.validUntil && Number.isFinite(serverTime) &&
    new Date(serverTime).toISOString().slice(0, 10) === utcDate);
}

/** Presentation only: consume the RPC's eligibility; never allocate or calculate rewards. */
export function getFreeChatUpgrade(
  entitlements: AuthoritativeChatEntitlements,
  snapshot: EntitlementLoadState | null,
  authenticatedUserId: string | null,
  now = Date.now(),
): FreeChatUpgrade | null {
  if (!authenticatedUserId || snapshot?.userId !== authenticatedUserId || snapshot.status !== 'ready' ||
      !Number.isFinite(snapshot.validUntil) || now >= snapshot.validUntil) return null;
  if (entitlements.activeSubscriptionCount !== 0 || !Array.isArray(entitlements.activeSubscriptions) ||
      entitlements.activeSubscriptions.length !== 0 || entitlements.isFreeFallback !== true) return null;
  if (typeof entitlements.policyActive !== 'boolean') return null;
  const used = entitlements.dailyChats;
  const limit = entitlements.combinedChatLimit ?? entitlements.dailyChatLimit;
  if (!Number.isSafeInteger(used) || used! < 0 || !Number.isSafeInteger(limit) || limit! <= 0) return null;
  if (entitlements.policyActive === true && (!Number.isSafeInteger(entitlements.freeDailyChatLimit) || entitlements.freeDailyChatLimit! <= 0)) return null;
  const remaining = entitlements.combinedChatRemaining ?? Math.min(
    Math.max(0, limit! - used!), entitlements.remainingRewardSlots ??
      (entitlements.policyActive === false ? entitlements.eligibleDiamondsPerChat > 0 ? limit! : 0 : limit!),
  );
  if (remaining === 0) {
    const reason = used! >= entitlements.dailyChatLimit ? 'daily' : 'reward';
    return { reason, used: used!, limit: entitlements.combinedChatLimit ?? used! + remaining,
      ...(entitlements.freeNextEligibleAt ? { nextEligibleAt: entitlements.freeNextEligibleAt } : {}) };
  }
  return null;
}

/** Expire UI evidence at an existing server deadline, including subscription expiry; no polling. */
export function entitlementValidUntil(entitlements: AuthoritativeChatEntitlements, receivedAt = Date.now()): number {
  const serverNow = Date.parse(entitlements.serverTime ?? '');
  if (!Number.isFinite(serverNow)) return 0;
  const midnight = new Date(serverNow); midnight.setUTCHours(24, 0, 0, 0);
  const deadlines = [midnight.getTime(), ...[
    entitlements.rewardPolicyNextAt, entitlements.freeNextEligibleAt, entitlements.rewardReservationExpiresAt,
    ...entitlements.activeSubscriptions.map(subscription => subscription.expiresAt),
  ].map(value => Date.parse(value ?? ''))].filter(time => Number.isFinite(time) && time > serverNow);
  return receivedAt + Math.min(...deadlines) - serverNow;
}
