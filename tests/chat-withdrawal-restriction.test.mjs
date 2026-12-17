import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getFreeChatUpgrade, readChatAllowance } from '../src/lib/subscriptions/free-chat-upgrade.ts';

const migration = readFileSync(new URL('../supabase/migrations/202612160001_free_chat_withdrawal_restriction.sql', import.meta.url), 'utf8');
const adminControlMigration = readFileSync(new URL('../supabase/migrations/202612160002_free_chat_reward_policy_admin_control.sql', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/components/App.tsx', import.meta.url), 'utf8');

test('restricted free users keep their daily chat slots while reward slots stay at zero', () => {
  const now = Date.now();
  const serverTime = new Date(now).toISOString();
  const { entitlements, daily } = readChatAllowance({
    activeSubscriptions: [], activeSubscriptionCount: 0,
    dailyChatLimit: 10, dailyChats: 2, eligibleDiamondsPerChat: 0,
    dailyDiamondPotential: 0, isFreeFallback: true, policyActive: true,
    remainingRewardSlots: 0, combinedChatRemaining: 8, combinedChatLimit: 10,
    chatRewardRestricted: true, serverTime,
  }, now, now);
  assert.equal(daily.remaining, 8);
  assert.equal(daily.limit, 10);
  assert.equal(entitlements.remainingRewardSlots, 0);
  assert.equal(entitlements.chatRewardRestricted, true);
});

test('the restriction does not change the existing upgrade-prompt visibility behavior', () => {
  const entitlements = {
    activeSubscriptions: [], activeSubscriptionCount: 0, dailyChatLimit: 10,
    eligibleDiamondsPerChat: 0, dailyDiamondPotential: 0, isFreeFallback: true,
    policyActive: false, dailyChats: 10, combinedChatLimit: 10, combinedChatRemaining: 0,
    remainingRewardSlots: 0, serverTime: new Date().toISOString(),
  };
  const snapshot = { userId: 'user-1', status: 'ready', validUntil: Date.now() + 30_000 };
  const ordinary = getFreeChatUpgrade(entitlements, snapshot, 'user-1');
  const restricted = getFreeChatUpgrade({ ...entitlements, chatRewardRestricted: true }, snapshot, 'user-1');
  assert.deepEqual(ordinary, { reason: 'daily', used: 10, limit: 10 });
  assert.deepEqual(restricted, ordinary);
});

test('policy migration snapshots Free status and both policy timestamps at trusted database boundaries', () => {
  assert.match(migration, /chat_reward_membership_snapshot\s+jsonb/);
  assert.match(migration, /chat_reward_policy_version_snapshot\s+integer/);
  assert.match(migration, /new\.submitted_at\s*>=\s*v_control\.effective_at/);
  assert.match(migration, /new\.completed_at\s*>=\s*v_control\.effective_at/);
  assert.match(migration, /membership_snapshot->>'freeTier'/);
  assert.match(migration, /unique \(withdrawal_id,event_type\)/);
  assert.doesNotMatch(migration, /withdrawal_reversed/);
  assert.doesNotMatch(migration, /insert into public\.free_chat_reward_withdrawal_events\s*\([^)]*\)[\s\S]{0,180}select[\s\S]{0,100}from public\.withdrawals/i,
    'the migration must not backfill restrictions from historical withdrawals');
});

test('only the dashboard receives the approved one-line notification', () => {
  const text = 'Subscribe to a membership to continue earning Diamonds from AI chats.';
  assert.equal(app.split(text).length - 1, 1);
  assert.match(app, /entitlements\.chatRewardRestricted === true/);
  assert.match(app, /entitlementVerified && entitlements\.chatRewardRestricted === true/);
  assert.doesNotMatch(app, /chatRewardRestricted[\s\S]{0,100}localStorage/);
});

test('the migration does not alter non-chat reward-source ledgers or APIs', () => {
  for (const unrelated of ['referral_reward_ledger', 'social_task', 'quest_reward', 'diamond_flip_ledger', 'diamond_spin_ledger']) {
    assert.doesNotMatch(migration, new RegExp(unrelated, 'i'));
  }
});

test('deactivation stops new qualification and does not erase an already triggered restriction', () => {
  assert.match(adminControlMigration, /if v_control\.effective_at is null or p_at<v_control\.effective_at then return false/);
  assert.match(adminControlMigration, /return exists\([\s\S]*free_chat_reward_withdrawal_events/);
  assert.doesNotMatch(adminControlMigration, /if not v_control\.enabled or v_control\.effective_at/);
  assert.match(migration, /if v_control\.enabled[\s\S]*new\.chat_reward_policy_version_snapshot/);
  assert.match(adminControlMigration, /create trigger free_chat_reward_policy_audit_immutable/);
  assert.match(adminControlMigration, /operation_id uuid/);
});
