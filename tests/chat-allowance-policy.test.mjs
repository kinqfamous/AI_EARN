import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/migrations/202612030001_combined_chat_reward_entitlement.sql', import.meta.url), 'utf8');
const fullRewardMigration = readFileSync(new URL('../supabase/migrations/202612030002_full_reward_combined_chat_entitlement.sql', import.meta.url), 'utf8');

test('combined entitlement wraps the existing reservation logic and requires a positive reserved allocation', () => {
  assert.match(migration, /rename to reserve_eligible_chat_request_before_combined_entitlement/);
  assert.match(migration, /reserve_eligible_chat_request_before_combined_entitlement\(p_user_id,p_chat_request_id,p_utc_date\)/);
  assert.match(migration, /status='reserved' and diamonds>0/);
  assert.match(migration, /release_eligible_chat_request\(p_user_id,p_chat_request_id\)/);
  assert.match(migration, /'state','combined_limit_reached'/);
  assert.match(migration, /combinedChatRemaining/);
  assert.match(migration, /rollingDiamondCapacityRemaining/);
  assert.match(migration, /subscription_reward_buckets\(p_user_id/);
  assert.match(migration, /least\(greatest\(0,v_limit-v_used\),v_reward_slots\)/);
});

test('zero-reward settlement rolls back and cannot complete a chat', () => {
  assert.match(migration, /rename to complete_eligible_chat_reward_before_combined_entitlement/);
  assert.match(migration, /v_diamonds:=public\.complete_eligible_chat_reward_before_combined_entitlement/);
  assert.match(migration, /if coalesce\(v_diamonds,0\)<=0 then raise exception/);
  assert.match(migration, /from public,anon,authenticated,service_role/);
});

test('combined calculation and reservation reuse existing configured and rolling policy sources', () => {
  const history = readFileSync(new URL('../supabase/migrations/202612020001_chat_reliability_monitoring.sql', import.meta.url), 'utf8');
  const policy = readFileSync(new URL('../supabase/migrations/202611110002_configurable_free_reward_policy.sql', import.meta.url), 'utf8');
  assert.match(history, /membership_reward_policy_eligible_versions/);
  assert.match(history, /subscription_reward_buckets/);
  assert.match(history, /update public\.chat_reward_requests set status='released'/);
  assert.match(policy, /completed_at>p_at-interval '30 days'/);
  assert.match(policy, /reward_slots_remaining\(b\.slots,b\.budget,b\.used,v_remaining\)/);
  assert.doesNotMatch(migration, /(?:210|270|660|2580|9300|19800)/);
});

test('monitoring accepts an explicit combined rejection outcome', () => {
  assert.match(migration, /'limit_reached','combined_limit_reached','failed'/);
});

test('combined reservations require an exact full allocation and release rejected capacity', () => {
  assert.match(fullRewardMigration, /combined_reward_allocation_is_full/);
  assert.match(fullRewardMigration, /v_expected>0 and a\.diamonds=v_expected/);
  assert.match(fullRewardMigration, /if v_has_allocation and not public\.combined_reward_allocation_is_full/);
  assert.match(fullRewardMigration, /perform public\.release_eligible_chat_request\(p_user_id,p_chat_request_id\)/);
  assert.match(fullRewardMigration, /status='released'/);
  assert.doesNotMatch(fullRewardMigration, /diamonds\s*>=\s*0/);
});

test('pre-cutover entitlement and reservation share the singleton activation boundary', () => {
  assert.match(fullRewardMigration, /select effective_at into strict v_cutover from public\.subscription_reward_policy_activation where singleton/);
  assert.match(fullRewardMigration, /v_created_at<v_cutover/);
  assert.match(fullRewardMigration, /legacy_full_chat_reward_slots\(p_user_id,v_now,null\)/);
  assert.match(fullRewardMigration, /if v_created_at<v_cutover then/);
  assert.match(fullRewardMigration, /Close the narrow midnight cutover race/);
  assert.match(fullRewardMigration, /date_trunc\('day',p_at at time zone 'UTC'\)/);
});

test('combined entitlement counts only fully fundable reward slots within daily chats', () => {
  assert.match(fullRewardMigration, /full_reward_slots_remaining/);
  assert.match(fullRewardMigration, /full_reward_diamond_potential/);
  assert.match(fullRewardMigration, /least\(greatest\(0,v_limit-v_used\),v_slots\)/);
  assert.match(fullRewardMigration, /least\(greatest\(0,b\.budget-b\.day_earned\),greatest\(0,b\.cap-b\.historical_earned-b\.reserved_earned\)\)/);
});
