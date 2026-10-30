import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = (name) => readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');

test('signup cleanup keeps one profile writer and preserves unrelated auth.users triggers', () => {
  const legacyShapeFix = migration('202610300006_profile_trigger_legacy_id.sql');
  const cleanup = migration('202610300021_canonical_profile_signup_trigger.sql');
  assert.match(legacyShapeFix, /insert into public\.profiles\(id,user_id,username\) values \(\$1,\$1,\$2\)/i);
  assert.match(cleanup, /where trigger_row\.tgrelid = 'auth\.users'::regclass and not trigger_row\.tgisinternal/i);
  assert.match(cleanup, /pg_get_functiondef\(candidate\.function_oid\)/i);
  assert.match(cleanup, /drop trigger %I on auth\.users/i);
  assert.match(cleanup, /create trigger on_auth_user_created_profile\s+after insert on auth\.users/i);
  assert.match(cleanup, /execute function public\.create_profile_for_auth_user\(\)/i);
  assert.doesNotMatch(cleanup, /drop trigger if exists create_referral_profile_after_signup/i);
  assert.doesNotMatch(cleanup, /drop trigger if exists require_terms_acceptance_for_new_user/i);
});

test('chat reward wallet creation is keyed to the authenticated account id', () => {
  const rewards = migration('202610300001_stack_subscription_rewards.sql');
  assert.match(rewards, /insert into public\.diamond_wallets\s*\(user_id, available_diamonds\)\s*values\s*\(p_user_id, total_credit\)/i);
  assert.match(rewards, /on conflict \(user_id\) do update/i);
});
