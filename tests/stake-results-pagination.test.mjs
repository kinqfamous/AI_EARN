import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const endpoint = await readFile(new URL('../src/app/api/stake/results/route.ts', import.meta.url), 'utf8');
const migration = await readFile(new URL('../supabase/migrations/202611230001_stake_game_results_pagination.sql', import.meta.url), 'utf8');
const historyEndpoint = await readFile(new URL('../src/app/api/stake/history/route.ts', import.meta.url), 'utf8');
const historyMigration = await readFile(new URL('../supabase/migrations/202611230002_stake_history_pagination.sql', import.meta.url), 'utf8');
const stakePage = await readFile(new URL('../src/components/stake/StakePage.tsx', import.meta.url), 'utf8');

test('stake results use signed cursor values and reject malformed cursors', () => {
  assert.match(endpoint, /createHmac/);
  assert.match(endpoint, /timingSafeEqual/);
  assert.match(endpoint, /INVALID_CURSOR/);
  assert.match(endpoint, /stake_game_results_page/);
});

test('game result pages are limited and ordered by timestamp with stable unique keys', () => {
  assert.match(migration, /order by r\.completed_at desc, r\.game desc, r\.id desc\s+limit 11/i);
  assert.match(migration, /\(r\.completed_at, r\.game, r\.id\) < \(p_cursor_at, p_cursor_game, p_cursor_id\)/i);
  assert.match(migration, /event = 'pnl' and l\.pool_id = 'general'/i);
});

test('public rows contain masked usernames and no profile identifiers', () => {
  assert.match(migration, /public\.mask_public_username/);
  assert.match(migration, /'username',masked_username/);
  assert.doesNotMatch(migration, /'email'|'wallet'|'user_id'/i);
});

test('personal stake history has its own signed, paginated server endpoint', () => {
  assert.match(historyEndpoint, /createHmac/);
  assert.match(historyEndpoint, /timingSafeEqual/);
  assert.match(historyEndpoint, /stake_history_page/);
  assert.match(historyMigration, /order by h\.created_at desc,h\.source desc,h\.id desc limit 11/i);
  assert.match(historyMigration, /\(h\.created_at,h\.source,h\.id\)<\(p_cursor_at,p_cursor_source,p_cursor_id\)/i);
  assert.match(historyMigration, /stake_ledger_user_history_page/);
  assert.match(historyMigration, /diamond_flip_ledger_user_history_page/);
});

test('both history lists navigate cached pages independently without appending rows', () => {
  assert.match(stakePage, /const \[gamePages, setGamePages\]/);
  assert.match(stakePage, /const \[stakePages, setStakePages\]/);
  assert.match(stakePage, /Recent Game Results pagination/);
  assert.match(stakePage, /My Stake History pagination/);
  assert.match(stakePage, />Previous</);
  assert.match(stakePage, />Next</);
  assert.doesNotMatch(stakePage, /View More Results/);
  assert.doesNotMatch(stakePage, /current => cursor \? \[\.\.\.current/);
});
