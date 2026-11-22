# Universal Stake consolidation implementation report

21 November 2026

## Status

The repository contains a single-pool migration and updated player/admin surfaces. Production and the shared Netlify testing alias were not touched. The financial database rehearsal is prepared but **not verified**: this environment has PostgreSQL client tools only, and the dedicated disposable server at `/tmp/aiearn-spin-pg` is not running. Do not apply the migration to a hosted database until the disposable rehearsal passes and a verified backup is available.

## Existing architecture

- Private Stake accounting had `general` and `diamond_spin` rows, per-pool positions and unstake requests, per-game funding splits, and a split settlement function.
- Diamond Flip retained a separate public pool, position, claim, withdrawal, and ledger system. Since migration `202611210003`, new Flip wagers could also reserve a portion of the private General pool.
- Diamond Spin reserved exposure across General and its separate pool. Predict Number uses its own wallet and round accounting; it is not registered as a Stake game.

## Migration design

[`202611210009_universal_stake_pool.sql`](../supabase/migrations/202611210009_universal_stake_pool.sql) locks the financial source tables inside one transaction and aborts before conversion if either source accounting system fails reconciliation. It records per-account source shares, NAV, principal, realized PNL, protected earnings, fee carry, preference, and pending amount. The run record retains aggregate equity, liabilities, exposure, ownership value, and rounding residual.

All source risk-bearing equity is combined under the existing `general` key and titled **Stake**. Source positions are valued at their current fractional NAV and converted to unified shares. Protected profits and pending withdrawals remain separate liabilities. Flip cooldown requests retain their IDs and original timestamps, are copied into the unified unstake table, and their old rows are marked `migrated` so the legacy worker cannot pay them twice. Wallet balances are not changed.

Fee remainders are normalized to 1/10000 Diamond units. General and Spin tenths are multiplied by 1,000; Flip's existing basis-point carry is retained. Carry values are summed without discarding a whole fee unit. If a user's old pools disagree on Auto Reinvest, the unified preference is OFF so gains that were formerly protected do not become exposed to losses.

Open funding rows and accepted outcomes remain intact. Legacy accepted Flip wagers without a Stake funding row receive an explicit reservation. New Flip and Spin admissions use one locked exposure counter and the shared 50% risk ceiling. New and pending game PNL settles wholly to Stake; existing settled splits remain historical records. Legacy pool identifiers and ledgers stay in the database for audit.

## Reconciliation and validation

The migration's postcondition checks that only the canonical pool has active balances and that its equity, protected amount, pending amount, shares, and open exposure reconcile to their records. [`universal_stake_consolidation.sql`](../tests/sql/universal_stake_consolidation.sql) asserts position and carry preservation, original Flip cooldown timestamps, old-pool write rejection, operation replay, unified PNL settlement, aggregate exposure enforcement, and wallet/burn claim accounting. The harness uses an isolated scratch database and drops it after execution.

The database rehearsal could not run because the isolated PostgreSQL server is stopped: the explicitly targeted socket `/tmp/aiearn-spin-pg` has no listening server. Therefore no measured before/after per-pool totals or successful SQL assertions are reported. The harness includes a deliberately failed preflight attempt and verifies transaction rollback/recovery, but it has not been executed. Current local checks: `test:universal-stake` passed (2 test files), `test:diamond-flip` passed (8 test files), `typecheck` passed, `lint` completed with the existing `<img>` optimization warning in `ManagementPage.tsx`, and `build` completed. `test:stake-diamond-spin-db` was attempted against the isolated socket and failed before any SQL was run because no server was listening.

## Recovery and release

The migration is transactional: any precondition or postcondition failure rolls back its DDL and data changes. A post-commit reversal must restore a verified database backup; do not attempt to undo it by deleting ledgers or reversing user wallet entries. The database migration runner must record and enforce the migration version; manually executing this SQL file twice is not supported. Operation replay is tested, but a second full migration execution was not tested. Before any hosted rehearsal, take and verify a full database backup, record the migration's preflight source reconciliations, apply on an isolated copy, and compare the run record and all postflight equations. The existing shared testing alias is not isolated and must not be used.

Production readiness: **not ready**. The migration has not passed a real PostgreSQL rehearsal, there is no isolated hosted staging copy here, and there is no verified backup for a live environment. No deployment or production migration was performed.

## Financial and migration audit update

The reported remote `db push` errors are explained by migration 009 attempting to drop guessed PostgreSQL constraint names. The exposure constraint and the funding PNL constraints are multi-column checks, so their generated names did not match those guesses. Migration 009 now locates each original check by its constrained columns/definition, requires exactly one match, and aborts if the source schema differs. This is a local code correction only; the remote migration was not re-run, and rollback of the earlier failed attempts was not independently verified against the linked project.

The audit also found that consolidation had replaced Flip's maximum-wager calculation without retaining all prior bigint overflow protections. The consolidated wager cap now considers payout growth in the player's available wallet and positive pool PNL, while the deployed accept RPC is guarded against overflow of reserved and burned wallet totals. These checks use numeric intermediates. The new regression assertions pass, but no database execution has verified the function replacement or these arithmetic boundaries.

The normal Supabase migration ledger prevents an already-recorded migration from being run again. The SQL file itself is **not replay-idempotent**: it creates consolidation tables and changes schema names/constraints. Re-running the file manually after a successful commit will fail or may make unsafe partial progress if transaction semantics are bypassed. The existing run receipt protects the data-conversion block only; it does not make the complete migration safe to replay. This remains an unmet audit requirement and must be resolved before claiming migration readiness.

Existing accepted Flip wagers are grandfathered into unified exposure during conversion. If their sum places open exposure above 50% of combined equity, the migration preserves those liabilities rather than canceling accepted games; the unified reservation function rejects additional risk until exposure falls below the shared ceiling. The local harness needs a live isolated PostgreSQL run to quantify this case and verify the expected block.

## Audit conclusion

**Not yet proven financially safe for real users.** The source design shows one active `general` pool titled Stake, new shared reservations, one PNL path, historical ledgers, protected balances, and migrated unstake timestamps. Predict Number remains outside the Stake registration. However, actual before/after holdings, RLS grants, concurrent transaction behavior, wallet supply equations, game settlement paths, and migration rollback/replay behavior cannot be certified without executing the prepared database rehearsal against an isolated copy. The failed `db push` output alone cannot prove whether the remote project's migration ledger or schema changed.

No hosted database, production data, wallet balance, game record, or deployment was changed during this audit. A safe next step is to provision a disposable PostgreSQL/Supabase clone, establish source reconciliations, run the full migration harness and security/concurrency cases there, then inspect the Supabase migration ledger and schema before any shared or production target is considered.

## Failed FK migration repair (21 November 2026)

The newly reported `23503` was caused by inserting `stake_consolidation_accounts` rows with `run_id=1` before inserting the parent row in `stake_consolidation_runs`. The child insert is the first data-changing statement in the consolidation block; before it, the block only checks source reconciliation and reads source totals. It therefore fails before position conversion, synthetic Flip funding insertion, withdrawal migration, source-pool resets, or balance changes.

The migration now calculates `ownership_value` directly from the reconciled General/Spin and Flip source position rows, checks that it does not exceed aggregate source equity, inserts the truthful parent run row, and only then inserts account snapshots. Static regression coverage checks this parent-before-child ordering and the ownership bound.

I checked the linked Supabase project's migration list (read-only): `202611210009` is not recorded as applied. A read-only aggregate query also found neither consolidation table; the legacy Flip pool still has equity 227, shares 149.16456869760518 and exposure 0, with two active positions, no cooldown withdrawals, and no accepted flips. Both Stake pool rows currently have zero equity/shares/exposure/protected/pending. These are current-state observations; there was no pre-failure snapshot for a numeric before/after comparison. Given the explicit transaction in the migration and the fact that the FK error occurs before any source financial writes, the failed attempt did not persist this migration's financial conversion. No write query, `db push`, or deployment was run.

The disposable PostgreSQL rehearsal remains unavailable, so SQL execution, full position/liability reconciliation, injected rollback, concurrency, and replay tests remain outstanding. The full migration file remains protected by Supabase's migration ledger in normal use but is not safe to manually replay after successful application. Do not retry until the isolated database rehearsal passes and the non-idempotent manual replay constraint is addressed or formally accepted as migration-runner-only behavior.

## Changed implementation surfaces

- Player Stake now has one dashboard and one set of controls. The old Diamond Flip liquidity URL opens Stake. Predict Number remains separate.
- Games & Staking admin reports one shared equity and exposure plus per-game exposure/PNL. Per-game pool allocation controls are removed; Diamond Flip and Spin settings, Prediction Game controls, and free-spin administration remain.
- The Flip API's legacy liquidity write RPC fails closed. Previously committed Stake operations remain replayable through the existing Stake idempotency table.
- Rehearsal coverage lives in `tests/sql/universal_stake_before.sql`, `tests/sql/universal_stake_consolidation.sql`, and `scripts/test-stake-diamond-spin-db.mjs`.
