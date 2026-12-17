import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panel = readFileSync(new URL('../src/components/admin/FreeChatRewardPolicyPanel.tsx', import.meta.url), 'utf8');
const management = readFileSync(new URL('../src/components/admin/ManagementPage.tsx', import.meta.url), 'utf8');
const publicPolicy = readFileSync(new URL('../src/app/reward-policy/page.tsx', import.meta.url), 'utf8');
const activationMigration = readFileSync(new URL('../supabase/migrations/202612160002_free_chat_reward_policy_admin_control.sql', import.meta.url), 'utf8');

test('the subscriptions page has a separate Super Admin policy control beside plan economics', () => {
  assert.match(management, /FreeChatRewardPolicyPanel/);
  assert.match(management, /<h3 className="section-title">Free AI Chat Reward Restriction<\/h3><FreeChatRewardPolicyPanel\/>/);
  assert.match(management, /path === '\/admin\/subscriptions' && role === 'super_admin'/);
  assert.match(panel, /This switch is separate from Versioned Plan Economics/);
});

test('the panel uses authoritative protected reads, fails closed, and requires explicit reasoned confirmation', () => {
  assert.match(panel, /api\/admin\/subscriptions\/free-chat-reward-policy/);
  assert.match(panel, /cache: 'no-store'/);
  assert.match(panel, /Policy status is unavailable\. No active or inactive state is being assumed\./);
  assert.match(panel, /state\.enabled \? 'Active' : 'Inactive'/);
  assert.match(panel, /Activate Policy/);
  assert.match(panel, /Deactivate Policy/);
  assert.match(panel, /crypto\.randomUUID\(\)/);
  assert.match(panel, /minLength=\{8\} maxLength=\{1000\}/);
  assert.match(panel, /I reviewed the effect of this policy change/);
  assert.match(panel, /operation\.current = pending/);
  assert.match(activationMigration, /clock_timestamp\(\)/);
  assert.match(activationMigration, /pg_advisory_xact_lock/);
  assert.match(activationMigration, /operation_id uuid/);
  assert.match(activationMigration, /free_chat_reward_policy_audit_immutable/);
  assert.match(activationMigration, /insert into public\.free_chat_reward_policy_audit/);
});

test('public copy states the rule conditionally and preserves triggered restrictions through deactivation', () => {
  assert.match(publicPolicy, /While this policy is active/);
  assert.match(publicPolicy, /Deactivating the policy stops pending and future withdrawals from qualifying but does not erase a restriction already triggered/);
  assert.doesNotMatch(publicPolicy, /the policy is currently active/i);
  assert.doesNotMatch(publicPolicy, /lastActivation|lastDeactivation|actorUserId|admin_get_free_chat_reward_policy/);
});
