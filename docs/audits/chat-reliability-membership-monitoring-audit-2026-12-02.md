# Production chat reliability and membership reward monitoring audit

**2 December 2026 · Read-only production review and local implementation · Not deployed**

## Executive summary

Production policy rows confirm rolling 30-day Diamond caps for every membership tier. The current chat reservation function separates daily chat allowance from reward assignment, and completion can record a successful chat with zero Diamonds. The current production request history already contains zero-Diamond completions, including chats from a Free user whose reward capacity was exhausted.

The requested production error review could not be completed because authorized application-host runtime logs were unavailable. Supabase production records do not contain Gemini or API error reasons. Consequently, this audit cannot identify how many people experienced false chat restrictions, reservation errors, provider failures, or settlement failures. **An unverified error count is not evidence that the count is zero.**

I added a privacy-safe event path and a Chat Reliability page inside the existing Admin → Operations Center. It records valid authenticated chat request outcomes, calculates capacity from current policy and entitlement records, and flags requests where daily allowance remained but reward capacity was exhausted and reservation or AI failed. It excludes legitimate daily-limit rejections from failure totals. These additions require a new migration and application release; neither was deployed.

**Release decision: not ready to deploy.** Application checks pass, but the new PostgreSQL migration could not be executed against a disposable database in this environment. Do not apply it to production until that runtime validation passes.

## 1. Production chat reliability findings

The live Supabase policy rows were checked read-only on 2 December 2026. Each paid policy was enabled and effective from `2026-11-13 00:00 UTC`.

| Membership | Daily chats | Daily Diamond budget | Rolling 30-day cap |
|---|---:|---:|---:|
| Free | 7 | 7 | 210 |
| Starter | 9 | 9 | 270 |
| Basic | 11 | 22 | 660 |
| Pro | 29 | 86 | 2,580 |
| Business | 78 | 310 | 9,300 |
| Elite | 132 | 660 | 19,800 |

The production `POST /api/chat` lifecycle is:

1. Verify the session and account restrictions, validate the request and UTC date, and check optional prompt-library authorization.
2. Call `reserve_eligible_chat_request`. Its current implementation serializes requests per user, cleans stale reservations, checks the daily allowance, and then attempts reward assignment. Reward assignment can return no bucket without rejecting a chat that still has a daily slot.
3. Save the pending user message, call Gemini with a 30-second route timeout and bounded retry wrapper, and stream the reply.
4. Call `complete_eligible_chat_reward`. When no reward allocation exists, the installed completion function can record the chat with zero Diamonds. If generation fails, the route attempts to release the reservation.
5. Save the completed conversation and assistant message. A history write failure can occur after reward settlement and is surfaced separately.

Daily exhaustion is a policy rejection (`DAILY_CHAT_LIMIT`). Reward exhaustion is not meant to be one. I found legacy catch branches that treated the old reservation errors `Free rolling reward cap reached` and `Reward capacity exhausted` as HTTP 429 chat restrictions. The route now maps those legacy errors to a temporary reservation-service error (`CHAT_RESERVATION_UNAVAILABLE`) and records the case as a potential technical defect when the entitlement snapshot shows daily capacity remaining and zero rolling reward capacity. It does not bypass the reservation or daily-limit check.

Other inspected failure points include session verification, account restriction/maintenance, request validation and day rollover, prompt launch validation, database/RPC availability, initial/final chat-history writes, Gemini configuration and HTTP/network/timeout/empty-stream failures, reward completion, and reservation release. Failed settlement and failed release remain distinguishable in the new event schema. API behavior is covered by local fixture tests; production incident frequency remains unknown without runtime logs.

## 2. Production application-host errors

No application-host error log source was available in this session:

- The installed Supabase CLI has no `logs` command. Supabase SQL tables contain successful/security events, not API or Gemini exception records.
- The Vercel CLI, linked Vercel project, Vercel credentials, and a hosting-log connector were unavailable.
- Production `chat_reward_requests` and allocation rows do not store API error codes or AI-provider failure reasons.

Therefore, I did **not** claim to inspect production error logs and cannot report actual counts for `DAILY_CHAT_LIMIT`, legacy reward-cap errors, reservation/release RPC errors, AI failures, timeouts, or settlement failures. The earlier entitlement query found valid zero-Diamond completions, but successful rows cannot establish an application-wide failure rate.

To finish the historic incident review, provide authorized read-only access to the actual production host's request/runtime logs for `/api/chat`, searchable by UTC time range, HTTP status, `X-Correlation-ID`, and sanitized error category. Keep provider keys, authorization headers, request bodies, and chat contents redacted.

## 3. Paid membership exhaustion findings

Production currently had one active paid Starter subscription and no active Basic, Pro, Business, or Elite subscribers in the prior membership snapshot. The Starter bucket was checked independently using `subscription_reward_buckets` and `get_authoritative_chat_entitlements`: cap 270, 36 earned, 0 reserved, and 234 remaining. No active paid account was exhausted. The four tiers with no active members have configuration evidence only; they have no live user buckets to inspect.

This limitation is why the local test suite now has separate exhausted-bucket fixtures for Starter, Basic, Pro, Business, and Elite, plus Free. These fixtures verify the chat API accepts an available daily slot and settles zero Diamonds when rolling reward capacity is zero, while still rejecting a request at the daily limit. Expiration and stacked-subscription fixtures cover active-window filtering and aggregation. They exercise the application contract and policy model; **they are not PostgreSQL execution tests of the production functions**.

No real production user was changed to create an exhaustion scenario. No account-level evidence can establish whether production users were falsely restricted by the legacy branch before this route change. Production records do show successful zero-Diamond completions, including seven in the last 30 days for one currently Free-exhausted account.

## 4. Monitoring implementation

The monitoring page is integrated into the existing Operations Center at `Chat reliability`; it does not create a separate dashboard. Its staff-only endpoint uses the existing management authorization and production-reporting gate. It supports membership filtering and UTC date ranges up to 90 days and does not poll automatically.

The new event table stores a request correlation ID, chat request ID, HMAC-derived 24-character account reference, membership tier, daily usage/limit, rolling capacity, reservation and release outcomes, AI outcome, settlement outcome, error category, phase, and duration. The HMAC uses the server service-role key as a secret; raw user IDs are not stored in the event table. Conversation text, username, email, IP address, authentication tokens, and provider keys are not logged. Event writes are best effort and bounded by a short timeout so monitoring failures do not reject a chat.

The snapshot RPC calculates membership capacity from `membership_reward_policy_eligible_versions` and `subscription_reward_buckets`; it compares active-subscription classification with `get_authoritative_chat_entitlements`, and compares per-subscription caps/capacity with the paid bucket result. It reports:

- Current membership counts; reward buckets; users approaching or exhausted; remaining rolling capacity by membership.
- Successful and failed settlements, zero-Diamond successes, reservation failures, AI failures, settlement failures, and categorized errors.
- Daily-limit rejections as a separate expected outcome, excluded from failure totals.
- Multiple active plans, Free-fallback classification mismatches, and paid reward-bucket entitlement mismatches.
- An anonymized list of potential access defects where daily allowance remained, rolling capacity was zero, and reservation or AI failed.
- Eligibility restoration observed on instrumented requests. This is not a full historical cohort: accounts are observed when they make a request.

The reservation RPC response will supply monitoring context after the migration is applied. This avoids an extra entitlement query on normal chats. An additional authoritative entitlement read runs only after a reservation error so the monitor can tell a genuine daily-limit rejection from a potential access defect.

### Alerting and email

The Operations Center presents dashboard alerts, but does not send email or user notifications. Thresholds currently shown are: any recent potential access defect; any recent settlement failure; three reservation failures in 15 minutes; five valid failed requests in 15 minutes; any entitlement mismatch; and 25 zero-Diamond chats in 15 minutes for review. The zero-Diamond threshold is a review signal, not a failure classification.

The project has email campaign/outbox infrastructure and admin in-app notification functions, but no configured operational-alert recipients, alert deduplication policy, or event-to-email delivery path. The broadcast notification endpoint is not an appropriate incident-alert mechanism. I recommend adding deduplicated operator digests only after a recipient/on-call policy is defined; no notifications were sent during this work.

## 5. Verification

Passed locally:

- `npm run lint`
- `npm run typecheck`
- `npm run build` (production build completed, including `/api/admin/operations/chat-reliability`)
- `npm run test:chat` (5 tests)
- `npm run test:chat-idempotency`
- `npm run test:chat-history`
- `npm run test:chat-client` (6 tests)
- `npm run test:subscriptions` (14 tests)
- `npm run test:subscription-allocation` (5 tests)
- `npm run test:subscription-migration-contract` (9 tests)
- `npm run test:free-policy`
- `npm run test:reward-remediation`
- Admin endpoint and operations contracts, chat reliability API authorization/date filters, chat API reliability instrumentation, and six-tier exhaustion fixtures
- Playwright Chromium Operations Center checks against local API fixtures at 1365 px desktop and 390 px mobile
- `git diff --check`

### PostgreSQL integration limitation

Disposable PostgreSQL runtime validation was not possible. `psql` is installed, but no PostgreSQL server or `initdb`/`pg_ctl` binaries are present. `pg_isready` found no local server. Docker Desktop's command could not connect to its engine. Downloading PostgreSQL server packages failed because package-host DNS/network access was unavailable. No migration SQL was executed against production, and this report does not claim SQL runtime validation.

The new migration defines privileged RPCs and replaces the reservation function to add monitoring context. Static checks and application tests cannot prove the migration compiles or preserves transaction and lock behavior in PostgreSQL. A safe disposable PostgreSQL/Supabase environment is a release prerequisite.

## 6. Migration and deployment requirements

New migration: `supabase/migrations/202612020001_chat_reliability_monitoring.sql`.

Required sequence after validation:

1. Verify production migration history still includes `202612010001_chat_allowance_independent_of_reward_capacity` and `202612010002_ignore_expired_chat_reservations_in_entitlements`.
2. Apply `202612020001_chat_reliability_monitoring.sql` to a disposable PostgreSQL database with the full preceding schema. Verify function execution grants, SECURITY DEFINER/search paths, RLS behavior, event upserts, all six policy buckets, zero-Diamond completion, daily rejection, concurrency, and rollback/commit behavior.
3. Review and approve the exact migration SQL and deployment window. No production migration has been applied in this audit.
4. Apply the migration in production, then deploy the application and Operations Center assets. Confirm staff-only access and that monitoring-write errors fail open.
5. After deployment, run controlled non-production exhaustion scenarios for all six tiers and verify dashboard aggregation before relying on alerts.

No migration rollback procedure is asserted here until the DDL has passed disposable PostgreSQL validation. Do not deploy this migration based only on this audit.

## 7. Remaining risks and recommendation

- Historic affected-user count is unknown without application-host logs; no production requests were reclassified or changed.
- Monitoring events begin only after the migration and application release. Restored eligibility is observed on future requests, not reconstructed for inactive users.
- Auth failures before an account is verified and malformed requests before a valid chat request ID are outside the durable account-correlated event table.
- Structured monitoring is best effort; a DB/RPC outage can make events unavailable, although chat behavior remains fail-open.
- Email/on-call alert delivery and operational deduplication remain recommendations, not implemented behavior.
- Paid-tier exhaustion tests are fixture-based until the migration runs in disposable PostgreSQL; production has no active exhausted paid account to test.

**Recommendation: do not deploy yet.** Complete PostgreSQL runtime validation first, then review the migration and app change together. No production records, balances, subscriptions, chat history, settings, or notifications were modified.
