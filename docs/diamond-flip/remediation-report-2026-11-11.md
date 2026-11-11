# Diamond Flip audit remediation — 11 November 2026

## A. Executive Summary

Implementation changes address DF-01 through DF-11 in the existing `codex/diamond-flip` workspace. The starting audited source fingerprints matched the November 11 audit. Existing uncommitted work was preserved. Only one new additive migration was authored; no earlier migration or original audit artifact was rewritten.

**Verification accounting:** 2 findings have verified local non-database fixes; 9 have implemented fixes awaiting database or browser integration verification. No intended implementation is deliberately left partially implemented. The approved trader-fee rounding limitation remains explicitly unresolved as a separate pricing-policy question, not represented as fixed.

**Financial safety:** not established for public launch. The new SQL has not executed against PostgreSQL in this environment. Real concurrency, rollback, role enforcement, aggregate consistency, query plans and migration compatibility must pass before deployment. Do not infer financial correctness from the passing helper/mocked tests or the successful Next build.

No live migration, configuration change, balance mutation, real wager/payout, push, merge or deployment was performed. The added test fixtures target a newly generated disposable local Supabase project, never an existing project or arbitrary database URL.

## B. Finding-by-Finding Results

| ID | Original defect | Corrected implementation and files/functions | Regression evidence | Classification / limitation |
|---|---|---|---|---|
| DF-01 | Verification trusted a commitment returned alongside its reveal | `verify.ts::verifyAcceptedFlip` binds the original receipt to round, protocol, choice, client seed, wager, fee/rate/net and exact payout. `DiamondFlipPage` persists original observed receipts and pending requests in per-user local storage, reconstructs accepted recovery from the server without mislabeling it as independent browser evidence, and displays verification on both views. Migration adds immutable prepared/accepted/completed protocol guards and seed guards, plus a durable `accepted_receipt`. | `DF-01 original receipt binds commitment, identity, request, protocol and exact payout` passes; SQL tests for immutable receipts, seed replacement and completed retries supplied but blocked. | **Fixed but integration unverified.** Browser proof tests pass; actual SQL guards and restart/hydration need integration. Privileged operator control remains a limitation. |
| DF-02 | Independent per-claim flooring discarded fee fractions | Migration replaces claim quote/commit functions with provider-level basis-point remainder carry, immutable remainder snapshots, quote versioning, atomic wallet/net/burn/carry updates and stale-quote rejection. Completed history remains unchanged. | SQL `12x9 claims charge aggregate floor(108x10%)`, aggregate claim, rate changes, provider isolation, rollback and concurrent claim tests supplied, not executed. Local trader-pricing regression passes. | **Fixed but integration unverified** for claim carry. Trader splitting is **not fixed**, per the user's explicit policy decision below. |
| DF-03 | Stale full config saves could reverse pause | `config-patch.ts::changedConfigFields`, admin panel, admin route and SQL admin wrapper enforce expected revision, intended-field patches, explicit resume from Paused, unchanged RBAC/MFA/reason/audit controls. Conflict refreshes authoritative settings without retrying the stale write. | Intended-field patch test passes; revision-free mutation denial and 409 mapping pass; stale pause/resume SQL fixture blocked. | **Fixed but integration unverified.** SQL CAS and concurrent admin writes still require actual execution. |
| DF-04 | Offset/microsecond timestamps threw during withdrawal rendering | `dates.ts` accepts only valid explicitly zoned ISO timestamps, handles microseconds and normalizes API timestamps. `rules.ts` uses that parser. `WithdrawalTiming` provides safe fallback markup and sanitized diagnostic references rather than throwing. | Valid Z/positive/negative offsets, microseconds, malformed dates, exact boundary and actual React-rendered pending-withdrawal markup tests pass. | **Fixed but integration unverified.** Representative PostgreSQL formats passed; actual PostgreSQL JSON/API/browser integration is blocked. |
| DF-05 | High-frequency work rescanned global history under the pool lock; preparatory request growth | Transactional private totals remove global history scans from hot reconciliation/snapshot paths. Snapshot is read-only STABLE MVCC without `FOR SHARE`. Independent deep reconciliation and an owner-only guarded rebuild are retained. Authenticated request budgets use separate committed RPCs; old never-accepted evidence has bounded cleanup. | Read/write/aggregate drift and budget SQL cases plus optional 100,000-ledger-row/1,000-provider EXPLAIN fixture supplied. API unit suite passes. | **Fixed but integration unverified.** No measured speedup or strict latency bound is claimed; per-provider settlement distribution is still atomic and proportional. |
| DF-06 | Oldest failing batches could indefinitely starve healthy records | Retry timestamps, bounded exponential backoff, indexed due-order selection, per-queue elapsed-time checks, sanitized failure classes and admin recovery diagnostics/retry controls. Accepted outcomes and financial obligations are retained. | SQL fixture with 100 persistent failures plus a healthy 101st, repaired-dependency retry, scheduler and duplicate release races supplied. Existing scheduler API checks pass. | **Fixed but integration unverified.** Actual queue progress under database failure/timeout remains unverified. |
| DF-07 | Deposits overwrote a preference changed elsewhere | Deposit no longer updates an existing position's mode. Explicit preference RPC checks revision and idempotency. UI synchronizes clean state, preserves dirty edits with a conflict action, and blocks stale saves. Deposit confirmation describes the saved mode it actually preserves. | API explicit OFF/ON/revision forwarding passes; SQL stale preference, mode lock and deposit-preserves-mode tests supplied. | **Fixed but integration unverified.** Actual two-device interaction and SQL concurrency remain outstanding. |
| DF-08 | Displayed game burns excluded claim fees | Snapshot reads the transactional all-game burn total maintained from settlement and profit-claim ledger events. Existing whole-platform mint/burn source remains unchanged. | Existing public statistics contracts pass. SQL snapshot/global/source-ledger equality, repeat settlement and repeat claim cases supplied. | **Fixed but integration unverified.** New totals trigger behavior has not executed. |
| DF-09 | Auth, service and browser calls could remain unresolved without application deadlines | `request-deadline.ts`, `admin/auth.ts`, `supabase/server-auth.ts`, and game client use operation-specific abort deadlines. No automatic money-operation replay/refund is added. Pending operation IDs persist; ambiguous claims/liquidity lock cancellation/new submissions until same-operation recovery. | Actual deadline helper, browser client, Auth and service adapters are invoked with synthetic hung fetches; each aborts, performs one request, and preserves operation identity. Existing API accepted-settlement-failure/recovery tests pass. | **Fixed and verified** for bounded HTTP behavior and no implicit retries. Real commit-timeout database scenarios remain part of the blocked financial suite. |
| DF-10 | Tails depicted a crown | Shared `GoldCoin` renders the same diamond path inside a 180-degree SVG group; TAILS text stays outside that group. Existing coin CSS/animation stays unchanged. | Actual React-rendered SVG and landing-angle tests, backface/label/reduced-motion source contracts pass. | **Fixed and verified** for artwork/markup and unchanged animation contract. Real mobile/GPU visual checks remain outstanding. |
| DF-11 | Internal financial dialogs lacked complete focus handling | Shared `AccessibleDialog` and `dialog-focus.ts::bindDialogFocus` provide initial focus, Tab/Shift-Tab containment, busy-safe Escape, focus restoration and named/description modal semantics. Used for game terms, wagers, deposits, withdrawals, claims and admin MFA. | Actual React modal markup and production focus handlers pass against a DOM facade. | **Fixed but integration unverified.** No browser/screen-reader interaction or mobile rendering was run; the facade is not a browser. |

New regression file: `tests/diamond-flip-remediation.test.mjs`. Existing API/coin tests were updated to assert the corrected revision/artwork contracts rather than requiring the original defects. The API mock now recognizes newly imported date helpers and distinguishes request-budget calls from financial RPC assertions; real database correctness is not inferred from those mocks.

### Fairness evidence and limitations

The verifier distinguishes invalid proofs, internally consistent proofs without receipts, receipts matching the immutable accepted database record, and proofs matching a separately retained original browser receipt. It never calls a receipt-free proof “Fairness verified.” Server-derived recovery does not get saved under the browser-original receipt key. Legacy accepted/completed rows retain `accepted_receipt=NULL`; the migration does not invent historical pre-wager evidence.

The database guard protects identity/commitment/protocol from preparation onward, accepted financial/request fields, receipt immutability, legitimate lifecycle transitions, deterministic seed reveal/outcome/payout at completion, and completed immutability. Seeds cannot be replaced or deleted for accepted/completed rounds. Only old never-accepted expired preparations are eligible for cleanup.

These controls constrain ordinary application roles and the service RPC implementation. A database administrator can disable triggers or change code; an operator controlling delivered JavaScript can alter its verification UI. Neither a hash nor a database receipt proves independent transparency against that operator. Accepted rows, immutable application-level receipts, retries, diagnostics and independently retained browser receipts improve detectability; they are not an external consensus/randomness service or independently witnessed acceptance log. Selective suppression remains an operational/operator trust risk requiring independent oversight.

## C. Financial Accounting Changes

### Approved cumulative claim fee rule

For one provider, let `R` be the previously assessed fractional fee remainder, in units of 1/10,000 diamond. Initially `R=0` at rollout. For gross claim `G` and the current claim rate `b` in basis points:

```text
A = G × b + R                 (exact PostgreSQL numeric arithmetic)
F = floor(A / 10000)           (whole diamonds burned)
R_next = A mod 10000           (0..9999, retained for the next claim)
Net = G − F
```

Because `0<=b<=10000` and `0<=R<10000`, `0<=F<=G`. This never creates fractional spendable balances or an arbitrary minimum fee. Twelve gross-9 claims at 10% accrue 108,000 units: cumulative burn 10 diamonds, final remainder 8,000. A single gross-108 claim has the same burn/remainder.

The remainder is an already assessed amount, not an old gross balance to be repriced. On a rate change, retain `R` unchanged and add only the new claim's `G×b_new`. Thus total assessed units are `Σ(G_i×b_i)`; cumulative burns are their whole-diamond quotient, irrespective of grouping within a rate regime. A zero-percent period retains earlier remainder rather than forgiving or repricing it. Quote rows and ledger details store before/after remainders, actual rate, gross, fee and net. Locks and quote version checks serialize updates; a completed retry returns its prior receipt without advancing carry again.

Previously completed claims are not retroactively charged. Added historical carry fields default to zero and historical quote carry version is zero. Old uncompleted quotes are rejected/replaced through a fresh preview, not silently repriced. New quotes have carry version 1. Fractional amounts are only collected from future eligible gross claims; withdrawal of compounded equity does not collect them or introduce a new fee.

### Explicit trader-fee decision

The user selected Option 2 and explicitly required retaining current trader floor pricing. Therefore minimum wagers and 10-diamond increments remain unchanged; default trader fee stays 10%, independently admin configurable. Each accepted wager still stores actual fee, configured bps, net wager and its original receipt. No cross-wager carry or additional payout deduction is introduced.

At 3.33%, ten wagers of 10 may still burn zero while one wager of 100 burns 3. The admin panel warns when the configured rate and permitted increment can round down, including zero fees at the minimum wager when applicable. This is **not a complete fix for trader-fee splitting** and remains documented for a separate approved pricing decision. No fee-compatible increment policy was imposed.

### Ownership, reconciliation and burns

Share issuance/redemption, proportional P/L, manual positive-settlement segregation, loss-recovery treatment, free compounding, free deposits/withdrawals, 24-hour reserve/release and risk defaults are unchanged. Deposit no longer doubles as a mode edit. Pool claimable and withdrawal buckets remain segregated from risk-bearing equity.

Private transactionally maintained totals are updated by ledger/position/flip/withdrawal triggers in the same transaction as the underlying records. No balances are inferred from cached totals or credited by a rebuild. The migration initializes totals from existing source records while holding the pool table lock and aborts if deep source reconciliation fails. Missing totals fail closed. Hot reconciliation compares singleton totals with actual pool buckets; independent deep reconciliation still sums original records and compares the cache to those records.

The owner-only rebuild refuses inconsistent underlying pool/ledger/position records, locks relevant sources, changes only derived totals, and records an audit reason. It cannot safely repair a wallet discrepancy; such a discrepancy requires incident investigation and separately authorized remediation. A global wallet sum alone cannot attribute external chat/redemption/prediction movements to Diamond Flip. The isolated fixture therefore uses its own before/after supply oracle, original game ledger and outstanding wager backing rather than trusting only the application's fast reconciliation.

Global game burns now include both settlement and profit-claim fees once. Wallet burn counters are not added again. The latest historical whole-platform totals migration remains unchanged; deposits, winnings funded by the pool, reinvestment, withdrawal reserves and releases do not become mints.

## D. Security Changes

- New fairness guards bind prepared commitments and accepted receipts while allowing required settlement transitions and retry diagnostics. Backend HMAC outcome derivation remains unchanged.
- Admin mutation requires expected config revision in SQL. The browser sends only changed fields. Leaving Paused requires explicit resume consent at the current revision; fee/risk/audience/schedule edits and old clients cannot silently resume. SQL audit logs still capture old/new config and reason, now including revision.
- Preference mutation has its own revision and idempotency guard. Legacy preference writes without revision are rejected. New deposits preserve existing mode.
- New public RPCs are service-only; all new private functions lose default PUBLIC/anon/authenticated/service execution. Private accounting/budget tables remain inaccessible to application roles. Actual deployed grants, owners, RLS and role inheritance are not verified here; SQL tests exercise those on the disposable full chain when available.
- Request budgets are per authenticated user and minute, with independent kinds: prepare 35, abandon 10, preview 20, history 30, exact status 120, preference 20, terms 20, view 60. They commit in a separate RPC before the protected operation, so an operation rejection does not roll back its request charge. Invalid/missing authentication never obtains a user budget through the API. No IP-based identity is fabricated from untrusted headers.
- Accepted flip resubmission/finalization, claim completion and withdrawal recovery through original idempotent keys are not throttled as new preparatory work. A finite exact-status budget returns 429/Retry-After and does not disable the same-operation POST recovery path.
- Auth deadline: 6 seconds. Service read deadline: 10 seconds; financial/mutating RPC: 20 seconds. Browser read: 15 seconds; mutation: 25 seconds. Caller cancellation is combined with these bounds. The existing scheduler keeps its independent 25-second HTTP deadline.
- An abort does not imply rollback. There are no timeout refunds, generated replacement wagers or blind money retries. Definitive HTTP rejections can release local pending UI state; ambiguous network/5xx acknowledgements preserve IDs and expose same-operation recovery. Unresolved claim/liquidity confirmations cannot be cancelled as though no transaction could have committed.

The read-only snapshot uses statement MVCC without locking the pool. This follows [PostgreSQL's STABLE snapshot semantics](https://www.postgresql.org/docs/17/xfunc-volatility.html). High-frequency global history sums are replaced with singleton totals, but the real query-plan/latency improvement still requires measurement on the supplied realistic fixture.

## E. Database Changes and Deployment Requirements

New migration: [`202611110007_diamond_flip_audit_remediation.sql`](../../supabase/migrations/202611110007_diamond_flip_audit_remediation.sql).

It adds config/preference revisions, provider claim-fee remainder, quote carry fields/version, protocol/accepted receipt and retry timestamps, private derived totals and request budgets, indexes, guards, revised RPCs, independent reconciliation and protected rebuild. It preserves earlier migrations and financially completed history. It does not create another pool or change the shared Supabase architecture.

Deployment is **not authorized by this report**. Required sequence for a separately authorized release:

1. Run the full-chain disposable harness and profile commands below; resolve all failures rather than weakening assertions. Review migration SQL independently before any shared application.
2. Verify deployed migration history, historical records, function owners/grants, current financial reconciliation, and branch/production project identity. Schedule migration's initial locked aggregate scan appropriately.
3. Use a coordinated migration/application rollout. Older admin writes lack expected revisions and must fail closed; old preference writes also fail. Both current Netlify hosts need the new UI/API. Do not assume old deployment URLs disappear automatically.
4. Preserve accepted commitments and liabilities. Old completed/accepted receipts remain explicitly unverified if original evidence was never retained.
5. Observe independent aggregate/source equality, retry queue age, failures and scheduler health before considering public availability.

The migration is transactional: pre-commit failure rolls back its DDL/initialization. **Do not roll back to old RPC pricing after new cumulative-carry claims have committed.** Keep the new columns, history, guards and carry state; recovery after rollout should be a reviewed forward migration. Blindly restoring old snapshots/functions would discard assessed fractions and reopen old vulnerabilities. Owner-only totals rebuild repairs derived totals, not authoritative financial history. See the runbook for diagnosis/retry/rebuild boundaries.

## F. Frontend Changes

Original receipts/pending wagers survive browser restarts via per-user local storage; server receipts support accepted-operation recovery when local evidence is absent. Verification results and mismatches are visible on both game/liquidity views. No server-recovered receipt is mislabeled as one independently retained before betting.

API date normalization, shared strict zoned parsing and isolated safe withdrawal rendering prevent an invalid eligibility timestamp from taking down claims/history/recovery controls. Preference synchronization distinguishes clean values, unsaved edits and revision conflicts. Deposits explain and preserve existing saved mode. Burn totals include claim burns. Fractional trader-rate warnings and claim-carry descriptions match approved economics.

The shared Tails diamond is inverted inside its SVG; the face and TAILS text are not inverted. Gold gradients, dimensions, shadows, 3D rotation, bounce, reduced-motion styling and backend-controlled landing remain intact. Financial dialogs retain their existing classes/design while sharing focus and keyboard behavior. Pending ambiguous submissions remain recoverable rather than being displayed as cancelled.

## G. Test Results

### Actual local results

Exact per-file commands were `node --experimental-strip-types <path>` for the files below. `npm run test:diamond-flip` additionally executes the same feature/terms/remediation files through `--test`; its eight file-level pass entries are not eight extra financial tests.

| Test file / command | Passed | Failed | Skipped |
|---|---:|---:|---:|
| `tests/diamond-flip-api.test.mjs` | 12 | 0 | 0 |
| `tests/diamond-flip-foundations.test.mjs` | 6 | 0 | 0 |
| `tests/diamond-flip-coin.test.mjs` | 2 | 0 | 0 |
| `tests/diamond-flip-ui.test.mjs` | 4 | 0 | 0 |
| `tests/diamond-flip-deployment.test.mjs` | 2 | 0 | 0 |
| `tests/diamond-flip-remediation.test.mjs` | 10 | 0 | 0 |
| `tests/game-terms-access.test.mjs` | 7 | 0 | 0 |
| `tests/prediction-terms-api.test.mjs` | 2 | 0 | 0 |
| `tests/request-origin.test.mjs` | 8 | 0 | 0 |
| `tests/admin-rbac.test.mjs` | 8 | 0 | 0 |
| `tests/admin-endpoint-auth.test.mjs` | 1 | 0 | 0 |
| `tests/diamonds-wallet.test.mjs` | 2 | 0 | 0 |
| `tests/referrals.test.mjs` | 8 | 0 | 0 |
| `tests/leaderboard-privacy.test.mjs` | 2 | 0 | 0 |
| `tests/subscription-entitlements.test.mjs` | 12 | 0 | 0 |
| `tests/auth-session.test.mjs` | 1 | 0 | 0 |
| `tests/terms-acceptance.test.mjs` | 1 | 0 | 0 |
| `tests/financial-operation-guard.test.mjs` | 1 | 0 | 0 |
| **TAP total, counting individual tests once** | **89** | **0** | **0** |

`tests/public-diamond-totals.test.mjs` additionally passed as one non-TAP contract script. TypeScript (`npm run typecheck`) passed. ESLint (`npm run lint`) passed with only the pre-existing `ManagementPage.tsx:260` image warning. `npm run build` completed successfully. `git diff --check` and JavaScript harness syntax checks passed.

The initial post-change regression run exposed an obsolete crown expectation and mocks/payloads missing the new date import and required revisions. Those tests were corrected to verify the intended new contracts; the final feature run passes. No security constraint was removed to satisfy a test.

The remediation suite includes actual React server rendering for withdrawal fallback, modal semantics and shared coin SVG. It invokes production focus handlers against a DOM facade. It also invokes actual Auth/service/browser adapters against synthetic hung fetches and their AbortSignals. These are neither real-browser interaction nor database integration results.

### Database and profile tests: blocked, no passing result

```sh
DIAMOND_FLIP_TEST_TARGET=disposable-full-supabase npm run test:diamond-flip-full-db
DIAMOND_FLIP_TEST_TARGET=disposable-full-supabase DIAMOND_FLIP_PROFILE=1 npm run test:diamond-flip-full-db
```

The first command was attempted through its script. It stops at `docker info` with child-process `EPERM`; a direct Docker probe reports permission denied to `/var/run/docker.sock`. PostgreSQL server `initdb`/`pg_ctl` binaries are absent. No container, database, migration, financial SQL scenario or EXPLAIN ran. No real balance or shared local Supabase database was touched. The profile command was supplied but not executed, since it has the same prerequisite.

The harness copies the complete migration directory and config into a newly created temporary directory with a random project ID and distinct ports, passes no database URL or shared project link, starts/resets only that fresh project, runs actual SQL RPC fixtures and multi-connection races, then stops that project without retaining its volume. CLI startup output is withheld because it may contain generated local credentials. It includes the final historical totals migration, not only a simplified dependency bootstrap. [Supabase documents its local project/container workflow](https://supabase.com/docs/guides/local-development/cli/getting-started).

Prepared database coverage:

- Real wager acceptance/duplicate settlement, six competing risk reservations and independent conservation of all wallet/pool/burn buckets.
- Twelve small claims versus one aggregate claim, carry through fee changes, zero/100% rates, provider isolation, quote retries and six simultaneous claims while paused/subscriber-ineligible.
- Immutable commitments/seeds/receipts/results, stale config and explicit resume rejection, mode revision and deposit isolation, late entry after gains, post-loss redemption and exposure-frozen ownership.
- Ledger failure after wallet/pool mutations, claim-credit/burn rollback, withdrawal notification failure, premature release rejection and exact 24-hour boundary, duplicate release and overlapping schedulers.
- 100 failing accepted jobs plus healthy 101st progress; dependency repair and audited retries without changing outcomes.
- Actual anon/authenticated role attempts, direct SELECT/INSERT/UPDATE/DELETE rejection, service grants, seed protection, definer search-path checks and independent source/cache reconciliation.
- Optional 100,000 historical ledger rows and 1,000 actual fixture providers with EXPLAIN/ANALYZE output. These plans have not been measured here.

Still-required financial tests beyond the prepared coverage include a complete real commit-timeout matrix, concurrent admin fee/acceptance changes, near-bigint shared-wallet interactions, large cumulative-volume overflow, every cross-product reservation source, and rendered two-device/browser/screen-reader workflows. The harness is a reproducible starting point, not a claim that an unavailable environment has passed all acceptance requirements.

### Dependency audit

`npm audit --json` failed to retrieve advisory data: registry DNS `EAI_AGAIN`. **Dependency vulnerability status is unverified.** No dependencies were upgraded and no new runtime package was introduced. Do not interpret the wrapper shell's final status as a successful registry audit.

Logs, source hashes and an evidence index are in `remediation-evidence/`. The original `audit-evidence/` remains historical evidence of the old implementation; its defect-reproducing scripts are not post-fix acceptance tests.

## H. Remaining Risks

1. The additive SQL is unexecuted and must pass full-chain migration, concurrency, rollback, security and independent reconciliation checks before any shared deployment. No live grants/owners/settings were attested.
2. Query plans and provider-loop costs are unmeasured. Per-queue elapsed-time checks run between atomic operations; they cannot preempt one long settlement safely. HTTP cancellation can coincide with commit and never proves rollback.
3. Real browser restart/refresh/two-session behavior, mobile animation, keyboard focus and screen-reader behavior require rendered integration tests. SSR and a DOM facade do not verify those environments.
4. Trader floor rounding and effective-rate splitting remain as explicitly approved; the UI warns, and a separately approved pricing decision is still needed if aggregate fee equality is required for traders.
5. Operator-controlled suppression and database-superuser/code control cannot be eliminated by these local hashes/guards. External auditability is a separate trust concern. Old rounds without original receipts remain unverified rather than being backfilled with invented evidence.
6. Global wallet reconciliation must account for chat/referral/subscription/redemption/prediction external flows. The game cannot certify those flows solely through its own cache. Automated cache rebuilding must not be used to hide a real ledger discrepancy.
7. Real dependency advisory results, production/testing version inventory, identical project configuration and scheduler operation remain outstanding.

Economics are unchanged: fair symmetric net-stake outcomes give the pool zero expected settlement P/L before costs; burned fees do not pay providers. ON compounding and later equity withdrawal remain free. OFF segregates positive-settlement whole-diamond gains rather than only profits above a historical high-water mark. No guaranteed return, new reinvestment fee, withdrawal fee or high-water policy was introduced.

## I. Production Readiness

**READY FOR INDEPENDENT RE-AUDIT**

The intended implementation package and available local checks are complete, with explicit limitations and a disposable full-chain harness supplied. This is readiness to review and test the repairs, **not permission or evidence to launch**. Financial database integration and an independent re-audit remain mandatory. No application, migration or operational state was pushed or deployed.
