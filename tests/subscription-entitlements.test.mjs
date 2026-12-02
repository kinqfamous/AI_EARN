import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateStackedReward, calculateEntitlements } from '../src/lib/subscriptions/entitlements.ts';
import { plans } from './helpers/plan-catalog.mjs';

const NOW = '2026-11-15T12:00:00.000Z';
const subscription = (id, planId, overrides = {}) => ({
  id,
  planId,
  activatedAt: '2026-11-01T00:00:00.000Z',
  expiresAt: '2026-12-01T00:00:00.000Z',
  earnedDiamonds: 0,
  ...overrides,
});

test('Basic plus Elite stacks to 150 chats and 7 eligible diamonds per chat', () => {
  const result = calculateEntitlements([subscription('basic-1', 'basic'), subscription('elite-1', 'elite')], NOW, plans);
  assert.equal(result.dailyChatLimit, 150);
  assert.equal(result.eligibleDiamondsPerChat, 7);
});

test('Starter plus Basic plus Elite stacks to 169 chats and 8 diamonds', () => {
  const result = calculateEntitlements([subscription('starter-1', 'starter'), subscription('basic-1', 'basic'), subscription('elite-1', 'elite')], NOW, plans);
  assert.equal(result.dailyChatLimit, 169);
  assert.equal(result.eligibleDiamondsPerChat, 8);
});

test('Pro plus Business plus Elite stacks to 246 chats and 12 diamonds', () => {
  const result = calculateEntitlements([subscription('pro-1', 'pro'), subscription('business-1', 'business'), subscription('elite-1', 'elite')], NOW, plans);
  assert.equal(result.dailyChatLimit, 246);
  assert.equal(result.eligibleDiamondsPerChat, 12);
});

test('one chat creates one contribution per eligible subscription and one total', () => {
  const result = allocateStackedReward({ chatRequestId: 'chat-1', plans, subscriptions: [subscription('basic-1', 'basic'), subscription('elite-1', 'elite')], completedAt: NOW });
  assert.deepEqual(result.contributions.map((item) => item.diamonds), [2, 5]);
  assert.equal(result.totalDiamonds, 7);
});

test('exhausted Basic stops contributing while Elite continues', () => {
  const subscriptions = [subscription('basic-1', 'basic', { earnedDiamonds: 960 }), subscription('elite-1', 'elite')];
  assert.equal(calculateEntitlements(subscriptions, NOW, plans).eligibleDiamondsPerChat, 5);
});

test('expiration removes only the expired subscription allowance and rate', () => {
  const basic = subscription('basic-1', 'basic', { expiresAt: '2026-11-10T00:00:00.000Z', earnedDiamonds: 100 });
  const elite = subscription('elite-1', 'elite', { activatedAt: '2026-11-10T00:00:00.000Z', expiresAt: '2026-12-10T00:00:00.000Z' });
  const result = calculateEntitlements([basic, elite], NOW, plans);
  assert.equal(result.dailyChatLimit, 134);
  assert.equal(result.eligibleDiamondsPerChat, 5);
  assert.equal(basic.earnedDiamonds, 100);
});

test('a 30-day subscription remains active on day 29 and expires at the exact exclusive boundary', () => {
  const paid = subscription('basic-boundary', 'basic', {
    activatedAt: '2026-10-01T12:00:00.000Z',
    expiresAt: '2026-10-31T12:00:00.000Z',
  });
  assert.equal(calculateEntitlements([paid], '2026-10-30T12:00:00.000Z', plans).dailyChatLimit, 16);
  const atExpiry = calculateEntitlements([paid], '2026-10-31T12:00:00.000Z', plans);
  assert.equal(atExpiry.isFreeFallback, true);
  assert.equal(atExpiry.dailyChatLimit, 10);
});

test('a post-expiry restart takes the new activation window without reviving the prior row', () => {
  const prior = subscription('basic-old', 'basic', {
    activatedAt: '2026-10-01T12:00:00.000Z',
    expiresAt: '2026-10-31T12:00:00.000Z',
  });
  const restarted = subscription('basic-new', 'basic', {
    activatedAt: '2026-11-02T12:00:00.000Z',
    expiresAt: '2026-12-02T12:00:00.000Z',
  });
  const inGap = calculateEntitlements([prior, restarted], '2026-11-01T12:00:00.000Z', plans);
  assert.equal(inGap.isFreeFallback, true);
  assert.equal(inGap.dailyChatLimit, 10);
  const restartedNow = calculateEntitlements([prior, restarted], '2026-11-03T12:00:00.000Z', plans);
  assert.equal(restartedNow.isFreeFallback, false);
  assert.equal(restartedNow.activeSubscriptions[0].id, 'basic-new');
  assert.equal(restartedNow.dailyChatLimit, 16);
});

test('each cap is independent and a final partial contribution is allowed', () => {
  const subscriptions = [subscription('basic-1', 'basic', { earnedDiamonds: 959 }), subscription('elite-1', 'elite', { earnedDiamonds: 20_099 })];
  const result = allocateStackedReward({ chatRequestId: 'chat-final', plans, subscriptions, completedAt: NOW });
  assert.equal(result.totalDiamonds, 2);
  assert.deepEqual(result.contributions.map((item) => item.diamonds), [1, 1]);
  assert.deepEqual(result.subscriptions.map((item) => item.earnedDiamonds), [960, 20_100]);
});

test('each subscription stops paying once its own UTC daily diamond allowance is exhausted', () => {
  const subscriptions = [subscription('starter-1', 'starter'), subscription('elite-1', 'elite')];
  const result = allocateStackedReward({ chatRequestId: 'daily-cap', plans, subscriptions, completedAt: NOW, dailyEarnedBySubscription: new Map([['starter-1', 19], ['elite-1', 665]]) });
  assert.deepEqual(result.contributions.map((item) => [item.planId, item.diamonds]), [['elite', 5]]);
});

test('the same chat and subscription contribution is idempotent', () => {
  const subscriptions = [subscription('basic-1', 'basic'), subscription('elite-1', 'elite')];
  const result = allocateStackedReward({ chatRequestId: 'chat-1', plans, subscriptions, completedAt: NOW, existingContributionKeys: new Set(['chat-1:basic-1', 'chat-1:elite-1']) });
  assert.equal(result.totalDiamonds, 0);
  assert.equal(result.contributions.length, 0);
});

test('duplicate tiers and more than three active plans are rejected', () => {
  assert.throws(() => calculateEntitlements([subscription('b1', 'basic'), subscription('b2', 'basic')], NOW, plans), /Duplicate/);
  assert.throws(() => calculateEntitlements([
    subscription('s', 'starter'), subscription('b', 'basic'), subscription('p', 'pro'), subscription('biz', 'business'),
  ], NOW, plans), /At most three/);
});

test('no active paid plan uses the free fallback without reviving expired plans', () => {
  const result = calculateEntitlements([subscription('basic-1', 'basic', { expiresAt: '2026-11-10T00:00:00.000Z' })], NOW, plans);
  assert.equal(result.isFreeFallback, true);
  assert.equal(result.dailyChatLimit, 10);
  assert.equal(result.eligibleDiamondsPerChat, 1);
});

test('all six database-shaped plan rows display and enforce the same reward values', () => {
  const caps = { free: 300, starter: 570, basic: 960, pro: 2_880, business: 9_600, elite: 20_100 };
  assert.equal(plans.length, 6);
  for (const plan of plans) {
    assert.equal(plan.monthlyDiamondCap, caps[plan.id], `${plan.id} display cap`);
    assert.equal(plan.maxChatsPerUtcDay * plan.diamondsPerEligibleChat * 30, plan.monthlyDiamondCap, `${plan.id} 30-day total`);
    assert.equal(plan.maxChatsPerUtcDay * plan.diamondsPerEligibleChat, ({ free: 10, starter: 19, basic: 32, pro: 96, business: 320, elite: 670 })[plan.id], `${plan.id} daily total`);
    assert.equal(plan.monthlyDiamondCap / 100, ({ free: 3, starter: 5.7, basic: 9.6, pro: 28.8, business: 96, elite: 201 })[plan.id], `${plan.id} gross reward value`);
    const roi = plan.monthlyPriceUsdc === 0 ? null : Math.round(((plan.monthlyDiamondCap / 100 - plan.monthlyPriceUsdc) / plan.monthlyPriceUsdc) * 100);
    assert.equal(roi, ({ free: null, starter: 90, basic: 92, pro: 92, business: 92, elite: 101 })[plan.id], `${plan.id} baseline gross ROI`);
    if (plan.id === 'free') {
      const fallback = calculateEntitlements([], NOW, plans);
      assert.equal(fallback.dailyChatLimit, plan.maxChatsPerUtcDay);
      assert.equal(fallback.eligibleDiamondsPerChat, plan.diamondsPerEligibleChat);
      const exhausted = calculateEntitlements([], NOW, plans, plan.monthlyDiamondCap);
      assert.equal(exhausted.eligibleDiamondsPerChat, 0, 'Free effective reward at rolling 30-day cap');
      assert.equal(exhausted.dailyDiamondPotential, 0, 'Free daily potential at rolling 30-day cap');
      assert.equal(calculateEntitlements([], NOW, plans, plan.monthlyDiamondCap - 1).eligibleDiamondsPerChat, 1, 'Free final partial reward');
      continue;
    }
    const atLimit = calculateEntitlements([subscription(`${plan.id}-full`, plan.id, { earnedDiamonds: plan.monthlyDiamondCap })], NOW, plans);
    assert.equal(atLimit.activeSubscriptions[0].remainingDiamondCapacity, 0, `${plan.id} remaining period cap`);
    assert.equal(atLimit.activeSubscriptions[0].eligibleDiamondRate, 0, `${plan.id} effective reward at cap`);
    const oneLeft = allocateStackedReward({
      chatRequestId: `final-${plan.id}`,
      plans,
      subscriptions: [subscription(`${plan.id}-almost-full`, plan.id, { earnedDiamonds: plan.monthlyDiamondCap - 1 })],
      completedAt: NOW,
    });
    assert.equal(oneLeft.totalDiamonds, 1, `${plan.id} final partial reward`);
  }
});
