import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { getFreeChatUpgrade, entitlementValidUntil, entitlementSnapshotCurrent, readChatAllowance } from '../src/lib/subscriptions/free-chat-upgrade.ts';

const now = Date.parse('2026-11-11T12:00:00Z');
const userId = 'isolated-user';
const ready = { userId, status: 'ready', validUntil: now + 60_000 };
const free = (changes = {}) => ({
  activeSubscriptions: [], activeSubscriptionCount: 0, isFreeFallback: true,
  dailyChatLimit: 7, freeDailyChatLimit: 7, dailyChats: 7, remainingRewardSlots: 0,
  dailyDiamondPotential: 0, eligibleDiamondsPerChat: 0, freeRollingCapReached: false,
  policyActive: true, serverTime: new Date(now).toISOString(), ...changes,
});
const show = (value, state = ready, user = userId) => getFreeChatUpgrade(value, state, user, now);

test('active policy reads the paid-plan RPC shape and keeps the authoritative Free plus paid totals', () => {
  const starter = { planId: 'starter', dailyChatLimit: 9, dailyDiamondBudget: 19, remainingDiamondCapacity: 38,
    expiresAt: '2026-11-12T00:00:00Z' };
  const basic = { ...starter, planId: 'basic', dailyChatLimit: 16, dailyDiamondBudget: 37 };
  for (const activeSubscriptions of [[starter], [starter, basic]]) {
    const dailyChatLimit = 7 + activeSubscriptions.reduce((total, plan) => total + plan.dailyChatLimit, 0);
    const allowance = free({ activeSubscriptions, activeSubscriptionCount: activeSubscriptions.length, isFreeFallback: false,
      dailyChatLimit, dailyChats: 4, remainingRewardSlots: 6, dailyDiamondPotential: 12 });
    const { daily } = readChatAllowance(allowance, now, now);
    assert.equal(daily.limit, dailyChatLimit);
    assert.equal(daily.remaining, 6, 'remaining eligible slots can differ from the nominal limit minus usage');
    assert.equal(daily.budget, 12);
    assert.throws(() => readChatAllowance({ ...allowance, remainingRewardSlots: undefined }, now, now), /INVALID_POLICY_ALLOWANCE/);
    assert.throws(() => readChatAllowance(allowance, now, Date.parse('2026-11-12T00:00:00Z')), /INVALID_CHAT_ALLOWANCE/);
  }
});

test('legacy paid snapshots still require and use their reported rate', () => {
  const plan = { dailyChatLimit: 9, remainingDiamondCapacity: 11, expiresAt: '2026-11-11T13:00:00Z' };
  const legacy = free({ policyActive: false, activeSubscriptions: [plan], activeSubscriptionCount: 1,
    isFreeFallback: false, dailyChatLimit: 9, dailyDiamondPotential: undefined, remainingRewardSlots: undefined });
  assert.throws(() => readChatAllowance(legacy, now, now), /INVALID_CHAT_ALLOWANCE/);
  const { daily } = readChatAllowance({ ...legacy, activeSubscriptions: [{ ...plan, eligibleDiamondRate: 2 }] }, now, now);
  assert.equal(daily.budget, 11);
  assert.equal(daily.validUntil, Date.parse(plan.expiresAt));
});

test('available Free reward slots never promote an exhausted allowance', () => {
  assert.equal(show(free({ dailyChats: 6, remainingRewardSlots: 1 })), null);
});
test('daily exhaustion uses the authoritative active limit and usage', () => {
  assert.deepEqual(show(free()), { reason: 'daily', used: 7, limit: 7 });
  assert.deepEqual(show(free({ freeDailyChatLimit: 10, dailyChatLimit: 10, dailyChats: 10 })), { reason: 'daily', used: 10, limit: 10 });
});
test('rolling cap takes precedence over daily exhaustion and does not invent a reset', () => {
  assert.deepEqual(show(free({ freeRollingCapReached: true, dailyChats: 3 })), { reason: 'rolling', used: 3, limit: 7 });
  assert.equal(show(free({ freeRollingCapReached: true })).reason, 'rolling');
});
for (const planId of ['starter', 'basic', 'pro', 'business', 'elite']) {
  test(`${planId} subscriber is excluded even with an exhausted inherited Free bucket`, () => {
    const paid = { id: planId, planId, expiresAt: '2026-11-12T00:00:00Z' };
    for (const freeRollingCapReached of [true, false]) assert.equal(show(free({ activeSubscriptions: [paid], activeSubscriptionCount: 1, isFreeFallback: false, freeRollingCapReached })), null);
  });
}
test('three active paid subscriptions never see the Free-only promotion', () => {
  assert.equal(show(free({ activeSubscriptionCount: 3, activeSubscriptions: ['starter','basic','pro'].map(planId => ({ planId })), isFreeFallback: false })), null);
});
test('logged out, loading, failed and missing entitlement snapshots remain hidden', () => {
  assert.equal(show(free(), ready, null), null);
  assert.equal(show(free(), null), null);
  for (const status of ['loading', 'error']) assert.equal(show(free(), { ...ready, status }), null);
});
test('evidence belongs to the signed-in account and expires at its deadline', () => {
  assert.equal(show(free(), { ...ready, userId: 'previous-account' }), null);
  for (const validUntil of [now, now - 1, NaN, Infinity]) assert.equal(show(free(), { ...ready, validUntil }), null);
});
test('dashboard snapshot readiness is scoped to account, server UTC day and freshness', () => {
  const snapshot = free();
  assert.equal(entitlementSnapshotCurrent(ready, snapshot, userId, '2026-11-11', now), true);
  assert.equal(entitlementSnapshotCurrent(ready, snapshot, 'another-account', '2026-11-11', now), false);
  assert.equal(entitlementSnapshotCurrent(ready, snapshot, userId, '2026-11-12', now), false);
  assert.equal(entitlementSnapshotCurrent({ ...ready, validUntil: now }, snapshot, userId, '2026-11-11', now), false);
  assert.equal(entitlementSnapshotCurrent({ ...ready, status: 'loading' }, snapshot, userId, '2026-11-11', now), false);
});
test('malformed or incomplete authoritative eligibility cannot trigger the promotion', () => {
  for (const changes of [
    { activeSubscriptions: undefined }, { activeSubscriptionCount: undefined },
    { activeSubscriptionCount: 0, activeSubscriptions: [{ planId: 'starter' }] },
    { activeSubscriptionCount: 1 }, { isFreeFallback: false }, { dailyChats: undefined },
    { dailyChats: -1 }, { dailyChats: 7.5 }, { freeDailyChatLimit: 0 },
    { freeDailyChatLimit: undefined }, { remainingRewardSlots: undefined },
    { freeRollingCapReached: undefined }, { dailyChats: 6 }, { policyActive: undefined },
  ]) assert.equal(show(free(changes)), null, JSON.stringify(changes));
});
test('last chat, authoritative reset, upgrade, subscription expiry and halving transition', () => {
  assert.equal(show(free({ dailyChats: 6, remainingRewardSlots: 1 })), null);
  assert.equal(show(free()).reason, 'daily');
  assert.equal(show(free({ dailyChats: 0, remainingRewardSlots: 7 })), null);
  assert.equal(show(free({ activeSubscriptionCount: 1, activeSubscriptions: [{ planId: 'starter' }], isFreeFallback: false })), null);
  assert.equal(show(free()).reason, 'daily', 'only the backend may declare the subscription no longer active');
  assert.equal(show(free({ freeDailyChatLimit: 10, dailyChatLimit: 10, dailyChats: 10 })).limit, 10);
  assert.equal(show(free({ dailyChats: 10 })).limit, 7, 'usage can exceed a newly active limit; never clamp the actual usage');
});
test('pre-activation legacy RPC distinguishes the rolling cap through its authoritative Free rate', () => {
  assert.equal(show(free({ policyActive: false, remainingRewardSlots: undefined, eligibleDiamondsPerChat: 1 })).reason, 'daily');
  assert.equal(show(free({ policyActive: false, eligibleDiamondsPerChat: 0, dailyChats: 2 })).reason, 'rolling');
  assert.equal(show(free({ policyActive: false, eligibleDiamondsPerChat: 1, dailyChats: 2 })), null);
});
test('freshness deadlines use server time and existing reset, policy, reservation and subscription timestamps', () => {
  const receivedAt = now + 5000;
  assert.equal(entitlementValidUntil(free(), receivedAt), receivedAt + 12 * 3600_000);
  for (const key of ['rewardPolicyNextAt', 'freeNextEligibleAt', 'rewardReservationExpiresAt']) {
    assert.equal(entitlementValidUntil(free({ [key]: new Date(now + 60_000).toISOString() }), receivedAt), receivedAt + 60_000);
  }
  assert.equal(entitlementValidUntil(free({ activeSubscriptions: [{ expiresAt: new Date(now + 30_000).toISOString() }] }), receivedAt), receivedAt + 30_000);
  assert.equal(entitlementValidUntil(free({ serverTime: undefined }), receivedAt), 0);
});

const require = createRequire(import.meta.url);
const original = require.extensions['.tsx'];
require.extensions['.tsx'] = (module, filename) => module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText, filename);
const { FreeChatUpgradePrompt } = require('../src/components/FreeChatUpgradePrompt.tsx');
if (original) require.extensions['.tsx'] = original; else delete require.extensions['.tsx'];
const { renderToStaticMarkup } = require('react-dom/server');
const React = require('react');
const render = (prompt, variant) => renderToStaticMarkup(React.createElement(FreeChatUpgradePrompt, { prompt, variant, goto() {} }));

test('both component variants render one transient card, exact usage, existing button styles and distinct labels', () => {
  for (const [variant, title, action] of [
    ['home', 'Daily Free Limit Reached', 'View Subscription Plans'],
    ['full', 'You&#x27;ve Reached Your Free Chat Limit', 'Explore Paid Plans'],
  ]) {
    const markup = render(show(free()), variant);
    assert.ok(markup.includes(title)); assert.ok(markup.includes(action));
    assert.ok(markup.includes('7 / 7')); assert.ok(markup.includes('btn btn-primary'));
    assert.equal((markup.match(/data-testid="free-chat-upgrade"/g) || []).length, 1);
    assert.ok(markup.includes('Or wait until your Free reward chats reset.'));
    assert.equal(render(null, variant), '');
  }
});
test('rolling cards never promise daily or midnight reset, and do not fabricate eligibility dates', () => {
  for (const variant of ['home', 'full']) {
    const markup = render(show(free({ freeRollingCapReached: true, dailyChats: 2 })), variant);
    assert.ok(markup.includes('rolling 30-day period')); assert.ok(markup.includes('2 / 7'));
    assert.doesNotMatch(markup, /wait until|midnight|00:00|tomorrow|Next.*eligib/i);
  }
});
