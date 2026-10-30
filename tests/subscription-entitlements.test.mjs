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

test('Basic plus Elite stacks to 340 chats and 5 eligible diamonds per chat', () => {
  const result = calculateEntitlements([subscription('basic-1', 'basic'), subscription('elite-1', 'elite')], NOW, plans);
  assert.equal(result.dailyChatLimit, 340);
  assert.equal(result.eligibleDiamondsPerChat, 5);
});

test('Starter plus Basic plus Elite stacks to 365 chats and 6 diamonds', () => {
  const result = calculateEntitlements([subscription('starter-1', 'starter'), subscription('basic-1', 'basic'), subscription('elite-1', 'elite')], NOW, plans);
  assert.equal(result.dailyChatLimit, 365);
  assert.equal(result.eligibleDiamondsPerChat, 6);
});

test('Pro plus Business plus Elite stacks to 525 chats and 9 diamonds', () => {
  const result = calculateEntitlements([subscription('pro-1', 'pro'), subscription('business-1', 'business'), subscription('elite-1', 'elite')], NOW, plans);
  assert.equal(result.dailyChatLimit, 525);
  assert.equal(result.eligibleDiamondsPerChat, 9);
});

test('one chat creates one contribution per eligible subscription and one total', () => {
  const result = allocateStackedReward({ chatRequestId: 'chat-1', plans, subscriptions: [subscription('basic-1', 'basic'), subscription('elite-1', 'elite')], completedAt: NOW });
  assert.deepEqual(result.contributions.map((item) => item.diamonds), [1, 4]);
  assert.equal(result.totalDiamonds, 5);
});

test('exhausted Basic stops contributing while Elite continues', () => {
  const subscriptions = [subscription('basic-1', 'basic', { earnedDiamonds: 900 }), subscription('elite-1', 'elite')];
  assert.equal(calculateEntitlements(subscriptions, NOW, plans).eligibleDiamondsPerChat, 4);
});

test('expiration removes only the expired subscription allowance and rate', () => {
  const basic = subscription('basic-1', 'basic', { expiresAt: '2026-11-10T00:00:00.000Z', earnedDiamonds: 100 });
  const elite = subscription('elite-1', 'elite', { activatedAt: '2026-11-10T00:00:00.000Z', expiresAt: '2026-12-10T00:00:00.000Z' });
  const result = calculateEntitlements([basic, elite], NOW, plans);
  assert.equal(result.dailyChatLimit, 300);
  assert.equal(result.eligibleDiamondsPerChat, 4);
  assert.equal(basic.earnedDiamonds, 100);
});

test('each cap is independent and a final partial contribution is allowed', () => {
  const subscriptions = [subscription('basic-1', 'basic', { earnedDiamonds: 899 }), subscription('elite-1', 'elite', { earnedDiamonds: 24_999 })];
  const result = allocateStackedReward({ chatRequestId: 'chat-final', plans, subscriptions, completedAt: NOW });
  assert.equal(result.totalDiamonds, 2);
  assert.deepEqual(result.contributions.map((item) => item.diamonds), [1, 1]);
  assert.deepEqual(result.subscriptions.map((item) => item.earnedDiamonds), [900, 25_000]);
});

test('the same chat and subscription contribution is idempotent', () => {
  const subscriptions = [subscription('basic-1', 'basic'), subscription('elite-1', 'elite')];
  const result = allocateStackedReward({ chatRequestId: 'chat-1', plans, subscriptions, completedAt: NOW, existingContributionKeys: new Set(['chat-1:basic-1', 'chat-1:elite-1']) });
  assert.equal(result.totalDiamonds, 0);
  assert.equal(result.contributions.length, 0);
});

test('duplicate tiers are rejected while all different active plans stack', () => {
  assert.throws(() => calculateEntitlements([subscription('b1', 'basic'), subscription('b2', 'basic')], NOW, plans), /Duplicate/);
  const allPaidPlans = calculateEntitlements([
    subscription('s', 'starter'), subscription('b', 'basic'), subscription('p', 'pro'),
    subscription('biz', 'business'), subscription('e', 'elite'),
  ], NOW, plans);
  assert.equal(allPaidPlans.activeSubscriptionCount, 5);
  assert.equal(allPaidPlans.dailyChatLimit, 590);
  assert.equal(allPaidPlans.eligibleDiamondsPerChat, 11);
});

test('no active paid plan uses the free fallback without reviving expired plans', () => {
  const result = calculateEntitlements([subscription('basic-1', 'basic', { expiresAt: '2026-11-10T00:00:00.000Z' })], NOW, plans);
  assert.equal(result.isFreeFallback, true);
  assert.equal(result.dailyChatLimit, 10);
  assert.equal(result.eligibleDiamondsPerChat, 1);
});

test('all six database-shaped plan rows display and enforce the same reward values', () => {
  const caps = { free: 100, starter: 450, basic: 900, pro: 3_000, business: 11_500, elite: 25_000 };
  assert.equal(plans.length, 6);
  for (const plan of plans) {
    assert.equal(plan.monthlyDiamondCap, caps[plan.id], `${plan.id} display cap`);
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
