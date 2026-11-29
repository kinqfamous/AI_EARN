# AI EARN approved performance remediation

**28 November 2026 · Local implementation and isolated verification**

## Executive summary

The four approved findings are addressed in the working tree. A synthetic referral journey reduced attribution requests from **5 to 1** across five navigations. At 100 concurrent Careers users, PostgreSQL allocation p95 fell from **92.41 ms to 6.89 ms**, and fixture throughput rose from **245 to 349 successful allocations/s**. The promotion list reduced the modeled first-load database requests from **5 to 1**. Its response fixture dropped from **6.19 MB to 12.6 KB** at 10,000 promotions. Diamond Flip removed **5 requests** from each normal or lost-response journey while visible-result times stayed within the run-to-run variation. Email status reconciliation dropped from three SQL statements to two per invocation. Scheduling remains at **3,553 declared executions/day**.

Preserved schedules cover delivery, activation and financial recovery deadlines. Moving mail to immediate dispatch alone would lose scheduled campaign activation and delivery recovery. Combining financially independent workers would couple their failures. Careers retains exclusive publication and first-discovery coordination. Idle wallet or authorization refresh changes need evidence about freshness and account isolation before further tuning.

The baseline is `main` at `b3fe0ea4f5f248acde050ab3f4f3b7b9bab156cc` with the existing working-tree changes, including the Careers empty-allocation recovery migration and audit fixes. The effective local Next.js version was 14.2.35. The project uses Netlify’s automatic Next.js adapter and the pre-existing local OpenNext 5.16.9 installation. The separate DEP-001 worktree was preserved. No FIN-001 patch was present in the inspected baseline. The work excludes PERF-003, dependency upgrades and financial rule changes.

The database and browser measurements are isolated. Hosted cold starts, billing, scheduler utilization, production query counts and authenticated hosted workflows remain unverified. The previous audit observed the same browser Supabase identity on production and testing. The production homepage was reachable anonymously on this pass, and the web fetch could not verify the testing alias. Hosted isolation remains unverified, so all mutation and load tests used synthetic local data. [Comprehensive platform audit](aiearn-comprehensive-platform-audit.md)

## PERF-001 · Background requests

The app shell retriggered referral attribution when the pathname changed, even after committing the same attribution. The app now shares one pending submission per account, referral code and authorization token. The controller remembers committed or terminal outcomes within the shell lifetime. A transient response leaves a later navigation eligible to retry. Account changes reset the controller and remount the notification bell so its private state belongs to the current account. No database change was needed.

The five-navigation Chromium trace produced `attribute, attribute, attribute, attribute, attribute` before and `attribute` after. The handler still uses the server’s existing attribution rules and remains responsible for the transaction. The new unit case exercises equal-token concurrency, different tokens and accounts, failure and reset. Hard reloads create a new controller. The paired journey measures attribution alongside the same navigation pattern and does not establish aggregate requests per minute for a real user population.

The source inventory below records request ownership and the expected frequency when eligible. The existing client GET helper shares in-flight requests by URI and authorization token. Read-only UI refreshes can share authoritative results within that scope. Distinct mutations keep independent processing. The full endpoint, provider and polling inventory is in the companion report. [API and infrastructure consumption inventory](aiearn-infrastructure-consumption-inventory.md)

| Request owner | Trigger, request and visibility | Reuse and timing |
| --- | --- | --- |
| Signed-in shell | Activity heartbeat every 45 seconds when engaged and visible. SDK-managed token refresh follows session lifecycle. | Heartbeat has local and cross-tab coordination. Auth token refresh is needed for session validity. |
| Eligible shell routes | Maintenance check every 30 seconds and on focus or visibility. | Visible-tab single flight. Protected server actions independently enforce access. |
| Account shell | Wallet balance, activity, earnings and membership on mount, invalidation, refresh, focus or visibility, depending on the view. | Freshness and in-flight controls apply. Preserve wallet reconciliation and entitlement invalidation. |
| Signed-in notifications and Earn More | Distinct 30-second visible streams, plus visibility and applicable focus or mutation events. | Distinct notification data. Account change remounts the global bell. |
| Registration and invoice | Username availability on debounced edits. Pending invoice status every 10 seconds when visible. | Cancels superseded username checks. Invoice status guards against overlapping work. Server verification is independent. |
| Admin | Navigation counts every 60 seconds and on visibility. Management and email use 30-second view polls. Operations bridge refreshes its session every five minutes. Economics refreshes on events and the next rule transition. | Uses operator scope and cleanup. Endpoint-specific workloads may differ. |
| Chat, Prompt Library and Careers | Chat reacts to route, UTC day, visibility, network and chat actions. Prompts react to view, eligibility and day changes. Careers requests are scoped to its view and actions. | Chat aborts stale reads. Careers browsing uses the current inventory and its daily allocation. |
| Game and stake pages | Predict Number requests the current round every 10 seconds on its game view. Diamond Flip uses conditional 15-second snapshot and history checks and bounded result recovery. Spin refreshes at activation. Stake countdown is local. | Page and visibility guards, cleanup and immediate mutation paths apply. Local timers cause no periodic network traffic. |
| Campaigns, leaderboard and Roadmap | Campaigns refresh by view, filter and visibility. Leaderboard refreshes every 30 seconds when visible and on interactions. Roadmap supply refresh is gated by a five-minute TTL. | Local campaign clocks cause no network traffic. Superseded reads are guarded. No direct application Postgres Realtime subscriptions were found. |

Files include `src/components/App.tsx`, `src/lib/client/referral-attribution.ts`, `tests/performance-optimization.test.mjs` and `tests/performance-requests.browser.mjs`.

## PERF-002 · Careers allocation

Each allocation previously acquired the exclusive shared-inventory advisory lock, even if it only read a published inventory. Provider fetches already occur before database publication. Ordinary Available Jobs browsing calls neither Gemini nor external vacancy providers.

The allocation RPC now acquires the shared form of that transaction lock. Inventory publication and paid scan workflows retain exclusive coordination. The per-account transaction lock continues to protect UTC allowance initialization, existing allocations and paid-scan coordination. A separate transaction lock serializes changes to global first-discovery priority. An allocator that needs this lock re-ranks the candidates after acquiring it. This preserves discovery priority and consistent lock order. No new tables, indexes, grants or entitlement rules were required.

| Concurrent users | Baseline median / p95, ms | Candidate median / p95, ms | Baseline → candidate successful allocations/s |
| ---: | ---: | ---: | ---: |
| 1 | 4.73 / 4.97 | 5.17 / 6.68 | 84 → 72 |
| 10 | 8.91 / 16.05 | 5.58 / 6.65 | 227 → 258 |
| 25 | 15.35 / 27.83 | 5.57 / 6.36 | 216 → 324 |
| 50 | 23.97 / 62.40 | 5.71 / 6.74 | 246 → 343 |
| 100 | 63.24 / 92.41 | 5.70 / 6.89 | 245 → 349 |

The paired local PostgreSQL runs used two batches per concurrency level with equal fixture cardinality and a mixed Free/paid workload. Latency measures the allocation RPC on the database clock. Throughput includes client process startup. There were no allocation errors, deadlocks or allowance errors in these batches. A concurrent reader held the shared stock lock for 1,500 ms and allocation took 1,496.11 ms before versus 5.07 ms after. The single-user median increased by 0.45 ms in this small sample. A second paired run reproduced the same scale-dependent pattern. Throughput depends on stock distribution. The benchmark represents browse traffic on established stock, and bursts publishing new inventory or discovering unseen jobs still serialize their affected sections.

The SQL and native race checks cover the 2/10 defaults, multiple memberships, UTC allowances, duplicate same-user allocations, empty allocation recovery, first-discovery preference and atomic refresh visibility. Twelve simultaneous same-user requests returned the same two allocations. An expired paid reservation released once, and a competing settlement committed once without a second burn. Ordinary browsing creates no Diamond debit. Existing stock eligibility and filtering remain inside the allocation RPC.

Files include `supabase/migrations/202611280001_careers_allocation_lock_scope.sql`, `scripts/test-careers-db.mjs` and `tests/helpers/careers-postgres.mjs`.

## PERF-004 · Administrative promotions

The admin GET assembled an unbounded promotion list and global mappings alongside summary metrics and two history lists. It grouped mappings in the application. The candidate fetches 25 rows with a lookahead and stable `created_at, id` ordering. It filters by status or literal name/code and computes plan mappings and exact redemption counts for the current page. Metrics are fetched on first load and after a successful mutation. Redemption and audit history load on demand in independent pages. The panel cancels stale reads when paging, filtering or unmounting and preserves draft deletion eligibility from the full redemption count. The authoritative mutation path still controls deletion, discounts, caps and redemption behavior.

| Promotion rows | Baseline → candidate bytes | Baseline median / p95, ms | Candidate median / p95, ms |
| ---: | ---: | ---: | ---: |
| 100 | 127,906 → 12,537 | 12.80 / 24.09 | 3.06 / 7.52 |
| 1,000 | 677,809 → 12,538 | 56.23 / 63.98 | 2.66 / 4.78 |
| 10,000 | 6,194,812 → 12,639 | 1,392.64 / 1,573.61 | 11.48 / 14.09 |

Seven paired PGlite samples at each size use 250 redemptions and include querying and payload serialization. These fixture sizes represent a full old read. A deployed PostgREST row cap can change both the old payload and its completeness. The data path uses one primary RPC versus five data requests at baseline, plus one read per opened history page and the existing authorization checks. Browser mobile checks at 390 px passed list paging, search, status filtering, lazy redemption and audit history, creation, activation and pausing without a document reload. The browser mutation responses were mocked. Real REST latency, large-offset cost under hosted production data, and browser render latency remain unmeasured. Literal substring filters and deeper offsets still require database work.

The new RPC is executable only by the service role and verifies the actor’s superadmin role. Existing route authentication applies to both section and list reads. The isolated fixture checks the role guard, status/search/pagination, exact counts and mappings.

Files include `src/app/api/admin/promotions/route.ts`, `src/components/admin/PromotionManagementPanel.tsx`, `supabase/migrations/202611280002_admin_promotion_pages.sql`, `tests/approved-performance-db.mjs` and the browser fixture.

## PERF-005 · Diamond Flip

Prepare previously triggered a snapshot and wallet reads, before any settlement could occur. Successful or recovered settlement could trigger overlapping wallet refreshes and history/status work. The candidate uses the confirmed result to publish one wallet refresh, coalesces the accompanying snapshot refresh and avoids polling the active game through history while its dedicated status check owns that work. It continues to read independent pending history when relevant. The immediate flip request, animation timings and bounded reconciliation paths remain intact. Navigation and visibility still control the lifecycle of client reads. The scheduled worker and financial SQL were untouched.

| Synthetic journey | Browser requests before → after | Visible result median before → after, ms | Visible result p95 before → after, ms |
| --- | ---: | ---: | ---: |
| Win | 10 → 5 | 235 → 221 | 242 → 224 |
| Loss | 10 → 5 | 228 → 218 | 228 → 223 |
| Lost response recovered | 11 → 6 | 1,334 → 1,333 | 1,335 → 1,333 |
| Hidden, then visible recovery | 12 → 9 | 1,428 → 1,434 | 1,435 → 1,436 |

Three warm Chromium samples per case used the same synthetic network behavior, with a 170 ms mock server response and reduced-motion browser setting. At three samples p95 is the maximum. The hidden journey pauses browser checks and runs the existing recovery path on visibility. Variations of a few milliseconds in recovered visible results are within this fixture’s run-to-run variation. The mock has no real settlement timing to measure. The ordinary after trace is `prepare → flip → snapshot → wallet balance and activity`. The lost-response trace adds a status request before the snapshot. The old traces included one extra snapshot and two extra pairs of wallet reads. This reduces downstream work from removed requests. The authoritative financial mutation count remains one per accepted game and its database query plan was unchanged.

The native financial suite passed 15 scenario groups, including duplicate settlement concurrency, ownership, fees, withdrawals and pooling, risk, scheduled recovery and 1,000 isolated flips. The browser fixture exercised wins, losses, consecutive games, slow replies, a lost reply and visibility recovery. It also verified a pending game after reload, a simulated 503 on the first status check, and recovery after navigating away and back. Each journey submitted the game once. A real database outage and authenticated hosted exercise remain open. The changes do not alter chance, fees, burns, pool rules, or settlement and payout calculations.

Files include `src/components/diamond-flip/DiamondFlipPage.tsx`, `tests/performance-requests.browser.mjs` and `tests/helpers/campaign-browser.mjs`.

## Scheduled functions and background workers

All file names below are under `netlify/functions/` and end in `.mjs`. The declarations account for 3,553 ticks/day, or 106,590 per 30-day month for one published site. Netlify schedules use UTC and run automatically for published deploys. The repository cannot establish whether another published site, an external scheduler or a separately configured database cron duplicates them. No database cron declaration appeared in the repository. The separate withdrawal worker is opt-in and has no repository cadence. IndexNow runs on deploy or through admin action. The Resend webhook is event-driven. [Netlify scheduled function documentation](https://docs.netlify.com/build/functions/scheduled-functions/)

| Function | Previous → current UTC cron | Previous → current ticks/day | Previous → current duration | Database and external work per tick | Timing, recovery and compute |
| --- | --- | ---: | --- | --- | --- |
| `send-emails-scheduled` | `* * * * *` → same | 1,440 → 1,440 | Hosted unmeasured. Local status RPC median/p95 3.27/10.04 → 3.24/3.72 ms. | One Edge relay, two REST RPCs when idle, bounded claims up to 25 and conditional database and Resend calls when active. Status RPC three SQL statements → two. | Preserves minute activation/retry opportunities, lease recovery, provider idempotency and existing delivery deadlines. One less SQL statement per successful sync, duration and credit savings unknown. |
| `prediction-rounds-scheduled` | `* * * * *` → same | 1,440 → 1,440 | Unmeasured → unmeasured | One tick RPC and conditional winner-notification RPC. No direct external provider call. | Preserves round transitions, countdown synchronization, settlement, refunds, next-round creation and winner notification retries. Independent from browser activity. |
| `diamond-flip-scheduled` | `*/5 * * * *` → same | 288 → 288 | Unmeasured → unmeasured | One tick RPC for activation and unresolved recovery. No direct external provider call. | Five-minute recovery opportunity and existing bounded, locked processing. Ordinary settlement remains immediate. |
| `careers-reservations-scheduled` | `*/5 * * * *` → same | 288 → 288 | Unmeasured → unmeasured | One reconciliation RPC with batch cap 100. No provider call. | Five-minute recovery opportunity for expired reservations, independent of available jobs. |
| `campaigns-scheduled` | `0 * * * *` → same | 24 → 24 | Unmeasured → unmeasured | One authenticated relay with bounded database transitions and notifications. Internal SQL count varies. | Hourly transition and notification retry. |
| `expire-subscriptions-scheduled` | `0 * * * *` → same | 24 → 24 | Unmeasured → unmeasured | One Edge relay and database expiry work. Internal SQL count unmeasured. | Hourly expiry opportunity and follow-up on subsequent ticks. |
| `settle-referrals` | `0 * * * *` → same | 24 → 24 | Unmeasured → unmeasured | Prior UTC date settlement via bounded transient retries. Internal SQL count unmeasured. | Preserves prior-day settlement, idempotency and hourly recovery. |
| `prompt-library-trending` | `15 * * * *` → same | 24 → 24 | Unmeasured → unmeasured | Disabled path exits. Enabled path calls its report worker. Internal SQL count unmeasured. | Refresh opportunities remain hourly. |
| `prompt-library-daily` | `0 0 * * *` → same | 1 → 1 | Unmeasured → unmeasured | Disabled path exits. Enabled path calls the internal generation worker, with conditional Gemini and database work. | Preserves UTC publication cadence. |

The email change lives in `supabase/migrations/202611280003_email_campaign_status_pass.sql`. It preserves the scheduled-to-queued pass and combines the two terminal status updates, evaluating whether all rows are terminal and whether any failed. The worker still catches status-sync failure separately from message claims, limits claim size, enforces a lease, caps time per invocation and rechecks campaign status and consent before delivery. The test verified equivalence for due and future campaigns, pending, successful, failed, empty and terminal states on synthetic data. The fixture sends no mail and measures only the status RPC. The status change removes an SQL statement per sync even though the relay and database round-trip counts stay the same.

Broadcasts, scheduled campaigns and service notifications use the outbox where configured. Standard Supabase Auth verification and recovery are handled by Auth. The source also has application-controlled outbox reward and service messages and an administrative test-send path. Dispatching newly enqueued jobs immediately could shorten delivery on those paths, but delayed jobs, scheduling, leases and recoverable provider errors still need an independently timed worker. A cadence change requires actual queue delay and retry data, and the current delivery path is preserved. Useful-work frequency, idle cost, delivery latency and recovery latency distributions require hosted instrumentation. The cron intervals describe processing opportunities, with execution time and retry backoff in addition.

Payment verification/recovery is driven by request or webhook paths, and the withdrawal worker is independent. The repository has no additional Netlify schedule dedicated to either, and no new worker is required for this change.

## Infrastructure savings and scale

Illustrative workload assumes 10% of daily users complete the measured five-navigation referral journey and 5% perform one ordinary Diamond Flip. This gives 0.65 fewer browser API requests per daily active user, assuming four referrals and five game requests eliminated per qualifying journey. It excludes promotion administration, hidden tabs, failed cases and users without the modeled interactions.

| Daily active users | Estimated avoided requests/day | Estimated avoided requests/30 days |
| ---: | ---: | ---: |
| 100 | 65 | 1,950 |
| 500 | 325 | 9,750 |
| 1,000 | 650 | 19,500 |
| 5,000 | 3,250 | 97,500 |
| 10,000 | 6,500 | 195,000 |

Each avoided dynamic request can avoid one Next server-handler invocation under equivalent Netlify routing. Requests also avoid their corresponding auth checks or reads when those would have reached Supabase. No production traces support a per-user database query total. Promotion administration saves four first-load database requests per visit, before optional history, with about 6.18 MB less uncompressed JSON per load at the 10,000-row fixture size. Email synchronization removes one SQL statement per sync, potentially 43,200 statements over 30 days from initial minute ticks on one published site, assuming every tick reaches that RPC. Additional successful finishing syncs may also benefit. Network compression, billing, function duration and actual credit use are unmeasured. Cold starts were outside the timed browser and database samples. Careers throughput bounds one local shape up to 100 concurrent allocations. Daily active users are a volume estimate and do not predict peak concurrency. Unseen-inventory bursts, writer contention, large offsets, concentrated game traffic and provider or database capacity can affect hosted performance.

## Testing and reliability

- The broad Node test run moved from 102/108 to 103/109 passing files. The same six baseline failures recurred in `dashboard-display-cache`, `homepage-seo`, `referral-claims-migration`, `roadmap-http` (local HTTP prerequisite), `roadmap` and `treasury-security-api` (module loader). No new broad-suite failure remained. Initial browser runs exposed ambiguous or mismatched promotion test selectors. The full fixture passed after scoping the selectors to their corresponding sections.
- TypeScript, lint and both isolated production-mode Next builds passed. The builds used synthetic project configuration. The deployed Netlify runtime, cold starts and hosted adapter behavior remain unverified.
- Node tests covered source contracts for auth/session, maintenance guards, wallet, entitlements, chat, prompts, games, stake, payments, withdrawals, referrals, community tasks, notifications, email and administration. The paired Chromium fixture used a mocked session and matched API responses. OAuth with Google, real registration and password reset, actual email delivery, and a complete browser walk through every unrelated feature require a confirmed isolated hosted environment.
- Careers isolated SQL and native concurrency, promotion and email fixture SQL, and native Diamond Flip accounting/recovery checks passed. No test used real balances, real financial operations, live external mail recipients or production concurrency traffic.

The attribution lifecycle test runs with `node --experimental-strip-types --test tests/performance-optimization.test.mjs`. The SQL sample runner is `node tests/approved-performance-db.mjs` with `PERFORMANCE_PGLITE_MODULE` pointing to an installed PGlite module. The Careers comparison uses `npm run test:careers-db` with that module supplied as `CAREERS_PGLITE_MODULE`, a local PostgreSQL binary directory in `CAREERS_POSTGRES_BIN` and `CAREERS_PERF_COMPARE=1`. Run the paired browser harness with `node tests/performance-requests.browser.mjs`, loopback-only `CAMPAIGNS_TEST_ORIGIN`, and `PERFORMANCE_BASELINE=1` for the baseline build. The browser harness uses Playwright and accepts a local installation through `CAMPAIGNS_BROWSER_MODULE`.

## Deployment and rollback

**Readiness is limited to isolated validation.** The candidate has not been pushed, merged, deployed or applied to a remote database. Staging requires separate Supabase browser and server project identities, Auth callbacks, fixtures and permitted provider settings. Existing Next.js and worker configurations need no code changes for the optimization. The separate framework upgrade and previously documented financial release conditions still need their own verification.

1. Replay the existing migration sequence in the isolated project, including the baseline Careers recovery migration `202611270001`. Apply `202611280001_careers_allocation_lock_scope.sql`, `202611280002_admin_promotion_pages.sql` and `202611280003_email_campaign_status_pass.sql` in order. Verify grants and schema cache before exposing the promotion app.
2. Deploy the candidate only in the confirmed isolated context. Verify browser and server identity, sign-in, account switching, maintenance, wallet synchronization, Careers allowances and writer races, promotion mutations and history, and game settlement/recovery with synthetic accounts. Exercise email and scheduled recovery in the isolated context using controlled invocation and fixture delivery. Collect warm and cold telemetry, latency, queue age, claim count, duplicate processing, error rate and workload per worker.
3. Roll back PERF-001 by reverting the client attribution controller integration and notification remount. Roll back PERF-002 with a forward migration restoring the `careers_available_jobs()` definition from `202611270001`. Roll back PERF-004 by reverting its API and UI together before dropping the additive RPC in a forward migration, if removal is needed. Roll back PERF-005 by reverting its client request coordination. Restore the baseline `sync_email_campaign_statuses()` definition in a forward migration for the email change. The SQL rollbacks replace definitions or remove the new read-only RPC and require no rewrite of history.
4. Evaluate each change independently if staged metrics show settlement or email delays, reconciliation failures, inconsistent balances or entitlements, duplicate processing, cross-account state, authorization regressions or increased error rates. Compare equivalent workloads before release and preserve the established financial recovery and delivery deadlines.
