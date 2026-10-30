import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateStackedReward, calculateEntitlements } from '../src/lib/subscriptions/entitlements.ts';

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
  const result = calculateEntitlements([subscription('basic-1', 'basic'), subscription('elite-1', 'elite')], NOW);
  assert.equal(result.dailyChatLimit, 340);
  assert.equal(result.eligibleDiamondsPerChat, 5);
});

test('Starter plus Basic plus Elite stacks to 365 chats and 6 diamonds', () => {
  const result = calculateEntitlements([subscription('starter-1', 'starter'), subscription('basic-1', 'basic'), subscription('elite-1', 'elite')], NOW);
  assert.equal(result.dailyChatLimit, 365);
  assert.equal(result.eligibleDiamondsPerChat, 6);
});

test('Pro plus Business plus Elite stacks to 525 chats and 9 diamonds', () => {
  const result = calculateEntitlements([subscription('pro-1', 'pro'), subscription('business-1', 'business'), subscription('elite-1', 'elite')], NOW);
  assert.equal(result.dailyChatLimit, 525);
  assert.equal(result.eligibleDiamondsPerChat, 9);
});

test('one chat creates one contribution per eligible subscription and one total', () => {
  const result = allocateStackedReward({ chatRequestId: 'chat-1', subscriptions: [subscription('basic-1', 'basic'), subscription('elite-1', 'elite')], completedAt: NOW });
  assert.deepEqual(result.contributions.map((item) => item.diamonds), [1, 4]);
  assert.equal(result.totalDiamonds, 5);
});

test('exhausted Basic stops contributing while Elite continues', () => {
  const subscriptions = [subscription('basic-1', 'basic', { earnedDiamonds: 1_200 }), subscription('elite-1', 'elite')];
  assert.equal(calculateEntitlements(subscriptions, NOW).eligibleDiamondsPerChat, 4);
});

test('expiration removes only the expired subscription allowance and rate', () => {
  const basic = subscription('basic-1', 'basic', { expiresAt: '2026-11-10T00:00:00.000Z', earnedDiamonds: 100 });
  const elite = subscription('elite-1', 'elite', { activatedAt: '2026-11-10T00:00:00.000Z', expiresAt: '2026-12-10T00:00:00.000Z' });
  const result = calculateEntitlements([basic, elite], NOW);
  assert.equal(result.dailyChatLimit, 300);
  assert.equal(result.eligibleDiamondsPerChat, 4);
  assert.equal(basic.earnedDiamonds, 100);
});

test('each cap is independent and a final partial contribution is allowed', () => {
  const subscriptions = [subscription('basic-1', 'basic', { earnedDiamonds: 1_199 }), subscription('elite-1', 'elite', { earnedDiamonds: 35_999 })];
  const result = allocateStackedReward({ chatRequestId: 'chat-final', subscriptions, completedAt: NOW });
  assert.equal(result.totalDiamonds, 2);
  assert.deepEqual(result.contributions.map((item) => item.diamonds), [1, 1]);
  assert.deepEqual(result.subscriptions.map((item) => item.earnedDiamonds), [1_200, 36_000]);
});

test('the same chat and subscription contribution is idempotent', () => {
  const subscriptions = [subscription('basic-1', 'basic'), subscription('elite-1', 'elite')];
  const result = allocateStackedReward({ chatRequestId: 'chat-1', subscriptions, completedAt: NOW, existingContributionKeys: new Set(['chat-1:basic-1', 'chat-1:elite-1']) });
  assert.equal(result.totalDiamonds, 0);
  assert.equal(result.contributions.length, 0);
});

test('duplicate tiers are rejected while all different active plans stack', () => {
  assert.throws(() => calculateEntitlements([subscription('b1', 'basic'), subscription('b2', 'basic')], NOW), /Duplicate/);
  const allPaidPlans = calculateEntitlements([
    subscription('s', 'starter'), subscription('b', 'basic'), subscription('p', 'pro'),
    subscription('biz', 'business'), subscription('e', 'elite'),
  ], NOW);
  assert.equal(allPaidPlans.activeSubscriptionCount, 5);
  assert.equal(allPaidPlans.dailyChatLimit, 590);
  assert.equal(allPaidPlans.eligibleDiamondsPerChat, 11);
});

test('no active paid plan uses the free fallback without reviving expired plans', () => {
  const result = calculateEntitlements([subscription('basic-1', 'basic', { expiresAt: '2026-11-10T00:00:00.000Z' })], NOW);
  assert.equal(result.isFreeFallback, true);
  assert.equal(result.dailyChatLimit, 10);
  assert.equal(result.eligibleDiamondsPerChat, 1);
});
