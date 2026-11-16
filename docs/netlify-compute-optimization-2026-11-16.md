# AI EARN — Netlify compute optimization and performance remediation

Audit date: **2026-11-16**, Africa/Lagos. Work performed on `main`, baseline HEAD `5b31df50794edec1a91a16462ffd5d9be187d1fc`. Existing modified and untracked work, including campaigns, roadmap, treasury and earlier Earn More optimization, was preserved. No commits, pushes, merges, Netlify deployments, remote migrations, production configuration changes, wallet operations or real email sends were performed.

## A. Executive Summary

**The confirmed email failure is an upstream configuration defect.** Production's public application bundle points at the inspected linked Supabase project. Its deployed `send-emails` function is **version 6**, active, with gateway JWT verification disabled as intended. Its source requires an Edge Function secret named `NEXT_PUBLIC_APP_URL`; metadata inspection found that key absent while the other required keys were present. Netlify build variables do not automatically populate Supabase Edge Function secrets.

The deployed source was downloaded read-only and reproduced locally with fixture credentials: omitting only that setting returned `EMAIL_CONFIGURATION_MISSING`/503 with **zero queue or provider calls**. The relay maps that exact status to `EMAIL_SCHEDULER_REQUEST_FAILED_503`, consistent with the supplied Netlify 502 failure. The local correction uses the application's trusted canonical `https://aiearn.chat` origin when the optional override is absent, retains explicit staging/custom-origin configuration, and rejects invalid configured URLs. Authentication and financial operations are unaffected.

Confirmed sources of avoidable local work were navigation-triggered heartbeat/maintenance/wallet restarts, pre-authentication chat reads, overlapping reads, sequential independent API queries, and unused route prefetches that invoke the dynamic Next.js handler. In a controlled browser journey, API calls fell **47 → 27**. Automatic dashboard route prefetches fell **8 → 3**. These are local observations, **not measured production compute savings**.

Schedules, game rules, fees, reward rates, balances, claims, escrow, financial authorization and settlement algorithms were preserved. Game scheduler changes only add sanitized duration/idle telemetry. No evidence justified a new game index or a settlement rewrite.

The changes are a **conditional staging candidate**, not production-ready. The new local email migration must precede the complete updated worker, and full signed-session staging validation remains required. The isolated full Supabase harness could not establish its expected separate container; it now fails closed before reset/cleanup. Standalone PostgreSQL financial suites and browser/API/unit coverage provide narrower evidence, described below.

## B. Production Evidence

The supplied billing-period credits were: deployments 150; web requests 49.6; Functions compute 407.2; bandwidth 67; total 673.8. Functions compute accounts for approximately **60.4%**, or the supplied **40.72 GB-hours**. These totals are not assumed to cover the same 24-hour period as Observability.

| Endpoint | Requests, supplied 24h | Supplied median | Supplied errors |
| --- | ---: | ---: | ---: |
| `/api/chat` | 641 | 786 ms | 64 |
| `/api/maintenance` | 411 | 472 ms | 0 |
| `/api/diamonds` | 350 | 1,031 ms | 0 |
| `/api/notifications` | 335 | 1,121 ms | 3 |
| `/api/activity/heartbeat` | 295 | 655 ms | 1 |
| `/api/admin/access` | 166 | 975 ms | 0 |
| `/api/earn-more/notifications` | 128 | 1,172 ms | 2 |
| `/api/referrals/attribute` | 126 | 845 ms | 0 |
| `/api/plans` | 126 | 1,702 ms | 0 |
| `/api/chat/history` | 99 | 1,480 ms | 55 |

The shared handler's supplied aggregate was approximately 4,310 requests, median 290 ms. API rows are components of that aggregate, not additional disjoint populations. Scanner traffic included 87 requests to `/wp-admin/install.php`, median 2,961 ms. No billed-duration sum was inferred from these medians.

| Scheduled function | Supplied invocations/24h | Supplied median | Supplied errors |
| --- | ---: | ---: | --- |
| `diamond-flip-scheduled` | 1,441 | 431 ms | None reported |
| `send-emails-scheduled` | 1,441 | 176 ms | 100% reported |
| `prediction-rounds-scheduled` | About 1,400 | Unknown | Requires distribution |
| `settle-referrals` | 24 | Unknown | Unknown |
| `expire-subscriptions-scheduled` | 24 | Unknown | Unknown |

The follow-up email sample reported `EMAIL_SCHEDULER_REQUEST_FAILED_503`, a Netlify 502 response, approximately 65–115 ms and **121 MB memory usage**. That is an observed usage sample, **not allocated memory**, and it is not substituted for the earlier 24-hour median.

Current Edge revision evidence: [deployment metadata](netlify-compute-evidence/email-deployment-metadata.json), [production public bundle fingerprint](netlify-compute-evidence/production-fingerprint.json), [deployed-source reproduction](netlify-compute-evidence/email-503-reproduction.json). The downloaded Edge source SHA-256 is `f9cb2324e98bdd2a7ee44fc8a913f6145dae508cfcd97c1e3936b50397cbcc22`.

**Revision limitation:** the production Netlify Git SHA and private server environment were not available. The public browser configuration matches the linked project and the current Edge revision was verified; a local Netlify build artifact is not proof of the deployed Netlify commit. The source trace and fixture reproduction establish the inspected worker's failure, without claiming a byte-for-byte match to an unavailable Netlify production revision.

## C. Function Inventory

The [complete inventory](netlify-compute-evidence/function-inventory.csv) contains **68 Next.js API routes, six Netlify schedules, three Supabase Edge handlers, the aggregate Next.js handler, middleware and public document rendering**. Each entry records path, trigger/source, database/external dependencies, duration evidence, memory uncertainty, compute risk, opportunity and financial criticality. Unknown production values are explicitly marked unknown; no latency SLO or memory allocation was invented.

| Schedule | File | Database/upstream work | Financial importance |
| --- | --- | --- | --- |
| Every minute | `netlify/functions/send-emails-scheduled.mjs` | Supabase `send-emails`; queue, templates, recipient eligibility; Resend | Service and marketing delivery; separate from GoTrue authentication emails |
| Every minute | `netlify/functions/diamond-flip-scheduled.mjs` | `diamond_flip_tick` | Accepted wagers, liabilities, releases, burns |
| Every minute | `netlify/functions/prediction-rounds-scheduled.mjs` | `prediction_tick`; claimed-winner notification recovery | Round progression, settlement, refunds, burns |
| Hourly | `netlify/functions/settle-referrals.mjs` | `settle_referral_rewards` | Referral settlement |
| Hourly | `netlify/functions/expire-subscriptions-scheduled.mjs` | Supabase expiration and reward-policy activation audit | Subscription state and auditing |
| Hourly | `netlify/functions/campaigns-scheduled.mjs` | `earning_expire`, bounded status transitions | Deadline status/notifications; actions independently check deadlines |

The repository originally had no root `netlify.toml`; `.netlify/netlify.toml` was generated build output. Build settings and automatic Next.js adapter behavior remain managed by the existing site. The new root file supplies only narrow scanner redirects. No memory override was introduced. Netlify documents a default Functions allocation of 1 GB, but deployed overrides remain unverified. [Netlify Functions billing](https://docs.netlify.com/build/functions/usage-and-billing/).

## D. Email Scheduler Investigation

### Exact failure path

1. The Netlify relay had enough configuration to construct and send `POST /functions/v1/send-emails`; otherwise it would throw `EMAIL_SCHEDULER_CONFIGURATION_MISSING`, not the reported error.
2. The inspected deployed worker checks its dedicated scheduler secret and then delivery configuration.
3. Its `NEXT_PUBLIC_APP_URL` Edge secret is absent. The deployed version returns `{ "error": "EMAIL_CONFIGURATION_MISSING" }` with status 503 before queue claiming.
4. The relay sees `response.ok === false` and throws `EMAIL_SCHEDULER_REQUEST_FAILED_503`.
5. The supplied Netlify response is 502 for that failed invocation.

This is not evidence of a Resend delivery rejection: the reproduced path never reaches the provider or queue. It also differs from a wrong scheduler secret, which the handler rejects with 401. Runtime/gateway failures remain distinguishable through the new sanitized diagnostics.

### Local correction and reliability improvements

- Missing app-origin override now resolves to the trusted application canonical origin, **never request Host/Origin headers**. Explicit valid overrides remain supported. An invalid configured URL is rejected; it is not silently accepted.
- The dedicated scheduler secret remains mandatory. Gateway `verify_jwt = false` remains paired with handler-level secret verification. No authentication bypass was added.
- Campaign-status synchronization errors are logged without blocking independent service-message delivery, preserving the existing resilience boundary.
- Empty queues return 200 without requiring an unused Resend transport configuration. Campaign synchronization and queue recovery still run; redundant finishing synchronization is skipped for an empty result (**three database calls → two**).
- Worker I/O is bounded: a 20-second work budget, four-second database reads/writes, up to six seconds for provider delivery, and bounded cleanup for unstarted leases. The relay retains its 25-second deadline and the minute schedule remains unchanged.
- Unstarted claims are returned using their lease timestamp and original attempt budget. Rows are not deleted. Configuration failures do not consume their delivery-attempt budget.
- Immutable template versions are reused only inside one invocation. Consent, suppression, and campaign status are checked per recipient; they are not globally cached.
- Existing `FOR UPDATE SKIP LOCKED` claiming and stable `aiearn-${outboxId}` provider idempotency keys remain in place.
- A provider-accepted or persisted-sent message is not turned back into a queued send because an audit or secondary status write failed. Persisted sends and audit warnings are counted separately.
- Permanent invalid recipient/template messages become inspectable terminal failures; transient failures retain bounded exponential backoff and the eight-attempt limit.
- Cancelled/terminal campaign work is suppressed without another delivery attempt. Failed messages remain available for operator inspection.
- Logs expose allowlisted error/stage/status/duration metadata, not credentials, recipients, email content, action tokens or raw provider/database response bodies.

### Required local migration

`supabase/migrations/202611160001_email_terminal_failures.sql` adds an email-only `terminal_failure` marker and excludes such rows from future claiming. It preserves claim limits, skip-locked serialization, expired-lease recovery, attempt bounds, and service-role-only function grants. No financial table or calculation changes. The migration is transactional and has a five-second lock timeout; adding the column briefly requires an exclusive table lock. Test its queue size/locking behavior on staging. **It was not applied remotely and must precede the complete updated worker.**

This migration is needed because the existing claimant retries `status='failed'` rows with fewer than eight attempts; merely marking an invalid address failed would otherwise keep retrying it. It does not rewrite existing balances, campaigns or queued payloads.

### Delivery boundary and tests

Supabase signup verification and password recovery remain GoTrue/SMTP responsibilities and were not routed through this worker. Service messages in the application outbox retain the minute recovery cadence; no slower fallback schedule was introduced because no reliable immediate-delivery replacement has been demonstrated.

Fixture tests cover empty, single/multiple messages, duplicate/concurrent claim consumers, partial success, database failure, missing/invalid configuration, permanent and transient provider failures, actual six-second timeout cancellation, backoff/attempt exhaustion, preserved leases, audit failure after acceptance, marketing consent, unsubscribe headers and campaign cancellation. SQL tests cover terminal exclusion, private grants, concurrent disjoint claims and lease recovery. No real recipients were contacted.

External exactly-once delivery is not claimed: Resend retains idempotency keys for **24 hours**. Ambiguous old delivery attempts require provider/status reconciliation; operators must not blindly reset those rows or issue new keys. [Resend idempotency contract](https://resend.com/changelog/idempotency-keys).

## E. Diamond Flip Optimization

The minute cadence and `diamond_flip_tick` financial algorithm were retained. The existing audited SQL already uses indexed `next_retry_at` candidates, batches of at most 100, retry backoff, transaction/pool serialization, bounded cleanup and four/five-second work cutoffs. Deep historical reconciliation is kept separate from gameplay.

The worker still runs independently of enabled/paused/Coming Soon/subscription state so obligations cannot be skipped. Failed settlement counts still fail the invocation. The only worker change records sanitized idle/processed counts and elapsed duration. No no-work check was added ahead of the authoritative tick because such a check could race newly accepted obligations or omit due releases/cleanup.

Existing PostgreSQL coverage includes active/paused/Coming Soon behavior, duplicate/concurrent schedulers, settlement/release races, pending claims/unstaking, liabilities, fee/burn conservation, multiple providers and failed/retried operations. The 15-group suite includes 1,000 flips and per-flip/global reconciliation. This is a dependency fixture, not a claim of complete Supabase production equivalence.

## F. Predict Number Optimization

The minute schedule, participation flag, round creation, timing, draw, settlement, refund and burn calculations were preserved. Existing SQL uses an advisory transaction lock and the unique live-round index, with bounded active-round iteration. Notification recovery remains independent of already committed claims and is not removed on idle ticks.

The reported `p_allow_new_participation` regression was a **test capture defect**: the test overwrote its captured request body with the later notification recovery RPC's `{}`. It now checks each named RPC separately. The scheduler already passed the correct flag; application financial behavior was not changed to satisfy the test.

The real SQL transaction fixture exposed additional pre-existing inconsistencies after a third winner was added: that user had not accepted game terms; the replay assertion still counted three rather than four entries; closed-system conservation still omitted the third wallet and expected 200 rather than the fixture's 300 diamonds; global burn expectations omitted the extra entry's fee. Fixture assertions now account for all three participants, with independently enumerated fees **4 + 2 + 1 = 7**, then two small-pool fees bringing the total to **9**. No payout/burn function was edited.

A local PostgreSQL harness reuses the six real prediction migrations and the existing transaction assertions, including due opening/closing, duplicate ticks, failed settlement recovery, wins/no-winner refunds, historical claims after membership expiration, bulk claims, notification outage recovery and configurable number ranges. Full signed-token/Supabase behavior remains separate from this minimal dependency fixture.

The historical winner-notification recovery query remains an opportunity for a separately measured bounded event/outbox design as history grows. This pass does not remove its recovery path or weaken the credited-ledger checks.

## G. Next.js API Optimization

| Endpoint/helper | Change | Preserved boundary |
| --- | --- | --- |
| `/api/plans` | Fetch independent catalog/economics/policy/promotions concurrently; promotion links still follow promotion IDs | Same public fields, policy clock, prices and server purchase checks; no public financial cache |
| `/api/diamonds` | Start the authoritative wallet read alongside independent supplemental reads after authentication | Same available/reserved/total arithmetic, owner filter and no-store response |
| `/api/notifications` | Read broadcast rows concurrently with preferences; private notification filtering still follows preferences | Same owner/read state and product/payment/winner filtering |
| `/api/chat/history` | Overlap retention cleanup with current-window conversation reads; add sanitized stage diagnostics | Retention deletes and returned rows have disjoint date predicates; provenance/ownership unchanged |
| `/api/admin/access` | Skip the global primary-role-existence query for unauthenticated/non-primary candidates | No bootstrap bypass; actual admin actions still authorize independently |
| `getManagementContext` | Reuse only within the same `Request` using a WeakMap | No token/global role cache; restrictions, configured primary identity and MFA remain checked on each new request |
| `/api/maintenance` | Add a ten-second Netlify-CDN-only TTL for public display status | Browser no-store; protected financial/operational APIs still read uncached authoritative maintenance state |

`/api/chat` Gemini streaming, bounded upstream retries, reservation/release/completion, disconnect handling and idempotency were inspected and left intact. Avoidable quota/history reads before authentication are stopped in the client. The supplied chat/history error counts cannot be classified as all application defects: production status-code distributions remain unavailable. Anonymous browser and local HTTP tests confirm expected 401/403 rejections; new history logs distinguish failed read phases without logging content.

Payment verification retains its finalized-Solana-signature checks and transaction validation. Withdrawal execution, signer handling and worker logic were not modified. Referral attribution still retries after navigation until its server relationship logic resolves it; this pass does not cache a financial relationship decision or alter commissions.

## H. Frontend Request Optimization

- `shareRead` coalesces matching active GETs and deletes the promise on success/failure. Session keys and captured tokens isolate users. **Completed private financial responses are not cached.**
- Plan loads share active reads, have deadlines and retain already loaded display content on refresh failure. Financial purchase terms remain server-validated.
- Wallet refresh no longer restarts on every route change. Concurrent display refreshes share active work. A mutation invalidation requests a trailing authoritative refresh when needed; ordinary duplicate focus/visibility events do not cause an extra queued read.
- Chat completion, prediction actions, withdrawal submission and existing campaign/game/payment actions notify the wallet display to refresh. The event does not authorize or settle anything.
- Chat history/quota loading waits for auth readiness and a signed-in account. Authentication events replace a two-second local identity-check timer. Pending user-specific responses are invalidated on account changes.
- Heartbeats retain the existing engagement, visible-tab and 40/45-second behavior, without resetting on each route. Opportunistic Web Locks plus a user-scoped presence timestamp avoid multiplying the nonfinancial heartbeat across active tabs. Storage/lock failures retain a fallback. This timestamp is never authorization, anti-abuse or financial evidence; the database's own write throttle remains authoritative.
- Notification GETs share active work, remain visibility-aware and have deadlines. Read/unread mutations are unchanged. Admin activity polling now skips hidden tabs and overlapping reads, and resumes on return.
- Payment-intent polling pauses while hidden, aborts obsolete GETs and stops after terminal status. User-triggered chain checks, claims and manual review remain unchanged.
- The earlier Earn More listing cache/skeleton/retry behavior was preserved. Cached listing availability/rewards remain unverified during revalidation; all participation and claims still use server-side checks.

### SSR and prefetch

The root theme-cookie read makes the route shell dynamic. A production-build browser observation found eight automatic RSC prefetches on dashboard entry. Only five less frequent destinations were deferred, consistently across desktop/mobile navigation and the duplicate rewards link. `/chat`, `/deposit`, `/premium` and home retain normal prefetch behavior. The same observation then recorded **three** requests. Navigation and campaign browser tests still pass.

No blanket prefetch disable, SSR rewrite or removal of server-rendered theme preference was made. The public roadmap/treasury documents already avoid mounting private account hooks; their existing read-only reporting and cache boundaries were preserved.

## I. Supabase Query Analysis

[EXPLAIN ANALYZE/BUFFERS plans](netlify-compute-evidence/query-plans.json) were collected on disposable synthetic PostgreSQL data containing 50,000 historical rows plus small due-work sets. Existing indexes were selected for:

- Email due work: `email_outbox_ready`.
- Diamond Flip retries: `diamond_flip_retry_flips`.
- Predict Number live work: `prediction_one_live_round`.

The measured statements were sub-millisecond locally; they are **not full-RPC or production latency benchmarks**. No expensive profiling or mutation benchmark ran against production financial tables. No additional game index or financial SQL function rewrite was justified by this evidence.

The API changes reduce sequential network stages rather than pretending every endpoint now issues fewer database calls. The admin bootstrap fast path does remove one unnecessary lookup for the tested non-primary account. Large wallet activity payloads and historical notification recovery remain measured-future-work candidates; silently truncating financial history or dropping reconciliation was avoided.

The initial read-only linked migration history included campaign/treasury migrations through `202611130005`. A later metadata refresh timed out during login-role initialization; it did not apply anything. The newly authored `202611160001` email migration is local only. Reconfirm remote version/schema exposure before staging; retain `campaign_private` outside exposed schemas.

## J. Scanner Traffic

`netlify.toml` now contains forced static 404 rewrites for exactly `/wp-admin/install.php`, `/wp-login.php`, and `/xmlrpc.php`, targeting `public/scanner-not-found.txt`. No broad PHP/API wildcard was introduced. Existing middleware also returns a plain 404 for those exact paths as a fallback on direct Next.js hosts.

Local production HTTP/browser checks confirm 404 and a plain `Not found.` body instead of the authenticated app shell. No sensitive data was observed in that response. In a future Netlify staging build, verify generated rule precedence and that these requests never reach the main Server Handler. Standard Netlify redirects avoid adding a paid/custom edge function or requiring a WAF plan upgrade. Existing fallback middleware may still run depending on adapter routing order. [Netlify routing precedence](https://docs.netlify.com/resources/troubleshooting/request-chain/), [redirect options](https://docs.netlify.com/manage/routing/redirects/redirect-options/).

## K. Files Changed

The following are this task's changes; files that were already modified retain their earlier unrelated work.

| Area | Files |
| --- | --- |
| Email | `netlify/functions/send-emails-scheduled.mjs`; `supabase/functions/send-emails/index.ts`; `supabase/functions/_shared/email-retry.mjs`; `supabase/migrations/202611160001_email_terminal_failures.sql` |
| Read APIs | `src/app/api/plans/route.ts`; `src/app/api/diamonds/route.ts`; `src/app/api/notifications/route.ts`; `src/app/api/chat/history/route.ts`; `src/app/api/admin/access/route.ts`; `src/app/api/maintenance/route.ts`; `src/lib/admin/auth.ts` |
| Client coordination | `src/lib/client/read-request.ts`; `src/lib/client/heartbeat.ts`; `src/components/App.tsx`; `src/hooks/useDailyChat.ts`; `src/lib/chat/client.ts`; `src/components/NotificationBell.tsx`; `src/lib/earn-more/useNotifications.ts`; `src/components/admin/ManagementPage.tsx` |
| Wallet display invalidation only | `src/components/EarnMorePage.tsx`; `src/components/WithdrawalPage.tsx` |
| Scheduler telemetry only | `netlify/functions/diamond-flip-scheduled.mjs`; `netlify/functions/prediction-rounds-scheduled.mjs` |
| Scanner routing | `netlify.toml`; `public/scanner-not-found.txt`; `src/middleware.ts` |
| Test corrections | `tests/prediction-remediation.test.mjs`; `tests/earn-more-notifications.test.mjs`; `tests/sql/prediction_game.sql` |
| New tests/harnesses | `tests/email-worker-performance.test.mjs`; `tests/client-read-performance.test.mjs`; `tests/netlify-performance.browser.mjs`; `tests/navigation-prefetch.browser.mjs`; `scripts/test-performance-db.mjs`; `scripts/test-prediction-local-db.mjs` |
| Full-test isolation repair | `scripts/test-diamond-flip-full-db.mjs` — copy configured function sources, explicit working directory, and verify expected disposable container before reset/cleanup |
| Report/evidence | This report and `docs/netlify-compute-evidence/` JSON, CSV and test logs |

No dependency was added to the repository. Temporary Playwright/PostgreSQL packages were installed/extracted under `/tmp`; downloaded browser artifacts use the normal user cache. No game SQL migration, withdrawal worker, payment-verification algorithm, pricing rule or treasury financial operation was changed.

## L. Before/After Results

### Browser journey

The same loopback fixture scenario opens dashboard, navigates plans/chat/dashboard/Earn More/dashboard, and emits focus/visibility events. It does not contact real financial/email services.

| API | Before | After |
| --- | ---: | ---: |
| Wallet | 8 | 2 |
| Maintenance | 8 | 2 |
| Heartbeat | 6 | 1 |
| Plans | 4 | 2 |
| History | 2 | 1 |
| All API requests in the scenario | **47** | **27** |

The login observation originally made five calls, including unnecessary history/quota reads; it now makes only the public plan read. Hidden-tab refresh requests and redundant second-tab heartbeats were zero in the focused checks. [Before](netlify-compute-evidence/browser-before.json), [after](netlify-compute-evidence/browser-after.json).

The independent two-second dashboard prefetch observation fell **8 → 3** automatic RSC requests. These counts are not combined with the journey above to invent a total production savings percentage. [Prefetch before](netlify-compute-evidence/prefetch-before.json), [after](netlify-compute-evidence/prefetch-after.json).

### API concurrency benchmark

Seven iterations per variant used a fixed 20 ms delay per mocked backend call, with original route source captured before editing. Times include local handler work, not Netlify cold starts or real Supabase load. The small sample's p95/p99 are effectively the largest observation, not reliable production tail estimates.

| Endpoint | Before p50 | After p50 | Backend calls before/after |
| --- | ---: | ---: | ---: |
| Plans | 83.1 ms | 21.6 ms | 4 / 4 |
| Diamonds | 82.8 ms | 62.8 ms | 9 / 9 |
| Notifications | 103.2 ms | 83.0 ms | 5 / 5 |
| Non-primary admin access | 83.3 ms | 62.4 ms | 4 / 3 |
| History | 104.7 ms | 82.9 ms | 8 / 8 |

The [raw benchmark](netlify-compute-evidence/api-benchmark.json) includes sample count, p50/p95/p99 and summed local duration. It does not claim a production p95/p99 or billed execution-duration total.

Email fixture improvements include empty-queue DB requests **3 → 2**, and identical immutable template-version reads **4 → 1** for four messages, while recipient eligibility still runs four times. The configuration defect is reproduced as 503 before queue access; the corrected missing-origin test successfully delivers through a fixture provider.

## M. Cost Impact

The applicable documented credit model charges **10 credits per GB-hour of compute**. [Netlify credit accounting](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/). The supplied 407.2 compute credits / 10 matches 40.72 GB-hours.

For actual measurements, calculate:

`GB-hours = Σ(allocated_GB × billed_execution_seconds) / 3600`

`compute credits = GB-hours × 10`

Use actual summed billed duration and allocation for each invocation/population. Neither request counts, the reported 121 MB peak, nor p50 duration substitutes for those inputs.

- **Measured locally:** 42.6% fewer API requests in one controlled journey; five fewer automatic RSC prefetch requests on dashboard entry; reduced serial I/O stages and idle email/template requests.
- **Not measured:** production billed-duration reduction, allocated-memory distribution, p95/p99 production changes, or actual credit savings.
- **Projection boundary:** if the same eliminated calls occur in production, their billed execution can be avoided; their frequency and duration must be measured after staging. A ten-second public status CDN TTL may additionally absorb requests, but cache-hit behavior requires Netlify verification.
- **Correctness priority:** fixing a fast-failing email job can increase useful compute while restoring delivery. Its short failures do not prove it was the largest compute consumer.

The 50% overall reduction is a target, not an achieved or guaranteed billing claim. No function memory limit or cadence was lowered to manufacture savings.

## N. Security and Financial Regression Results

Logs are in [the evidence directory](netlify-compute-evidence/). Commands use fixtures or explicit isolated local database targets.

| Command | Result / boundary |
| --- | --- |
| `npm run typecheck` | Passed |
| `npm run lint` | Passed; existing `<img>` warning in `ManagementPage.tsx` remains |
| `npm run build` | Passed on final frontend source |
| `node --experimental-strip-types --test --test-concurrency=4 $(rg --files tests -g '*.test.mjs' \| rg -v 'roadmap-http.test.mjs')` | 73 test files passed; HTTP smoke is run separately with a local server |
| `node --test tests/email-worker-performance.test.mjs tests/email-scheduling.test.mjs tests/email-system-contract.test.mjs` | Passed; includes root-cause correction and an actual timed provider abort |
| `PERFORMANCE_TEST_TARGET=disposable-local-postgres node scripts/test-performance-db.mjs` | Passed queue migration, attempt/lease/grant/concurrency checks and EXPLAIN plans |
| `CAMPAIGNS_TEST_TARGET=disposable-local-postgres CAMPAIGNS_INCLUDE_PLATFORM_WALLET=true CAMPAIGNS_INCLUDE_TREASURY_SECURITY=true npm run test:campaigns-db` | 17 scenario groups passed |
| `TREASURY_SECURITY_TEST_TARGET=disposable-local-postgres npm run test:treasury-security-db` | Eight scenario groups passed |
| `PLATFORM_WALLET_TEST_TARGET=disposable-local-postgres npm run test:platform-wallet-db` | Eight scenario groups passed |
| `DIAMOND_FLIP_TEST_TARGET=disposable-local-postgres npm run test:diamond-flip-db` | 15 scenario groups passed; minimal dependencies |
| `FREE_POLICY_TEST_TARGET=disposable-local-postgres npm run test:free-policy-db` | 11 scenario groups passed; includes 40,920 reward-bucket states and concurrent minting |
| `PREDICTION_LOCAL_TEST_TARGET=disposable-local-postgres node scripts/test-prediction-local-db.mjs` | Passed real migration/transaction assertions with a minimal dependency fixture |
| `node tests/campaigns.browser.mjs` | Passed 320, 390, 768, 1280px, light/dark; navigation, creation/quote, claim fixtures, admin/MFA flows |
| `node tests/earn-more-loading.browser.mjs` | Passed viewport/theme, cache, stale masking, malformed/503/timeout, Retry and visibility cases |
| `node tests/netlify-performance.browser.mjs` | Passed request counts, auth readiness, hidden tabs, second-tab heartbeat and scanner 404 |
| `node tests/navigation-prefetch.browser.mjs` | Passed selective deferral with common routes still prefetched |
| `node tests/roadmap-http.test.mjs` | Passed local public document, anonymous private rejection and reporting mutation checks |
| `DIAMOND_FLIP_TEST_TARGET=disposable-full-supabase npm run test:diamond-flip-full-db` | **Blocked:** expected separate container not created by available CLI. No full Supabase integration pass claimed |

Browser commands used `CAMPAIGNS_BROWSER_MODULE=/tmp/earn-more-browser/node_modules/playwright/index.mjs` and temporary Chromium libraries via `LD_LIBRARY_PATH`. They ran against a loopback production build. Provider/account actions were fixture-intercepted; no marketing, financial or production mutation tests were sent remotely.

Coverage includes wallet ownership and treasury isolation, fail-closed registry checks, RBAC/MFA and fresh financial authorization, origin guards, chat idempotency/reward allocation, subscription/payment validation, referral settlement, campaign escrow/reservations/refunds, private wallet headers and public supply reconciliation. The local SQL suites inject fixture claims; they do not replace tests with actual Supabase-signed production/staging sessions.

The two originally reported JavaScript regression failures now pass after correcting their request/renderer source selection. Application financial logic was not altered to satisfy them.

## O. Outstanding Risks and Architecture Opportunities

1. **Deployment revision and observability gaps:** production Netlify SHA, raw status-code distributions, allocated memory and summed billed execution remain unavailable. The current Edge revision and configuration defect are verified; the full Netlify revision is not.
2. **Staging rollout dependency:** test/apply the new email-only migration to staging manually before the complete updated worker, then verify PostgREST column visibility and private grants. It has not been applied remotely.
3. **Full integration limitation:** isolated PostgreSQL suites passed, but the full Supabase harness cannot establish its expected independent Docker container with this CLI. The harness now stops before reset/cleanup unless isolation is verified. Actual signed JWTs, GoTrue, RLS/schema exposure and deployment-specific behavior need staging verification.
4. **Ambiguous old email attempts:** provider idempotency has a 24-hour window. Inspect/reconcile old uncertain `sending`/provider-accepted rows; do not reset attempts or rotate keys blindly. No live queue was modified in this audit.
5. **Netlify routing/cache behavior:** verify static scanner rejections precede the main handler, and that the public maintenance response is actually cached for at most ten seconds. A normal cache miss or failure must not cache private data or authorization decisions.
6. **Remaining query growth:** history's large bounded payloads and claimed-winner notification recovery may warrant separately measured pagination/outbox work. Existing financial/read contracts were preserved instead of silently dropping history or recovery.
7. **No immediate event-driven email guarantee:** retain the minute scheduler. A future event-triggered durable outbox dispatcher could accelerate service messages and permit a less frequent recovery scan only after duplicate suppression, after-commit delivery, provider reconciliation, failure recovery and latency tests. GoTrue verification/recovery must remain independent.
8. **Games:** retain minute safety ticks. Any event-driven or due-job redesign must prove exact deadlines, financial conservation, retry/duplicate/concurrent behavior and missed-event recovery before changing cadence.
9. **Existing warnings:** the lint `<img>` warning remains. Local Next.js emits an optional `sharp` production-image warning; Netlify uses its image adapter, so no dependency/runtime change was made without platform evidence.

An earlier automatic approval-review usage failure blocked one optional test retry. Once review became available, read-only diagnosis and further local checks proceeded. The remaining full-suite blocker is the explicit container-isolation failure, not an approval denial.

## P. Deployment Readiness

**Ready for review and a controlled staging validation, conditional on the email migration and environment checks. Not production-ready.** Nothing was deployed or pushed, and no remote schema/configuration was changed.

Recommended staging order:

1. Verify the intended Netlify revision, Supabase target and current migration state. Preserve a queue/status snapshot and inspect uncertain historical deliveries without resending them.
2. Review and manually apply the email-only migration to staging; verify service-only grants and terminal exclusion. Keep all campaign/treasury dependencies and exposed-schema restrictions intact.
3. Stage the worker/relay/application changes together, using an explicit staging app origin where appropriate. Verify empty-queue success, one authorized test-recipient delivery, concurrent invocations, provider/database failure recovery, consent/unsubscribe behavior and no duplicate send.
4. Verify actual signed ordinary/moderator/primary sessions, fresh/expired MFA, private response headers, wallet/event refresh, financial denials, game obligations and reconciliation. Confirm schedules are unchanged.
5. Check `Cache-Status`/Observability for maintenance and scanner paths, and collect per-function raw durations, allocation, errors and invocations over comparable periods before claiming credit savings.

Production rollout remains a separate user-controlled decision.
