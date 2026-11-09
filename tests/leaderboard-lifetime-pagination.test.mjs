import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../supabase/migrations/202611050002_lifetime_leaderboard_pagination.sql', import.meta.url), 'utf8');
const leaderboardSql = migration.slice(0, migration.indexOf('-- Keep global gross minted totals'));
const api = await readFile(new URL('../src/app/api/leaderboard/route.ts', import.meta.url), 'utf8');
const page = await readFile(new URL('../src/components/LeaderboardPage.tsx', import.meta.url), 'utf8');

test('lifetime leaderboard uses canonical earning events and excludes wallet balances and withdrawal burns', () => {
  assert.match(migration, /from public\.eligible_chat_earning_events/);
  assert.match(migration, /event_type in \('REFERRAL_COMMISSION', 'FRAUD_REVERSAL'\)/);
  assert.match(migration, /adjustment_type = 'support_compensation' and diamond_delta > 0/);
  assert.doesNotMatch(leaderboardSql, /diamond_wallets|withdrawal_wallet_ledger|withdrawal_burn/);
  assert.match(leaderboardSql, /row_number\(\) over\(order by total desc, user_id asc\)/);
});

test('API fetches one extra row to determine whether a page has a successor', () => {
  assert.match(api, /p_limit: limit \+ 1/);
  assert.match(api, /hasMore: rows\.length > limit/);
  assert.match(api, /rows\.slice\(0, limit\)/);
});

test('leaderboard uses server hasMore and retains a continuous server rank across pages', () => {
  assert.match(page, /const LEADERBOARD_PAGE_SIZE = 20/);
  assert.match(page, /setHasNextPage\(data\.hasMore === true\)/);
  assert.match(page, /disabled=\{loading \|\| !hasNextPage\}/);
  assert.match(page, /setOffset\(current => Math\.max\(0, current - LEADERBOARD_PAGE_SIZE\)\)/);
  assert.match(leaderboardSql, /'rank', rank/);
});
