import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReferralLink,
  calculateReferralAllowance,
  commissionFractionalUnits,
  generateReferralCode,
  isValidReferralCode,
  normalizeReferralCode,
  previousCompletedUtcDate,
  splitCommissionSettlement,
} from '../src/lib/referrals/core.ts';
import { allocateStackedReward, calculateEntitlements } from '../src/lib/subscriptions/entitlements.ts';
import { plans } from './helpers/plan-catalog.mjs';

const NOW = '2026-10-30T12:00:00.000Z';
const active = (planId, overrides = {}) => ({ planId, activatedAt: '2026-10-01T00:00:00.000Z', expiresAt: '2026-11-01T00:00:00.000Z', ...overrides });

test('referral codes are random-looking, format-valid, and normalized case-insensitively', () => {
  const codes = new Set(Array.from({ length: 1000 }, generateReferralCode));
  assert.equal(codes.size, 1000);
  assert([...codes].every(isValidReferralCode));
  assert.equal(normalizeReferralCode('  earn2ABC3456  '), 'EARN2ABC3456');
  assert.equal(isValidReferralCode('earn2abc3456'), true);
  assert.equal(isValidReferralCode('EARN01IO'), false);
});

test('referral links use the provided origin and register path', () => {
  assert.equal(buildReferralLink('https://app.example.org/base', 'earn23456789'), 'https://app.example.org/register?ref=EARN23456789');
  assert.throws(() => buildReferralLink('https://app.example.org', 'bad-code'), /Invalid/);
});

test('Free, Starter, and Basic use their exact direct referral limits', () => {
  assert.equal(calculateReferralAllowance([], 4, NOW).limit, 5);
  assert.equal(calculateReferralAllowance([active('starter')], 12, NOW).limit, 20);
  assert.equal(calculateReferralAllowance([active('basic')], 32, NOW).limit, 50);
});

test('active subscription limits use the highest tier and do not add allowances', () => {
  assert.equal(calculateReferralAllowance([active('starter'), active('basic')], 0, NOW).limit, 50);
  assert.equal(calculateReferralAllowance([active('starter'), active('pro')], 2_000, NOW).unlimited, true);
  assert.equal(calculateReferralAllowance([active('basic'), active('elite')], 2_000, NOW).unlimited, true);
});

test('expired tiers lower new-referral capacity without deleting existing referrals', () => {
  const existing = 200;
  const allowance = calculateReferralAllowance([active('pro', { expiresAt: '2026-10-29T00:00:00.000Z' })], existing, NOW);
  assert.equal(allowance.limit, 5);
  assert.equal(allowance.remaining, 0);
  assert.equal(allowance.canAcquire, false);
  assert.equal(allowance.overLimit, true);
  assert.equal(allowance.existingCount, existing);
});

test('exact 10 percent commissions use integer tenths without per-chat rounding', () => {
  assert.equal(commissionFractionalUnits(5n), 5n);
  assert.equal(commissionFractionalUnits(10n), 10n);
  assert.equal(commissionFractionalUnits(2_500n), 2_500n);
  assert.deepEqual(splitCommissionSettlement(5n), { fractionalUnitsToSettle: 5n, wholeDiamonds: 0n, remainderFractionalUnits: 5n });
  assert.deepEqual(splitCommissionSettlement(5n, 5n), { fractionalUnitsToSettle: 10n, wholeDiamonds: 1n, remainderFractionalUnits: 0n });
  assert.deepEqual(splitCommissionSettlement(17n, 8n), { fractionalUnitsToSettle: 25n, wholeDiamonds: 2n, remainderFractionalUnits: 5n });
});

test('free eligible chats and stacked paid chats each contribute to referral settlement', () => {
  const free = calculateEntitlements([], NOW, plans);
  assert.equal(free.isFreeFallback, true);
  assert.equal(free.eligibleDiamondsPerChat, 1);
  const freeCommission = Array.from({ length: 10 }, () => commissionFractionalUnits(BigInt(free.eligibleDiamondsPerChat)))
    .reduce((sum, amount) => sum + amount, 0n);
  assert.deepEqual(splitCommissionSettlement(freeCommission), {
    fractionalUnitsToSettle: 10n, wholeDiamonds: 1n, remainderFractionalUnits: 0n,
  });

  const paidChats = Array.from({ length: 5 }, (_, index) => allocateStackedReward({
    chatRequestId: `paid-chat-${index}`,
    plans,
    subscriptions: [
      { ...active('starter'), id: 'starter-1', earnedDiamonds: 0 },
      { ...active('basic'), id: 'basic-1', earnedDiamonds: 0 },
    ],
    completedAt: NOW,
  }));
  assert(paidChats.every((paid) => paid.contributions.length === 2));
  assert(paidChats.every((paid) => paid.totalDiamonds === paid.contributions.reduce((sum, contribution) => sum + contribution.diamonds, 0)));
  const paidCommission = paidChats.reduce((sum, paid) => sum + commissionFractionalUnits(BigInt(paid.totalDiamonds)), 0n);
  assert.deepEqual(splitCommissionSettlement(paidCommission), {
    fractionalUnitsToSettle: 10n,
    wholeDiamonds: 1n,
    remainderFractionalUnits: 0n,
  });
});

test('daily settlement boundary is the previous completed UTC date', () => {
  assert.equal(previousCompletedUtcDate(new Date('2026-11-11T00:00:00.000Z')), '2026-11-10');
  assert.equal(previousCompletedUtcDate(new Date('2026-11-11T00:00:01.000Z')), '2026-11-10');
  assert.equal(previousCompletedUtcDate(new Date('2026-11-11T23:00:00.000Z')), '2026-11-10');
});
