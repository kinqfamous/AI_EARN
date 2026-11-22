import type { EntitlementSummary } from './entitlements';

export type AuthoritativeChatEntitlements = EntitlementSummary & { dailyChats?: number };
export type EntitlementLoadState = {
  userId: string;
  status: 'loading' | 'ready' | 'error';
  validUntil: number;
};
export type FreeChatUpgrade = { reason: 'daily' | 'rolling'; used: number; limit: number };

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
  const used = entitlements.dailyChats;
  const limit = entitlements.policyActive === true ? entitlements.freeDailyChatLimit : entitlements.dailyChatLimit;
  if (!Number.isSafeInteger(used) || used! < 0 || !Number.isSafeInteger(limit) || limit! <= 0) return null;
  if (entitlements.policyActive === true) {
    if (entitlements.remainingRewardSlots !== 0) return null;
    // Rolling cap takes precedence when both limitations apply. Never promise a daily reset then.
    if (entitlements.freeRollingCapReached === true) return { reason: 'rolling', used: used!, limit: limit! };
    if (entitlements.freeRollingCapReached === false && used! >= limit!) return { reason: 'daily', used: used!, limit: limit! };
  } else if (entitlements.policyActive === false) {
    // Pre-activation RPC returns min(Free rate, remaining rolling capacity).
    // Zero means no rolling capacity; a positive rate plus the server usage counter confirms daily exhaustion.
    if (entitlements.eligibleDiamondsPerChat === 0) return { reason: 'rolling', used: used!, limit: limit! };
    if (entitlements.eligibleDiamondsPerChat > 0 && used! >= limit!) return { reason: 'daily', used: used!, limit: limit! };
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
