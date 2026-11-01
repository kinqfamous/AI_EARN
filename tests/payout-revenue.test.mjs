import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../supabase/migrations/202611010002_payout_totals_and_admin_revenue.sql', import.meta.url), 'utf8');
const publicRoute = await readFile(new URL('../src/app/api/leaderboard/payouts/route.ts', import.meta.url), 'utf8');
const adminRoute = await readFile(new URL('../src/app/api/admin/overview/route.ts', import.meta.url), 'utf8');
const leaderboard = await readFile(new URL('../src/components/LeaderboardPage.tsx', import.meta.url), 'utf8');
const adminPage = await readFile(new URL('../src/components/admin/ManagementPage.tsx', import.meta.url), 'utf8');

test('completed verified withdrawals are backfilled idempotently for every account', () => {
  assert.match(migration, /from public\.withdrawals w[\s\S]*where w\.status = 'completed'[\s\S]*verified_payout_signature is not null[\s\S]*on conflict \(withdrawal_id\) do nothing/i);
});

test('public totals aggregate every verified payout event independently of name visibility', () => {
  const totalsFunction = migration.slice(migration.indexOf('function public.get_public_payout_totals'), migration.indexOf('-- Revenue means'));
  assert.match(totalsFunction, /sum\(net_usdc_base_units\)/i);
  assert.match(totalsFunction, /count\(\*\)/i);
  assert.doesNotMatch(totalsFunction, /public_payout_visibility/i);
  assert.match(publicRoute, /get_public_payout_totals/);
  assert.match(leaderboard, /Total verified USDC paid out/);
});

test('subscription revenue counts only approved payments and is returned only for Super Admin', () => {
  assert.match(migration, /from public\.payment_intents\s+where status = 'approved'/i);
  assert.match(migration, /amount_usdc_base_units/);
  assert.match(adminRoute, /context\.role === 'super_admin'[\s\S]*admin_subscription_revenue/);
  assert.match(adminPage, /All-time subscription revenue/);
  assert.match(adminPage, /Subscription revenue · last/);
});
