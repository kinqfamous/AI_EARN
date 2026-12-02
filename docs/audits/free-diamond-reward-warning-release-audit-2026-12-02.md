# AI EARN Free Diamond reward warning release audit

**2 December 2026 · Independent source review and local regression checks · NOT READY FOR PRODUCTION**

## A. Overall release verdict

**NOT READY FOR PRODUCTION.** The application-level behavior and regression suite pass locally, but the database migrations have not been executed against PostgreSQL, the complete migration chain and production schema remain unverified, and the screenshot account’s eligibility cannot be checked without production-side data. No production access, migration, deployment, or record change was made.

## B. Root cause verification

The rolling Free reward cap and daily chat allowance are separate limits. The authoritative entitlement RPC reports `freeRollingCapReached` and `freeNextEligibleAt`; `FreeRewardNotice` displays the warning while daily chat availability is presented independently. The chat admission RPC uses the configured daily chat allowance and can reserve a chat even when no Free reward bucket remains. A completed chat without an eligible reward is recorded with zero Diamonds.

The warning in the supplied screenshot is consistent with genuine rolling-window exhaustion. The UI does not independently infer exhaustion or persist the warning. A screenshot alone cannot prove the account’s database state; that requires the entitlement response and underlying aggregate reward records for that account.

The fix also addressed two independent defects found during review: reward exhaustion was incorrectly able to act as a chat-access restriction in the client flow, and expired `reserved` chat requests could remain counted in authoritative daily usage after a failed release. The first is addressed by basing remaining chats and upgrade prompts on daily chat usage. The second is addressed by migration `202612010002`, which recalculates daily usage from completed requests and reservations younger than two minutes.

## C. Code review

Reviewed the full tracked diff and the new/untracked files in the shared working tree. The relevant reward/chat work includes:

- `src/app/api/chat/route.ts`: maps the reservation RPC's `limit_reached` state to HTTP 429; verified session identity is passed to service-side operations, and completion/release paths remain server-owned.
- `src/components/App.tsx`: derives remaining chats from daily usage and limit; renders the monthly reward notice only from authoritative entitlement state; gates the root and premium notice until the current user's entitlement snapshot is loaded; keeps the chat daily warning independent.
- `src/components/FreeChatUpgradePrompt.tsx` and `src/lib/subscriptions/free-chat-upgrade.ts`: remove the duplicate rolling-cap upgrade card; only daily exhaustion blocks chat and presents the daily prompt.
- `supabase/migrations/202612010001_chat_allowance_independent_of_reward_capacity.sql`: serializes same-user reservations, cleans up stale reservations before checking quota, allows zero-reward chats when reward capacity is exhausted, returns `limit_reached` as a normal result so cleanup commits, and restricts the SECURITY DEFINER RPC to `service_role`.
- `supabase/migrations/202612010002_ignore_expired_chat_reservations_in_entitlements.sql`: wraps the prior entitlement RPC, preserves its other JSON fields, excludes reservations older than two minutes from `dailyChats`, uses a fixed `pg_catalog,public` search path, revokes broad execution and grants only `service_role`.
- `supabase/migrations/202611110005_released_reward_capacity.sql`: reviewed as the current rolling reward capacity implementation, including reservation-aware bucket usage and next-eligibility calculation.
- Tests and harness: `tests/free-chat-upgrade.browser.mjs`, `tests/free-chat-upgrade.test.mjs`, `tests/subscription-entitlements.test.mjs`, `tests/subscription-reward-migration-contract.test.mjs`, `tests/chat-idempotency.test.mjs`, `tests/chat-allowance-policy.test.mjs`, and `scripts/test-free-reward-policy-db.mjs`.

The repository search found the warning rendered in `App.tsx` on the dashboard, root, and premium pages; the Full Chat page does not show this monthly notice. `free-chat-upgrade.ts` is the single client-side daily restriction decision. The reward eligibility calculation is in the SQL RPCs, not duplicated in the browser. Earlier policy migration `202611110002` contains a prior version of the entitlement calculation; `202611110005` replaces it with the released-capacity implementation. This ordered migration history needs runtime replay to confirm the final installed definition and dependencies.

The checkout also contains unrelated pre-existing dirty work (admin active-user monitoring and admin operations center changes, among others). This audit did not alter or revert those files. The working tree is shared and dirty, so review the audit-related paths separately when preparing a commit.

## D. Backend and database validation

Source review indicates that completed eligible Free rewards and active Free reward allocations contribute to the rolling 30-day cap. Zero-Diamond chats do not contribute because they settle with zero reward and `free_reward=false`; released allocations are excluded; stale reservations older than two minutes are not treated as live capacity. UTC is used for daily usage and reset boundaries. The next eligibility estimate is computed from completed reward event expiry times; if outstanding reservations alone exhaust the cap, the backend does not promise a predictable eligibility timestamp. The calculation retains an event at exactly 30 days and releases it just after the exclusive boundary.

The reservation function serializes a user's reservation operations with an advisory transaction lock and locks the request row. Chat reward completion is handled by the existing database completion function and duplicate settlement is guarded by request/allocation status and uniqueness constraints. API failure paths attempt to release an uncompleted reservation. These are source-level conclusions; rollback, trigger, permissions, and concurrency behavior have not been exercised in PostgreSQL in this environment.

The SQL harness was extended to apply the reward-capacity migration followed by migrations `202612010001` and `202612010002`, and to cover stale cleanup at quota, zero-Diamond completion, rolling-cap recovery and its exact boundary, and daily-limit independence. It does **not** replay the complete repository migration history or the later Crown-bonus migration, so even a successful harness run would not alone establish full production schema compatibility.

PostgreSQL runtime validation did not run. The configured attempt failed to spawn `psql` in the restricted test environment (`EPERM`); prior environment inspection found no local server binaries or listening PostgreSQL server, and Docker was unavailable. The harness's disposable socket `/tmp/free-policy-pg/.s.PGSQL.55479` is absent. No SQL runtime result is claimed.

Production Supabase is not connected for read-only inspection. Needed before deployment: migration history/version table; PostgreSQL version; definitions, owners, grants, and dependencies for the replaced RPCs and called functions; relevant table/column/index/constraint definitions; and confirmation of current schema state. To diagnose the screenshot without exposing personal data, obtain server-side aggregates for the applicable Free cap, completed Free reward totals grouped by completion time and source, live reservation count/amount/age, and the entitlement fields `freeRemainingThirtyDayCapacity`, `freeRollingCapReached`, `freeNextEligibleAt`, `dailyChats`, and `dailyChatLimit`. Do not share credentials or raw user rows.

## E. Warning behavior

The Playwright fixture suite confirms that a backend-confirmed exhausted Free reward cap keeps the warning visible across reload while daily chats remain; the warning disappears after the backend response reports restored eligibility; and daily exhaustion produces the daily restriction independently. It also confirms the warning is withheld while a premium-page entitlement refresh is pending, then reflects the refreshed state. The chat page shows remaining daily chats and the zero-reward state without rendering the dashboard monthly warning.

The suite validates front-end behavior against API fixtures. It does not prove that production data for a particular user is correct. Eligibility restoration is refreshed on chat completion, focus/visibility/online events, and backend-provided validity deadlines; no arbitrary timer or hard-coded eligibility condition was added.

## F. Test results

All checks below were executed after the final UI changes unless otherwise stated:

| Check | Result | Coverage / limitation |
|---|---|---|
| `npm run lint` | PASS | ESLint; no warnings or errors. |
| `npm run typecheck` | PASS | TypeScript `tsc --noEmit`. |
| `npm run build` | PASS | Optimized Next.js production build. |
| `npm run test:free-policy` | PASS, 1 suite | Free reward policy behavior. |
| `npm run test:subscriptions` | PASS, 14 tests | Subscription limits, expiry, paid plans and fallback. |
| `npm run test:subscription-allocation` | PASS, 5 tests | Bucket scheduling and caps. |
| `npm run test:subscription-migration-contract` | PASS, 9 tests | Migration structure, grants and stale-reservation contract; static contract checks, not SQL execution. |
| `npm run test:chat-idempotency` | PASS, 1 suite | Idempotent chat completion/request handling. |
| `npm run test:free-chat-upgrade` | PASS, 1 suite | Client entitlement validation and daily prompt decisions. |
| `npm run test:chat` | PASS, 5 tests | Chat history and local daily usage helpers. |
| Playwright `tests/free-chat-upgrade.browser.mjs` | PASS, 46/46 | Desktop and mobile layouts, refresh, exhaustion/recovery, daily-vs-monthly limits, zero-Diamond chat and stale entitlement behavior; local production-mode server with API fixtures. |
| `FREE_POLICY_TEST_TARGET=disposable-local-postgres npm run test:free-policy-db` | NOT RUN | Could not spawn `psql` (`EPERM`); no server/socket available. |
| `git diff --check` | PASS | No whitespace errors at audit time. |

The Playwright executable and browser libraries were provisioned under `/tmp` for this run; no test dependency was added to the project. A browser test run does not substitute for database integration testing.

## G. Security and data integrity

The reviewed routes derive the user identity from the authenticated server session; browser-provided eligibility is not authoritative. Reward reservation and entitlement RPCs require `service_role`, revoke public/anonymous/authenticated execution, and use a fixed search path. The new entitlement wrapper delegates reward fields to the prior RPC and replaces only `dailyChats`. Reservation mutations are transaction-scoped and serialized per user; duplicate completions are separately guarded.

Source review found no change to subscription prices, subscription lifecycle, Diamond balances, mint/burn paths, withdrawals, referral rewards, game/staking rewards, user records, or chat history in the relevant fix. Migrations update function definitions and runtime reservation/allocation status only. Because the SQL has not run against the actual predecessor schema, constraints, ownership and effective grants remain unverified. Do not treat these source-level checks as a database security certification.

## H. Remaining blockers

1. Execute the full migration chain through the target migrations in a disposable PostgreSQL environment matching the production PostgreSQL major version, including the later Crown-related schema/functions.
2. Runtime-test SQL execution, signature resolution, ownership/grants, SECURITY DEFINER/search_path, cleanup commit behavior, zero-Diamond completion, reward exhaustion, same-user concurrency, failed AI reservation release, rollback and commit semantics.
3. Compare the production migration history and catalog definitions to the expected predecessor schema using read-only access; do not run this migration against production during the audit.
4. Confirm the screenshot account's current entitlement result using private production-side diagnostics. The account may continue to see this warning if its Free rolling reward cap is truly exhausted; that is intended behavior.

## I. Deployment recommendation

Do not deploy until the blockers above are cleared and the migration SQL has been reviewed against production's actual migration history. Once approved, use this sequence:

1. Take/verify the normal database backup and record the current migration version and function definitions.
2. Apply `202612010001_chat_allowance_independent_of_reward_capacity.sql` after its exact preceding migrations. Verify its RPC signature, dependencies, owner, grants and basic daily-limit/zero-reward behavior.
3. Apply `202612010002_ignore_expired_chat_reservations_in_entitlements.sql`. Verify the delegated result preserves reward/paid/Crown fields and that the `dailyChats` count excludes stale reservations.
4. Deploy the matching application code, then inspect entitlement and chat API error rates and aggregate daily usage/reward outcomes. Do not use raw account data in public logs.

Rollback must be rehearsed on the same disposable schema first. Migration `202612010002` renames the former RPC and installs a wrapper; reverting requires restoring the former function name and its intended `service_role` grant, after checking dependencies. Migration `202612010001` replaces reservation behavior; reverting it restores the prior daily-versus-reward coupling and can block chats for users whose reward bucket is exhausted. Do not blindly drop tables or delete reward/allocation history. No balance or payment rollback is called for because these migrations are not intended to alter those records.

## J. Final approval

I would **not approve production deployment yet**. The frontend warning is now driven by current backend entitlement state, remains visible for genuine monthly Free reward exhaustion, and clears when eligibility returns. Local application checks passed. The key release evidence still missing is execution of the complete SQL chain and a read-only compatibility check against production's schema; neither can be inferred from static tests or browser fixtures.
