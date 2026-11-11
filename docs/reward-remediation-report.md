# Reward security and financial integrity remediation

Date: 11 November 2026. Scope: findings F1–F5 from the Free reward policy audit.

## A. Executive summary

Implemented all five remediations in the working tree. The changes preserve reward policy values, scheduling semantics, existing financial records, subscription terms and the 10% referral rate. No production database was accessed, no migration was applied remotely, and no policy or deployment was published.

The previously suspected referral race was reproduced against the original PostgreSQL function: concurrent settlements for different dates recorded 20 commission diamonds from 100 source diamonds, where the authorized commission was 10. That disposable historical fixture is deliberately preserved by the migrations; no automatic historical correction is attempted.

| Finding | Original severity | Status |
|---|---|---|
| F1 | High | Fixed in code and isolated authorization tests |
| F2 | Medium | Fixed in code and isolated paid-bucket lifecycle tests |
| F3 | Potential High | Original race reproduced; fixed in isolated concurrent settlement tests |
| F4 | Medium | Fixed in mixed historical accounting fixtures |
| F5 | Low | Fixed in display helpers and rendering paths; physical browser acceptance outstanding |

These statuses describe the implementation and isolated evidence, not production verification.

## B. Finding status and implementation

### F1 — High: MFA bypass

Root cause: the policy API checked the administrator's role but omitted its MFA assurance, and service-role RPC calls discarded the administrator's session context.

Changed `src/app/api/admin/plans/route.ts` to require `context.aal2` for every POST branch: Free publication, initial activation scheduling, cancellation and paid price publication. Added `adminSessionRpc` in `src/lib/admin/auth.ts` to forward the verified user's actual bearer rather than use the service bearer for these mutations.

Migration `202611110003_reward_policy_mfa.sql` preserves the four public RPC signatures and wraps their existing implementations. The database requires an authenticated, unexpired `aal2` session, exact `auth.uid()`/actor match, confirmed email, Super Admin role and unrestricted account. Only authenticated callers can execute the wrappers; anonymous and service-role callers cannot. The renamed internal implementations and claims bridge are owner-only. A checked, transaction-local bridge reuses existing service-role implementation guards and restores the original claims. Exceptions roll its changes back.

Tests: all four actual API branches using the real authentication helper with mocked Auth/database HTTP responses; forged body flags, AAL1, missing/expired assurance, invalid/rejected token, nonstaff, moderator and unauthenticated cases. Successful calls preserve the actual user Authorization header. PostgreSQL role tests check the database gate, internal/service bypass denial and claims restoration.

### F3 — Potential High, now reproduced: referral settlement concurrency

Root cause: locks included the settlement date while the pending source query overlapped across dates. The amount was calculated before an independent event update, so a losing updater could still create a commission ledger entry.

Migration `202611110004_referral_settlement_sources.sql` replaces `settle_referral_rewards(date)` without changing its signature. It locks per referrer across all dates, rejects replay into earlier completed carry, row-locks eligible events, and journals source claims with a primary key on event ID and a separate unique chat request key. The commission derives from exactly the events claimed and updated by one data-modifying statement. Source claims, event transitions, fractional carry, settlement summaries and claimable commission ledger entries commit together.

The new source journal has RLS, no client access, service-role SELECT only, an immutable trigger, foreign keys and a settlement index. Existing unique earning/source/batch/ledger constraints are retained. A duplicate-source preflight aborts rather than repairing records. Existing settled events and financial rows are not backfilled or rewritten. A read-only historical batch diagnostic is provided separately.

The rate remains 10%; integer tenths and fractional carry are unchanged. Settlement continues to create claimable commission entries. Wallet credit remains in the existing account-scoped `claim_referral_rewards()` transaction. Late events after a date is complete are retained for the next new settlement date; completed carry is not replayed through a backdated run.

### F2 — Medium: released paid reservations lose reward capacity

Root cause: counting live allocations as the next fixed quotient/remainder ordinal could repeat a low-value final ordinal after an earlier higher-value reservation was released.

Migration `202611110005_released_reward_capacity.sql` replaces `assign_subscription_reward_bucket` and the entitlement wrapper. The next amount is:

```
ceil((daily budget - completed/reserved daily diamonds) / remaining live slots)
```

The amount is also clamped to daily and period capacity. With no releases this is exactly the previous quotient/remainder distribution. A release returns its amount and slot; the remaining budget is distributed over remaining slots. If enough uncapped eligible slots complete, the final sum is exactly the configured budget. No completed row is renumbered or rewritten.

The midpoint score still selects among Free and paid buckets, so interleaving is unchanged. Assignment also takes the existing per-user reward lock and cleans other stale reservations before reusing capacity, including during expiry reassignment. The existing unique live daily sequence and request key remain authoritative. A new trigger explicitly rejects modification or deletion of completed allocations. Entitlement slot counting uses the remaining budget and slots. The TypeScript reference allocator in `src/lib/subscriptions/reward-allocation.ts` uses the same formula.

For remaining budget R and remaining slots N, subtracting `ceil(R/N)` at each admission distributes exactly R over N uncapped slots. Releasing a reservation restores both its amount to R and its slot to N. Existing committed rewards are never reallocated; period/daily clamps prevent over-issuance. Live sequence uniqueness remains enforced independently of the informational bucket ordinal, whose gaps no longer determine the award.

Tests cover all five paid tiers with no, first, middle, last and multiple releases; reverse completion; same-ID retries; completed-row snapshots; concurrent release/admission; duplicate completion; partial/full usage; period caps and exhausted Free capacity.

### F4 — Medium: historical minting underreporting

Migration `202611110006_historical_diamond_mint_totals.sql` restores historical chat sources in `get_public_diamond_totals()` using the previously established precedence:

1. Eligible earning events.
2. Paid reward ledger contributions without an event for the same user/request.
3. Completed positive Free requests without either an event or paid ledger representation.

Referral commission ledger issuance and positive support-compensation gifts remain included. Calculation corrections and fraud reversals retain their prior accounting treatment. Verified completed withdrawal burns, Prediction burns and Diamond Flip burns remain unchanged. Pending and unverified withdrawals do not become burns. The migration replaces a read-only function; it does not credit wallets or rewrite transactions.

Fixtures test modern/legacy overlap, multiple paid contributions, duplicated representations, gifts, referrals and all burn sources.

### F5 — Low: misleading zero per-chat reward

Added `src/lib/subscriptions/reward-display.ts` and used it in the dashboard and full chat quota display in `src/components/App.tsx`. Active versioned rewards say “Rewards vary by eligible chat,” or “No eligible rewards remaining” when authoritative potential is zero. The budget is labelled “Remaining daily reward budget.” Legacy displays retain their actual fixed rate. The dashboard header can wrap the longer description.

No fixed paid rate is invented. Existing activation/midnight/reservation timers, visibility refresh and wallet events remain in place; no polling is added. Tests cover every tier, multiple subscriptions, Free/paid exhaustion, legacy mode and the existing activation refresh wiring. Physical browser/mobile acceptance remains outstanding.

## C. Security verification

The public mutation RPCs now require the real authenticated administrator session, not an API-supplied MFA boolean or an unqualified service-role call. PostgreSQL independently verifies its trusted JWT claims and actor role. HTTP tests model Auth signature rejection; cryptographic verification remains provided by existing Supabase Auth/PostgREST, not by a new authentication implementation.

Existing financial endpoint authorization is not weakened. Source journal RLS/grants deny client access and service writes; internal policy functions are not client-callable. Completed allocations and claimed source journal rows are immutable. Concurrency uses the existing per-user reward lock, a per-referrer settlement lock and durable uniqueness.

This validates the isolated schema and code, not a deployed Supabase configuration. Live RLS/grants, Auth integration and PostgREST behavior must still be checked in staging.

## D. Financial reconciliation

Validation is fixture-based. Production reconciliation remains **unverified**.

The database suite checks migration neutrality for existing wallet available/reserved/burned counters, a pending withdrawal, policy versions/schedules/activation, completed history and subscription snapshots. Historical referral ledger rows are retained unchanged, including the deliberately reproduced old duplicate fixture.

Expected reconciliation examples:

| Fixture | Expected result |
|---|---|
| Pro with a released high-value reservation | Full paid budget 86, plus one Free budget 7 |
| Starter + Basic + Pro | 124 diamonds and 56 slots after the isolated Free reduction |
| Free history 209 under cap 210 | At most one additional Free diamond under concurrent admission |
| Free history 210/250/300 | No additional Free diamonds; eligible paid buckets remain available |
| 100 referral source diamonds, concurrent dates | 10 commission diamonds, one source claim, one wallet claim |
| Complete Starter + Free lifecycle | 16 chat diamonds + 1 referral diamond; 6 fractional units carried |
| Mixed historical mint fixture | Minted delta 86, no wallet credit from statistics |
| Withdrawal/Prediction/Flip burn fixture | Burn delta 15; pending/unverified withdrawals excluded |

Completed allocation amounts must match both requests and eligible earning events. Chat completion failure after wallet update, settlement ledger failure and an exception after referral wallet credit are tested for full transaction rollback and safe retry.

The original duplicate-referral fixture and synthetic historical mint representations intentionally prevent a blanket claim that every fixture row forms a clean global wallet conservation dataset. Assertions reconcile the specified lifecycle and source deltas, and report historical discrepancies rather than silently removing them.

## E. Database migration report

Apply only after prerequisites, in this order:

| Migration | Main changes |
|---|---|
| `202611110003_reward_policy_mfa.sql` | Four compatible public wrappers; owner-only existing implementations and MFA bridge; execution grants |
| `202611110004_referral_settlement_sources.sql` | Source journal; event primary key; unique source key; foreign keys; batch index; RLS/grants; immutable trigger; replacement settlement function |
| `202611110005_released_reward_capacity.sql` | Replacement assignment/entitlement functions; completed-allocation immutable trigger |
| `202611110006_historical_diamond_mint_totals.sql` | Replacement totals function; retained burns/grants; PostgREST schema refresh notification |

Every migration is transactional. None inserts policy versions, changes dates/economics, updates existing financial rows, deletes history, or changes subscription records. Existing migration files were verified against their pre-task hashes.

Prerequisites include the existing versioned policy and configurable Free policy migrations, original referral schema/claim functions, admin audit foundation, and Prediction/Diamond Flip burn tables. The tests load actual relevant migration/function definitions onto explicit dependency fixtures; they do not pretend to apply every application migration or reproduce all Solana payout tables.

## F. Regression tests

Commands:

```bash
npm run test:reward-remediation
REWARD_REMEDIATION_TEST_TARGET=disposable-docker-postgres node scripts/test-reward-remediation-db.mjs
node --experimental-strip-types --test tests/reward-policy-auth.test.mjs tests/reward-display.test.mjs tests/free-reward-policy.test.mjs tests/subscription-reward-allocation.test.mjs tests/subscription-reward-migration-contract.test.mjs tests/admin-endpoint-auth.test.mjs tests/supabase-server-auth.test.mjs tests/public-diamond-totals.test.mjs tests/referral-settlement-worker.test.mjs tests/referral-claims-migration.test.mjs tests/financial-operation-guard.test.mjs tests/diamonds-wallet.test.mjs
node --experimental-strip-types --test tests/subscription-entitlements.test.mjs tests/chat-auth-failure.test.mjs tests/chat-idempotency.test.mjs tests/chat-history-authorship.test.mjs tests/referrals.test.mjs tests/admin-rbac.test.mjs tests/database-rls-coverage.test.mjs tests/financial-operation-guard.test.mjs tests/diamonds-wallet.test.mjs tests/payments-verification.test.mjs tests/membership-policy-selection.test.mjs
./node_modules/.bin/tsc --noEmit --incremental false
./node_modules/.bin/next lint --no-cache
git diff --check
sha256sum --check /tmp/reward-remediation-before/migration-hashes
```

The database runner creates only its own random PostgreSQL 16 Alpine container, with no network, ports or host mounts and temporary database storage. It does not load environment files or accept a database URL. Cleanup removes only that container in `finally`.

Results: the selected Node regression commands passed 12 and 11 test files respectively (21 distinct files after overlap); the focused npm command passed all four files. Direct runs also passed the new authorization and display/property tests. TypeScript passed. Lint passed with the existing image warning. The final PostgreSQL run passed all 14 scenario groups, including chat/referral rollback, full lifecycle reconciliation, historical subscription/history snapshots, concurrent policy publication, audit-insertion rollback, source-journal uniqueness and the read-only preflight SQL.

The first database attempt found a bigint/integer mismatch in the remaining-slot call; an explicit bounded integer cast corrected it. These are development failures, not hidden passing results.

## G. Remaining risks

- Live financial data was not read; existing duplicate commissions and historical underreporting must be reviewed using `docs/sql/reward_remediation_preflight.sql`. No automatic reversal or backfill is included.
- Existing incomplete historical settlement batches require operator review; newly generated batches are atomic and retry-safe.
- Real Supabase Auth/PostgREST integration, complete production-schema staging migration, physical mobile/browser walkthrough and an actual wall-clock midnight transition remain deployment gates. The local clock transition uses isolated fixture timestamps.
- Application-captured completion time and database midnight behavior retain the previous contract; this remediation does not redesign scheduling or completion timestamps.
- The PostgreSQL suite uses dependency fixtures for unrelated account restrictions and treasury/game tables; their full integrations are not certified here.
- Lint retains the pre-existing `ManagementPage.tsx:260` image warning.

## H. Production readiness

**READY FOR STAGING.** Production approval still requires full-schema Supabase integration, live read-only reconciliation and browser/mobile acceptance. No production deployment or activation authorization is implied by this report.

## I. Safe deployment order — instructions only

1. Review this diff and the four new migrations. Confirm the target, prerequisite migration state, existing policies and dates without changing them. Do not push all unrelated pending repository migrations automatically.
2. Apply and verify the complete migration sequence in an isolated staging Supabase project. Run the read-only preflight diagnostics; send historical anomalies for administrator review.
3. Before the production migration window, pause referral settlement invocations, including manual backfills, and let existing transactions drain. Old and new settlement function bodies must not overlap during replacement. Freeze administrator economic mutations during the migration/app transition.
4. After explicit deployment approval, apply the four reviewed additive migrations in numeric order. Wait for PostgREST schema refresh. Preserve active/scheduled policy values and dates.
5. Deploy the application code. Verify the actual MFA administrator token succeeds and AAL1/ordinary/moderator/service bypass attempts fail. Old service-only policy callers fail closed after the database migration until updated.
6. Verify read-only accounting, successful controlled staging lifecycle tests, mobile display and activation refresh. Resume settlement scheduling with the new function after confirming no old invocation remains.
7. Independently approve any future Free policy publication or activation. Deployment itself must not publish `7/7/210` or select an activation date.
