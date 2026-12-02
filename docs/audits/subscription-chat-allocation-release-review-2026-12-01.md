# AI EARN subscription/chat allocation release review

**1 December 2026 · Independent local code review and browser verification · Production deployment not approved**

## A. Overall verdict

**NOT READY FOR PRODUCTION.** Browser and application checks now pass, but the complete migration chain has not been executed in PostgreSQL and production schema compatibility cannot be inspected without a read-only database connection. Do not apply the migration based on this review alone.

## B. Code review findings

### Corrected during this review

- **Low — chat-limit copy was inaccurate.** `src/components/App.tsx` still said eligible reward capacity had been used when the daily chat limit was reached, and the Free prompt called all quota slots "reward chats." Updated the notice and prompt to distinguish chat access from eligible Diamond rewards.
- **Low — browser expectations described the old lockout.** `tests/free-chat-upgrade.browser.mjs` expected a rolling reward-cap upgrade card and simulated a reward-cap error as a quota rejection. Updated these expectations to reflect daily chat access and reserve quota-rejection coverage for `DAILY_CHAT_LIMIT`.
- **Medium — daily-limit exception rolled back stale-reservation recovery.** The new RPC initially cleaned stale reservations and then raised when the user was at their limit. PostgreSQL would roll back the cleanup with that exception. It now returns `state: "limit_reached"`, allowing cleanup to commit; `POST /api/chat` translates that state to the existing `429 DAILY_CHAT_LIMIT` response without calling Gemini.
- **Medium — expired reservations inflated daily usage.** The prior entitlement RPC counted every `reserved` chat request even after the two-minute reservation lifetime. A failed release could leave the dashboard's daily usage inflated. Added `202612010002_ignore_expired_chat_reservations_in_entitlements.sql`, which preserves the existing entitlement response and replaces `dailyChats` with completed requests plus current reservations only.

### Remaining release limitations

- **High — SQL has only static validation.** The migration references tables, views and functions supplied by earlier policy migrations. The repository’s offline contract test checks SQL text and function shape, not PostgreSQL execution. The local free-policy DB harness failed to spawn `psql` (`EPERM`); its required `/tmp/free-policy-pg` server is absent, and Docker cannot connect to a daemon. Production schema compatibility therefore remains unverified.
- **High — production state is unavailable.** I did not inspect `supabase_migrations`, production RPC definitions, production roles/grants, scheduler execution history, or affected-user data. The migration cannot be called production-ready until these are checked.
- The rolling reward warning is not cleared by the chat-access migration. It remains controlled by `freeRollingCapReached`, which is computed from rolling Free reward capacity. That warning can be correct while daily chats remain available. The specific account's completed reward rows are unavailable, so its cap state cannot be independently confirmed.

No new issue was found in the TypeScript allowance calculation, paid-window filtering, repeated request handling, or the existing completion path. Existing code already releases both the chat reservation and reserved reward allocation on AI failure; successful completion without an allocation records zero Diamonds and increments daily usage. Per-user transaction advisory locking serializes distinct concurrent reservations, and the unique request/allocation keys plus completed-state checks prevent repeat credit for the same request.

## C. Migration review

`202612010001_chat_allowance_independent_of_reward_capacity.sql` uses the existing RPC signature `public.reserve_eligible_chat_request(uuid,uuid,date)`, retains the service-role check, `SECURITY DEFINER`, fixed search path, per-user advisory lock, idempotent completion response, UTC day check, stale-reservation cleanup, and explicit service-role-only grant. `CREATE OR REPLACE`, `REVOKE`, and `GRANT` make rerunning the function definition safe. It does not update balances, counters, subscription dates, payment records, or reward history. It adds no table scan beyond the existing per-user/day request count; the underlying request table has a user/date/created-time index in the earlier migration.

`202612010002_ignore_expired_chat_reservations_in_entitlements.sql` renames the current `get_authoritative_chat_entitlements(uuid)` implementation and installs a service-role-only security-definer wrapper. The wrapper delegates to the previous implementation, preserving Free rolling eligibility, paid buckets, and Crown bonus fields. It replaces only `dailyChats`, excluding reservations at least two minutes old, uses the backend's `dailyResetAt`, and notifies PostgREST to reload its schema cache. It changes no user records.

The migration is ordered after the current repository migrations and depends on the reward-policy schema and `assign_subscription_reward_bucket` installed earlier. A missing bucket is intentionally non-fatal; reservation remains authoritative for chat access and the existing settlement routine completes the chat with zero reward. The policy’s daily chat limit remains the backend cap, so skipping a reward allocation does not provide extra chats.

These are source-level findings only. Production schema state, database owner, exact deployed grants, dependency validity, lock behavior under production load, and successful execution on the deployed PostgreSQL version have not been verified. Migration is **not approved for production execution** yet.

## D. Test results

- **Passed:** `npm run lint` (no ESLint warnings or errors).
- **Passed:** `npm run build` (Next.js production build compiled and generated routes successfully after the final UI copy changes).
- **Passed:** `npm run typecheck` (rerun sequentially after the build; the first concurrent typecheck attempt overlapped Next.js build output generation and reported missing `.next/types` files).
- **Passed:** `npm run test:reward-remediation` (4 test files, including reward policy, reward display, authorization and allocation).
- **Passed sequentially:** `npm run lint`, `npm run typecheck`, and `npm run build`.
- **Passed:** `npm run test:subscriptions` (14 tests, including day 29, exact expiration and post-expiry restart); `npm run test:subscription-allocation` (5); `npm run test:subscription-migration-contract` (8); `npm run test:chat` (5); `npm run test:chat-idempotency` (1 mocked API test covering zero-Diamond completion, pre-generation quota denial and replay rejection); `npm run test:free-policy`; and the four-file allowance/entitlement/allocation/migration-contract test run (4 files).
- **Passed in a real headless Chromium browser:** `tests/free-chat-upgrade.browser.mjs` (45/45 scenarios) against the local production-mode Next server at loopback, with application APIs intercepted by fixtures. Coverage includes warning persistence while daily chats remain, warning removal after refreshed eligibility returns, distinct daily-limit UI, zero-Diamond success, desktop/mobile, refresh/reload/stale-session, and recovery. The first run exposed a test locator mismatch for the daily-limit card; after correcting it to match the rendered UI, the complete rerun passed. Playwright was loaded from a disposable `/tmp` extraction of the cached package; no repository dependency or lockfile was changed.
- **Not passed / blocked:** PostgreSQL integration. The guarded `FREE_POLICY_TEST_TARGET=disposable-local-postgres npm run test:free-policy-db` reached its configured disposable socket, but `/tmp/free-policy-pg/.s.PGSQL.55479` has no server. This image has the `psql` client only (`postgres`, `initdb`, and `pg_ctl` are absent); `127.0.0.1:5432` has no listener, and Docker cannot connect to its daemon. The harness now includes source migrations and scenarios for the new behavior, but no SQL runtime result is claimed.
- **Not run:** Production schema inspection. `.env.local` has Supabase HTTP API URL and API keys, including a service-role key, but no Postgres URI/`DATABASE_URL`/`SUPABASE_DB_URL` and no read-only database role. Service-role API credentials were not used to inspect production.
- **Passed:** final `git diff --check`.

The existing SQL suite encodes pre-fix lockout behavior and was not altered or represented as passing under the new migration. A disposable PostgreSQL run must apply the entire repository chain from its actual prerequisite schema and assert correct RPC execution, function security/grants/signatures, cleanup commit behavior, zero-Diamond success, reward exhaustion, per-user concurrency, AI-failure release, idempotency, and rollback/commit semantics.

## E. Security and performance

- Requests still authenticate in `/api/chat`, then reserve through the service-role RPC. The migration refuses calls without the `service_role` JWT role and does not expose the RPC to `anon` or `authenticated`.
- A per-user advisory transaction lock serializes quota checks, preventing parallel requests from exceeding the daily limit across tabs/devices. This can serialize a user’s own requests by design; no cross-user lock is introduced.
- The current-day request count is per user/date and indexed by the established schema. Production query plans and lock contention were not measured.
- Failed provider requests run the existing release RPC in `finally`; the release function releases both the request and any reserved reward allocation. A settled request remains immutable for retry purposes.
- Remaining tests should exercise a reward bucket being exhausted by concurrent distinct request IDs and a delayed/failed AI request against PostgreSQL, not only mocked API behavior.

## F. Remaining uncertainties

- Whether the production migration history is at the expected version and has all dependencies/grants.
- Whether the deployed PostgreSQL version, function owners, exact RPC definitions, relevant table constraints/indexes, role grants, and dependent functions match this repository's preceding migrations.
- Whether the revised migration executes correctly across reservation cleanup, reward exhaustion, same-user concurrent calls, AI failure/release, and transaction rollback/commit. No disposable PostgreSQL server was available to test these behaviors.
- Whether production function owner/permissions and Supabase PostgREST schema cache have the expected state after migration.
- Whether the observed one-chat/four-day user cases match this root cause or also involve account restrictions, provider outages, or other production failures.
- Desktop/mobile rendering, live cross-device concurrency, database timeouts, and settlement recovery remain unverified here.
- Exact production scheduler outcomes and account-specific data were not accessed.

## G. Deployment sequence and rollback

1. In a disposable PostgreSQL/Supabase environment, apply the full migration chain in timestamp order from the project's documented baseline through `202612010002_ignore_expired_chat_reservations_in_entitlements.sql`. Confirm every migration succeeds; inspect exact signatures, `pg_get_functiondef`, owner, `SECURITY DEFINER`, fixed `search_path`, execute privileges, and dependent objects. Exercise daily-limit stale-reservation cleanup with a committed return; zero-Diamond completion; exhausted and available rewards; same-user parallel reservation IDs; AI failure followed by release and retry; idempotent completion; and explicit rollback/commit behavior.
2. Obtain a dedicated read-only production PostgreSQL connection and inspect only schema/catalog metadata: migration ledger, PostgreSQL version, function signatures/bodies/owners/grants, relevant tables/constraints/indexes, and dependencies of replaced RPCs. Compare with the tested chain. Do not query user rows, modify production, or run the migration.
3. Coordinate a release only after those validations pass. Deploy the application code first so the API understands the new `limit_reached` RPC state; its existing error mapping remains compatible with the old function during the short transition. Apply the migration immediately afterward. Do not leave the two versions separated by a long rollout window.
4. Confirm the migration ledger, function body, grants, and PostgREST schema cache. Do not alter user rows.
5. Run privacy-safe synthetic-account checks: configured daily allowance remains available at zero reward capacity; the next chat after the allowance is exhausted is rejected; zero-Diamond chats do not change wallet balances; available reward buckets still credit exactly once; failure releases quota and reward reservation; expiry falls back at the exact database timestamp.
6. Monitor `/api/chat` reservation failures and settlement errors, aggregate by reason without user identifiers, compare daily accepted/zero-reward counts, and verify no duplicate ledger or wallet changes.

The migration is a database function replacement, so reverting only application code will not restore the old database function. Rollback requires a separately reviewed forward migration restoring the exact pre-change `reserve_eligible_chat_request(uuid,uuid,date)` definition captured from the target database before deployment. Restore the application version that matches that RPC only after the database function is restored and verified. Do not edit balances, counters, subscription dates, payment records, or chat histories. A rollback reintroduces the known reward-cap lockout; prefer fixing forward unless a severe correctness/security failure requires disabling chat.

## H. Final confirmation

I would **not approve production deployment yet**. Local application checks and the 45-scenario browser suite passed, but this does not validate SQL runtime behavior. Required blockers are PostgreSQL execution against the full prerequisite migration chain and a read-only production compatibility review. No production connection was made, no migration was deployed, and no production records were modified.

### Exact access needed to finish production compatibility review

Provide a securely delivered, read-only Postgres connection (host, port, database, TLS settings, and a dedicated role credential) for the production Supabase project, or have an operator run the catalog queries and return their schema-only results. The role needs `CONNECT` and read access to the Supabase migration ledger plus `pg_catalog` metadata sufficient for `pg_get_functiondef`, `pg_proc`/`pg_namespace`, `pg_roles`, `pg_class`, `pg_constraint`, `pg_indexes`, and dependency catalog views. It must not have write privileges. Required results are migration versions; PostgreSQL version; definitions/signatures/owners/security/search paths/grants of reserve, completion, release, allocation, and dependent RPCs; and definitions/constraints/indexes for the request, reward allocation, daily usage, subscription, and ledger tables those functions use. No user rows or secrets are needed.
