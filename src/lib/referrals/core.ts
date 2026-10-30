import { randomInt } from 'node:crypto';
import type { PlanId } from '../config.ts';

export const REFERRAL_COMMISSION_BPS = 1_000;
export const REFERRAL_FRACTIONAL_UNITS_PER_DIAMOND = 10n;
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const REFERRAL_CODE_PATTERN = /^EARN[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;

export type ReferralPlanSubscription = {
  planId: Exclude<PlanId, 'free'>;
  activatedAt: string;
  expiresAt: string;
};

export type ReferralAllowance = {
  limit: number | null;
  existingCount: number;
  remaining: number | null;
  unlimited: boolean;
  canAcquire: boolean;
  overLimit: boolean;
};

const timestamp = (value: string): number => {
  const result = Date.parse(value);
  if (!Number.isFinite(result)) throw new TypeError(`Invalid timestamp: ${value}`);
  return result;
};

const PLAN_REFERRAL_LIMIT: Record<PlanId, number | null> = {
  free: 5,
  starter: 20,
  basic: 50,
  pro: null,
  business: null,
  elite: null,
};

/** The highest active tier allowance applies; allowances never add together. */
export function calculateReferralAllowance(
  subscriptions: readonly ReferralPlanSubscription[],
  existingCount: number,
  at: string,
): ReferralAllowance {
  if (!Number.isSafeInteger(existingCount) || existingCount < 0) throw new RangeError('Referral count must be a non-negative safe integer');
  const now = timestamp(at);
  const activeLimits = subscriptions
    .filter((subscription) => timestamp(subscription.activatedAt) <= now && now < timestamp(subscription.expiresAt))
    .map((subscription) => PLAN_REFERRAL_LIMIT[subscription.planId]);
  const finiteLimits = activeLimits.filter((value): value is number => value !== null);
  const limit = activeLimits.includes(null) ? null : finiteLimits.length ? Math.max(...finiteLimits) : PLAN_REFERRAL_LIMIT.free;
  const unlimited = limit === null;
  const remaining = unlimited ? null : Math.max(0, limit - existingCount);
  return { limit, existingCount, remaining, unlimited, canAcquire: unlimited || existingCount < limit, overLimit: !unlimited && existingCount > limit };
}

export function normalizeReferralCode(value: string): string {
  return value.trim().toUpperCase();
}

export function isValidReferralCode(value: string): boolean {
  return REFERRAL_CODE_PATTERN.test(normalizeReferralCode(value));
}

/** Uses cryptographic randomness; uniqueness is enforced by the database constraint. */
export function generateReferralCode(): string {
  let suffix = '';
  for (let i = 0; i < 8; i += 1) suffix += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `EARN${suffix}`;
}

export function buildReferralLink(baseUrl: string, code: string): string {
  const normalized = normalizeReferralCode(code);
  if (!isValidReferralCode(normalized)) throw new TypeError('Invalid referral code');
  const url = new URL('/register', baseUrl);
  url.searchParams.set('ref', normalized);
  return url.toString();
}

/** Returns exact tenths of a diamond, never a floating-point amount. */
export function commissionFractionalUnits(eligibleDiamonds: bigint, rateBps = REFERRAL_COMMISSION_BPS): bigint {
  if (eligibleDiamonds < 0n) throw new RangeError('Eligible diamonds cannot be negative');
  if (!Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > 10_000) throw new RangeError('Invalid commission rate');
  return eligibleDiamonds * BigInt(rateBps) * REFERRAL_FRACTIONAL_UNITS_PER_DIAMOND / 10_000n;
}

export function splitCommissionSettlement(pendingFractionalUnits: bigint, carryFractionalUnits = 0n): {
  fractionalUnitsToSettle: bigint;
  wholeDiamonds: bigint;
  remainderFractionalUnits: bigint;
} {
  if (pendingFractionalUnits < 0n || carryFractionalUnits < 0n || carryFractionalUnits >= REFERRAL_FRACTIONAL_UNITS_PER_DIAMOND) {
    throw new RangeError('Invalid pending amount or fractional carry');
  }
  const total = pendingFractionalUnits + carryFractionalUnits;
  return {
    fractionalUnitsToSettle: total,
    wholeDiamonds: total / REFERRAL_FRACTIONAL_UNITS_PER_DIAMOND,
    remainderFractionalUnits: total % REFERRAL_FRACTIONAL_UNITS_PER_DIAMOND,
  };
}

export function previousCompletedUtcDate(now: Date): string {
  if (!Number.isFinite(now.getTime())) throw new TypeError('Invalid current time');
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 86_400_000).toISOString().slice(0, 10);
}
