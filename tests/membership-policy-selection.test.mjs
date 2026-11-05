import test from 'node:test';
import assert from 'node:assert/strict';
import { selectRewardPolicies } from '../src/lib/plans/reward-policy.ts';
import { mapMembershipPlanRows } from '../src/lib/plans/catalog.ts';
import { planRows } from './helpers/plan-catalog.mjs';

const sentinel = '9999-12-31T00:00:00+00:00';
const currentAt = '2026-11-04T00:00:00+00:00';
const laterAt = '2026-12-01T00:00:00+00:00';
const planIds = ['free', 'starter', 'basic', 'pro', 'business', 'elite'];
const chats = [10, 9, 11, 29, 78, 132];
const diamonds = [10, 9, 22, 86, 310, 660];
const versions = planIds.flatMap((plan_id, index) => [
  { id: index + 1, plan_id, daily_chat_slots: chats[index], daily_diamond_budget: diamonds[index], thirty_day_diamond_cap: diamonds[index] * 30, effective_at: currentAt },
  { id: index + 7, plan_id, daily_chat_slots: chats[index], daily_diamond_budget: diamonds[index], thirty_day_diamond_cap: diamonds[index] * 30, effective_at: sentinel },
]);

test('all six effective policies win over the activation sentinel', () => {
  const result = selectRewardPolicies(versions, Date.parse('2026-11-05T00:00:00Z'), '9999-12-31T00:00:00Z');
  assert.equal(result.current.size, 6);
  assert.equal(result.upcomingAt, null);
  for (const planId of planIds) assert.equal(result.current.get(planId)?.effective_at, currentAt);
});

test('genuine future policies are scheduled while current card values remain active', () => {
  const future = planIds.map((plan_id, index) => ({ ...versions[index * 2], id: index + 13, effective_at: laterAt, daily_chat_slots: chats[index] + 1 }));
  const result = selectRewardPolicies([...versions, ...future], Date.parse('2026-11-05T00:00:00Z'), sentinel);
  assert.equal(result.upcomingAt, laterAt);
  assert.equal(result.current.get('starter')?.daily_chat_slots, 9);
  assert.equal(result.scheduled.get('starter')?.daily_chat_slots, 10);
});

test('Free is added once to each paid plan and referral limits come from catalog rows', () => {
  const result = selectRewardPolicies(versions, Date.parse('2026-11-05T00:00:00Z'), sentinel);
  const free = result.current.get('free');
  const plans = mapMembershipPlanRows(planRows);
  assert.equal(free.daily_chat_slots, 10);
  assert.equal(free.daily_diamond_budget, 10);
  for (const plan of plans) {
    const policy = result.current.get(plan.id);
    assert.equal(policy.daily_chat_slots + (plan.id === 'free' ? 0 : free.daily_chat_slots), chats[planIds.indexOf(plan.id)] + (plan.id === 'free' ? 0 : 10));
    assert.equal(policy.daily_diamond_budget + (plan.id === 'free' ? 0 : free.daily_diamond_budget), diamonds[planIds.indexOf(plan.id)] + (plan.id === 'free' ? 0 : 10));
  }
  assert.deepEqual(plans.map((plan) => plan.referralLimit), [5, 20, 50, null, null, null]);
});
