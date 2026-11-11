# Diamond Flip remediation review and recovery runbook

This is a review/runbook artifact. No command below has been applied to a live database. The additive migration is unexecuted in the current workspace environment. Do not use this document as deployment approval.

## Disposable full-chain verification

Prerequisites: reviewed local Supabase CLI, accessible Docker daemon, enough resources for a fresh local stack, and no external PostgreSQL URL/service overrides. The harness uses a random temporary project and port set. It copies every migration, including historical totals and remediation. It never links to a hosted project or reads the repository `.env`.

```sh
DIAMOND_FLIP_TEST_TARGET=disposable-full-supabase npm run test:diamond-flip-full-db
DIAMOND_FLIP_TEST_TARGET=disposable-full-supabase DIAMOND_FLIP_PROFILE=1 npm run test:diamond-flip-full-db
```

Do not substitute a shared development or production database. SQL fixtures include synthetic funding, failure injection and test timestamp changes, all confined to the newly created stack. Financial fixture branches roll back; concurrency fixtures commit only in that disposable stack. Generated local keys are not printed. If cleanup fails, the harness names its generated project so its containers/volumes can be reviewed and removed without affecting another project.

The profile scenario adds 100,000 no-value audit events and 1,000 funded synthetic providers using actual deposit RPCs, measures the current snapshot and source queries, and rolls back. The resulting synthetic query plans are saved to `/tmp/diamond-flip-profile.json.log`. Record actual plans, row counts, latency and lock behavior; no performance result was obtained in this environment. Per-provider loss/profit allocation remains an atomic linear operation. Review the worst case before choosing production SLOs.

The old `test:diamond-flip-db` script remains a historical minimal-fixture harness. It stops before the new migration, and some of its direct timestamp mutations intentionally conflict with the new immutable history guards. It is not full-chain remediation acceptance evidence; use the new harness.

## Independent financial checks

For a closed fixture, compare before/after:

`Σ(wallet available + reserved) + pool equity + segregated claims + withdrawal reserves + game burns`.

Do not add shares or pool exposure again. Verify each user's wallet deltas against that user's game ledger deltas, not just the global sum. The full SQL fixture captures per-user available/reserved/burn baselines after explicit synthetic funding and checks every later credit, debit, reserve and burn against original ledger records. External mint/redemption/referral/prediction events require their own authorized funding/burn terms in a production-shaped restore.

Using a separately authorized owner connection, the service-only report can be read with an actual super-admin actor:

```sql
begin read only;
select public.diamond_flip_reconciliation(:'actor_uuid'::uuid);
rollback;
```

Inspect deep source reconciliation, cache/source equality, actual wallet totals and game wallet deltas. Neither `financialReady` nor the fast singleton cache alone proves wallet conservation. Assess shared reserved balances across other products.

For post-cutover completed carry-version-1 claims, independently verify per provider:

```text
sum(gross × stored fee_bps) = 10000 × sum(actual fee) + current fee_remainder
```

Historical carry-version-0 claims are excluded from this identity because old fractional fees were discarded under the former policy. Do not invent or collect retrospective obligations. Verify quote/ledger receipts, fee-version changes, burns and no duplicate completed claim receipts.

## Stuck-operation response

1. Use the MFA-protected admin view to pause new participation explicitly at the current revision. An effective safety pause caused by a reconciliation mismatch is not a durable administrative pause.
2. Inspect accepted flip/withdrawal ID, original receipt, exposure/amount, attempts, failure SQLSTATE, last attempt, next retry and withdrawal eligibility. The UI shows bounded pending queues; old completed history remains intact.
3. Diagnose the dependency failure. Never change a committed wager, seed, side, client seed, result, reservation or wallet balance to make settlement succeed. Fix schema/permissions/notification dependencies only through separately authorized changes.
4. After repair, use **Queue audited retry** with a reason. It only makes the same pending operation due; it does not credit money or choose an outcome. The next worker reuses the original idempotent settlement/release path. SQL errors are sanitized; investigate detailed failures through appropriately protected database diagnostics.
5. Confirm one settlement/release ledger entry, correct original receipt/outcome/payout, released exposure and independently reconciled balances. Scheduler overlap and network acknowledgement failures must not generate a new operation ID.
6. Resume only by an explicit current-revision MFA-protected action after reconciliation and independent review. Scheduled activation must not clear an emergency pause.

Backoff is 30 seconds, doubling on failures up to one hour. Due-time ordering puts failed jobs behind older healthy work. The worker checks separate elapsed-time budgets between flip and withdrawal operations; one slow atomic settlement cannot be interrupted safely by these checks. Track oldest pending age and failure counts; a functioning scheduler and alerting remain operational requirements. The Netlify function reports failed batches visibly.

If original seed material is irretrievably missing, do not generate a replacement proof/outcome. Preserve the liability and evidence and escalate for an independently reviewed, explicitly authorized financial incident resolution. This implementation does not provide an automatic refund/mint/reset shortcut.

## Derived-total repair boundary

Only if original pool/position/withdrawal/exposure/ledger records independently reconcile may a separately authorized database owner invoke:

```sql
begin;
select game_private.diamond_flip_rebuild_totals(
  :'actor_uuid'::uuid,
  'Explain the verified source records and reason for rebuilding derived totals'
);
select public.diamond_flip_reconciliation(:'actor_uuid'::uuid);
-- Commit only after independently reviewing the returned source/cache equality.
rollback;
```

The function is not granted to the service role or exposed in the browser. It locks sources, refuses inconsistent original records, rebuilds only derived totals and records the reason. It cannot repair missing wallet funding, an unauthorized transfer or a forged historical event. Do not use a cache rebuild to conceal a source discrepancy.

## Release/rollback boundary

The migration transaction can roll back before commit. Once new carry-based claims have committed, preserve the new columns, receipts and remainder history and use a reviewed forward migration for repairs. Restoring old fee functions would discard accrued fractions; dropping new guards would reopen fairness and pause vulnerabilities. Do not apply earlier migrations again as a rollback strategy. Check all old Netlify deployment URLs and both active hosts before making participation public.

Trader fees intentionally retain floor pricing, minimum wagers and existing increments. Fractional trader-rate splitting remains a disclosed, approved limitation pending separate policy approval. Auto-Reinvest and equity withdrawals remain free; no new fee or high-water-mark policy is authorized by this runbook.
