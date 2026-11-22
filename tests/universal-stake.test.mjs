import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const migration = read('../supabase/migrations/202611210009_universal_stake_pool.sql');
const player = read('../src/components/stake/StakePage.tsx');
const admin = read('../src/components/admin/DiamondSpinManagementPanel.tsx');
const adminApi = read('../src/app/api/admin/diamond-spin/route.ts');
const legacyBefore = read('../tests/sql/universal_stake_before.sql');
const rehearsal = read('../tests/sql/universal_stake_consolidation.sql');
const runner = read('../scripts/test-stake-diamond-spin-db.mjs');

test('consolidation preserves ownership inputs, preference and fee carries, pending requests, and audit ledger', () => {
  assert.match(migration, /source_shares numeric/);
  assert.match(migration, /source_value numeric/);
  assert.match(migration, /bool_and\(source_auto_reinvest\)/);
  assert.match(migration, /sum\(source_fee_remainder\)::bigint/);
  assert.match(migration, /w\.requested_at,w\.eligible_at/);
  assert.match(migration, /'consolidate'/);
  assert.match(migration, /in access exclusive mode/);
  assert.match(migration, /Source Stake or Diamond Flip accounting does not reconcile/);
  assert.match(legacyBefore, /fee_remainder=5000/);
  assert.match(rehearsal, /migrated\.requested_at=legacy\.requested_at and migrated\.eligible_at=legacy\.eligible_at/);
  assert.match(runner, /Source Stake or Diamond Flip accounting does not reconcile/);
  assert.match(runner, /to_regclass\('game_private\.stake_consolidation_runs'\) is null/);
  const runParent = migration.indexOf('insert into game_private.stake_consolidation_runs');
  const accountChildren = migration.indexOf('insert into game_private.stake_consolidation_accounts');
  assert.ok(runParent >= 0 && accountChildren > runParent, 'the reconciled run parent must be inserted before account snapshots');
  assert.match(migration, /Converted ownership exceeds source equity/);
  assert.match(migration, /from game_private\.stake_positions p join game_private\.stake_pools s on s\.id=p\.pool_id/);
  assert.match(migration, /from public\.diamond_flip_positions p/);
  assert.match(migration, /Consolidation source snapshots do not match reconciled ownership or liabilities/);
});

test('one canonical Stake pool controls new deposits, shared exposure and future PNL', () => {
  assert.match(migration, /title='Stake'/);
  assert.match(migration, /p\.exposure::numeric\+p_risk\)\*2>p\.equity/);
  assert.match(migration, /general_pnl=p_pnl,independent_pnl=0/);
  assert.match(migration, /Only the universal Stake pool accepts new operations/);
  assert.match(migration, /Expected one original Stake exposure\/equity constraint/);
  assert.match(migration, /pg_get_constraintdef\(oid\) ilike '%exposure%'/);
  assert.match(migration, /Expected one original General PNL\/risk constraint/);
  assert.match(migration, /Expected one original independent PNL\/risk constraint/);
  assert.match(migration, /pg_get_constraintdef\(oid\) ilike '%independent_pnl%'/);
  assert.match(migration, /Could not safely restore Diamond Flip wallet overflow guards/);
  assert.match(migration, /p_balance::numeric-w\+2\*n::numeric<=9223372036854775807/);
  assert.match(migration, /v_reserved::numeric\+p_wager>9223372036854775807/);
  assert.match(migration, /v_burned::numeric\+v_fee>9223372036854775807/);
  assert.match(player, /One shared pool supports Diamond Flip and Diamond Spin/);
  assert.doesNotMatch(player, /Diamond Flip Stake|Diamond Spin Stake|Stake pools/);
});

test('admin keeps game reporting and retires per-game pool allocation controls', () => {
  assert.match(migration, /diamond_spin_admin_pre_consolidation/);
  assert.match(migration, /Per-game pool allocation controls are retired/);
  assert.match(admin, /combined risk capacity remains across all games/);
  assert.doesNotMatch(admin, /Fund with General Stake|Review Funding Settings/);
  assert.doesNotMatch(adminApi, /'funding'/);
});
