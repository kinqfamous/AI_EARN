import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../supabase/migrations/202611010001_referral_reward_claims.sql', import.meta.url), 'utf8');
const restrictionMigration = await readFile(new URL('../supabase/migrations/202611010006_restrict_referral_claims.sql', import.meta.url), 'utf8');
const app = await readFile(new URL('../src/components/App.tsx', import.meta.url), 'utf8');
const claimRoute = await readFile(new URL('../src/app/api/referrals/claim/route.ts', import.meta.url), 'utf8');

test('historic directly paid referral ledger rows are already claimed', () => {
  assert.match(migration, /add column if not exists claimed_at timestamptz default now\(\)/i);
  assert.match(migration, /values \(v_referrer, v_id, v_whole, 'REFERRAL_COMMISSION', null\)/i);
});

test('claim RPC authorizes the signed-in verified user and locks only their eligible ledger rows', () => {
  assert.match(migration, /v_user uuid := auth\.uid\(\)/i);
  assert.match(migration, /v_email_confirmed is null then raise exception 'Verified account required/i);
  assert.match(migration, /referrer_user_id = v_user and event_type = 'REFERRAL_COMMISSION' and claimed_at is null[\s\S]*?for update/i);
  assert.match(migration, /grant execute on function public\.claim_referral_rewards\(\) to authenticated/i);
  assert.match(migration, /available_diamonds = public\.diamond_wallets\.available_diamonds \+ excluded\.available_diamonds/i);
});

test('claim endpoint uses authenticated requests and accepts no client supplied claim amount', () => {
  assert.match(claimRoute, /requireUser\(request\)/);
  assert.match(claimRoute, /rpc\/claim_referral_rewards/);
  assert.doesNotMatch(claimRoute, /request\.json|amount|diamonds:/i);
});

test('claim restrictions are enforced in the client-callable RPC and API', () => {
  assert.match(restrictionMigration, /public\.admin_user_is_restricted\(v_user\).*raise exception 'Account activity is restricted'/is);
  assert.match(restrictionMigration, /admin_platform_settings.*setting_key='maintenance'/is);
  assert.match(restrictionMigration, /grant execute on function public\.claim_referral_rewards\(\) to authenticated/i);
  assert.match(claimRoute, /getFinancialOperationBlockResponse\(userId\)/);
});

test('referral UI separates pending, claimable, and previously claimed rewards', () => {
  for (const label of ['Pending · not yet settled', 'Available to claim', 'Previously claimed', 'Claim Referral Rewards']) {
    assert.ok(app.includes(label), `missing UI label: ${label}`);
  }
  assert.match(app, /!data\.claimEligible/);
  assert.match(app, /claiming \|\|/);
});

test('subscription plan UI omits gross and maximum diamond projections', () => {
  const membership = app.slice(app.indexOf('function MembershipPage'), app.indexOf('\nfunction Deposit'));
  assert.doesNotMatch(membership, /gross reward|gross ROI|30-day rewards|Maximum diamonds|monthlyDiamondCap|diamondsPerUsdc|remainingDiamondCapacity/i);
  assert.match(membership, /Paid chats \/ day/);
  assert.match(membership, /Total chats \/ day \(Free included once\)/);
  assert.match(membership, /Diamonds contributed \/ day/);
  assert.match(membership, /Total diamonds \/ day with Free/);
});

test('admin header offers a user dashboard link while admin navigation remains available', () => {
  assert.match(app, /admin-user-home[^>]*href="\/dashboard"|className="admin-user-home" href="\/dashboard"/);
  assert.match(app, /href="\/admin"[^>]*><ShieldCheck\/>Admin Panel/);
});
