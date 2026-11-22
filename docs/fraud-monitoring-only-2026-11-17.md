# AI EARN fraud monitoring — local implementation, 17 November 2026

## Mandatory boundary

Fraud detection may observe, calculate, associate accounts, report and notify. It may not enforce. This requirement supersedes every enforcement suggestion in the original fraud specification, including any proposed future automatic enforcement stage.

The feature contains no account suspension, ban, login gate, CAPTCHA, reward adjustment, payout hold, withdrawal decision, balance transfer or enforcement callback. An investigation decision changes only an investigation record. Staff must use the separately authorized existing admin tools for any operational action, with their existing permissions, confirmation and MFA requirements. Alerts never authorize those actions.

## Repository audit and scope

No fraud engine, risk-score gate or fraud dashboard existed in this checkout. Existing `fraud_reversal` accounting categories are historical, separately authorized admin operations; they were preserved. The checkout already contained unrelated AI knowledge and roadmap edits, which were preserved.

The inspected architecture uses Supabase Auth verification through `src/lib/supabase/server-auth.ts` and `src/lib/admin/auth.ts`; existing browser signup/login and CAPTCHA validation remain separate. `admin_user_is_restricted` and maintenance settings gate existing account operations. Staff resolve through `admin_staff_roles`, configured primary-admin email checks and existing session verification.

Chat reserves eligibility using `reserve_eligible_chat_request` and mints after completion through `complete_eligible_chat_reward`. `diamond_wallets` and existing ledgers remain authoritative. Referral recording, daily settlement and authenticated claims remain unchanged. Captured payment intents and verified Solana USDC payments activate subscriptions through their existing functions. Tasks and quests use `earning_command`; games use their existing Prediction and Diamond Flip functions. `submit_withdrawal` reserves diamonds under the existing validation and idempotency rules; existing payout workers handle review, verification, finalization and refunds.

The audit found no existing fraud enforcement integration to remove. The main implementation concern was preventing a new monitoring dependency from entering those transactional paths. This implementation adds no such dependency and makes no claims of a comprehensive penetration test or production vulnerability assessment.

The initial implementation used explicit staff inspections. The automatic path is documented below.

## Architecture and collection

1. A primary admin explicitly inspects an account UUID in `/admin/fraud`.
2. `fraud_sample_activity` reads a limited 30-day sample of committed authoritative activity.
3. A deterministic TypeScript evaluator generates explainable findings, scores and direct associations.
4. `fraud_save_assessment` commits the findings, source references, deduplicated alerts and audit records together.
5. Staff review cases in `/admin/fraud` or `/moderator/fraud`. Moderators can access only assigned cases. Assignment, review and status changes require staff authority and a reason, and use optimistic version checks.

Sources currently collected:

| Category | Existing source | Recorded observation |
| --- | --- | --- |
| Conversations | `eligible_chat_earning_events` | Committed rewarded conversations |
| Referrals | `referral_reward_ledger` | Settled ledger event type |
| Tasks/quests/community tasks | `earning_claims` joined to `earning_entitlements` | Committed claim |
| Diamond Flip | `diamond_flip_flips` | Recorded state at inspection |
| Prediction | `prediction_entries` | Committed game entry |
| Payments | `crypto_payments` | Recorded attribution/verification state |
| Withdrawals | `withdrawals` | Recorded withdrawal state |

Events contain a stable source key, account ID, category, source ID, timestamp and observed outcome. They do not copy chat messages, task proof, destinations, IP addresses, cookies, tokens, secrets or unrevealed game seeds. Payment source IDs can be public on-chain signatures and are restricted to authorized investigators. Observed states are snapshots, not a reconstruction of every intermediate state transition. Original financial records remain the authoritative recovery source.

Each source contributes at most 100 observations per inspection, for at most 700 event records. Association analysis examines at most 20 recent subject withdrawal records and at most 20 matching records per destination, retaining at most 20 directly related accounts. Reward timing uses at most 100 completed events per sampled account. Indexes support withdrawal-destination and payment-user reads; existing user/time indexes support other sources. A sample is always labeled incomplete. Case histories show the latest 100 records.

## Scoring and false positives

| Rule | Points | Evidence and limitations |
| --- | --- | --- |
| Shared withdrawal destination | 15 | Direct source records within 30 days; a weak lead compatible with shared custody and household wallets |
| Coordinated completed rewards | 40 | Subject and at least two directly linked accounts complete rewards within five seconds on at least three distinct UTC days; timing remains an inference |
| Linked referrals | 30 | At least two destination-linked accounts also have direct active referral relationships with the subject |
| Linked creation timing | 15 | Subject and at least three directly linked accounts were created within one hour; a weak historical fact |

Scores are capped at 100. High severity requires at least 65 points and three evidence families; critical requires at least 85 points and three families. None of these thresholds are operational eligibility rules. Findings describe hypotheses and source IDs, not proof of fraud or a calibrated probability.

There is no graph transitive closure. An account linked only through another account is excluded. Destination observations older than 30 days are excluded from new samples. Shared networks, shared devices, short/repeated questions, accessibility tools, daily allowance exhaustion and winning streaks are not scoring rules. There is no extra conversation-quality gate.

Identical finding fingerprints do not generate repeat alerts or reopen dismissed cases. Changed evidence creates a new assessment audit entry and may reopen the investigation for review. Reopening an investigation has no operational effect. A zero-score inspection is recorded as resolved. Evidence is retained in assessment history; raw source event observations expire after 90 days, with at most 1,000 expired observations deleted per explicit inspection. Cases and audit history require a separately reviewed archival policy before broad rollout; they are not automatically deleted.

## Authorization and database isolation

`202611170001_fraud_monitoring_only.sql` creates private monitoring tables and a `NOLOGIN NOINHERIT` monitoring role. The role receives selected operational reads and monitoring-record writes only. It has no wallet access, operational table mutation privileges, privileged-role membership, RLS bypass or permission to execute the tested account, financial, reward, task and game mutator functions.

Operational tables receive SELECT-only policies for this role. Existing policies, function definitions, business triggers and financial calculations are unchanged. Monitoring data has RLS enabled, no browser grants and no service-role direct table access. Fixed service-only RPCs run with the limited role's authority and independently verify staff roles. No arbitrary SQL or caller-selected RPC execution is exposed. Monitoring audit rows are append-only for the monitoring role. Monitoring tables have no foreign keys into operational tables, so they cannot prevent operational account deletion.

The API uses the existing verified management context, including primary-admin email verification and existing account restrictions. Primary admins inspect and assign cases; moderators review only assigned cases. The database also checks those case assignments for details, lists, metrics, alerts and review actions. Public users and the AI knowledge assistant receive no monitoring data or new retrieval capability.

## Failure behavior and recovery

The authenticated activity endpoint runs monitoring work independently of account and financial operations. Financial RPCs, authentication, workers, and business triggers have no monitoring dependency. Existing mandatory authentication, rate, CAPTCHA, validity, balance and idempotency checks remain intact.

Monitoring errors return a monitoring-only error to staff and log a fixed diagnostic with duration, without request contents or evidence. An inspection that fails before saving can be retried from committed activity. Stable keys and transactional finding persistence make retries safe. There is no new recurring function or retry daemon. Recovery covers the bounded 30-day source window and retained authoritative records; it does not claim complete historical backfill or recovery of unrecorded failed attempts.

Fraud alerts use the existing admin navigation refresh cadence of 60 seconds. Their unread state is independent for each authorized investigator; opening a case marks its existing alerts read. Monitoring notification failures fall back independently and do not fail the other notification categories. The feature does not increase polling frequency.

## Verification

- `npm run test:fraud`: three test files, ten named test cases covering scoring, weak evidence, direct links, mutation boundaries, migration role membership, the Auth boundary, API authorization, safe error diagnostics, rejected enforcement actions, real session/chat/wallet handlers with mocked upstream services, and unchanged existing admin restrictions.
- Disposable PostgreSQL: the complete prior migration chain and the monitoring migration install under PGlite with an Auth schema fixture. Before/after function and trigger definitions and financial snapshots match. The limited role cannot mutate operational tables or execute the tested operational mutators. Browser access, assignment boundaries, optimistic review versions, audit permissions, deduplication and per-reviewer unread behavior are checked.
- The same actual production SQL scenarios run before installing monitoring, with a persisted 100/100 critical assessment, and while the monitoring schema is renamed to simulate an outage. Outcomes match for account restriction state, conversation reservation and minting, original daily-cap exhaustion, captured deposit approval and subscription activation, referral settlement/claim, task claim, Diamond Flip participation preparation, Prediction entry, withdrawal reservation/status, and available/reserved wallet balances.
- Loopback browser fixtures cover primary-admin and moderator case review, false-positive dismissal, outage feedback, absent enforcement controls, and layout at 390px dark and 1280px light.
- Fifteen existing authentication, CAPTCHA, RBAC, endpoint authorization, financial guard, wallet, subscription, referral, payment, redemption, reward allocation, task, game and knowledge API test files passed.
- Typecheck and production build passed. ESLint passed with the existing `ManagementPage.tsx` image optimization warning.

These tests do not validate deployed Supabase Auth, hosted PostgREST grants, live Solana transactions, real users, production query plans, large-volume contention or production latency. Browser APIs are intercepted fixtures. PGlite uses real PostgreSQL semantics but is not a hosted Supabase project.

Reproduce the database and browser tests with optional tools, isolated from the application dependencies:

```bash
npm install --prefix /tmp/aiearn-fraud-tools --ignore-scripts --no-audit --no-fund @electric-sql/pglite@0.5.16 playwright
FRAUD_PGLITE_MODULE=/tmp/aiearn-fraud-tools/node_modules/@electric-sql/pglite npm run test:fraud-db
# Start a reviewed local build on loopback, then:
FRAUD_BROWSER_MODULE=/tmp/aiearn-fraud-tools/node_modules/playwright/index.mjs npm run test:fraud-browser
```

The local verification used an already available PGlite/Playwright installation in `/tmp`. An attempted repository dev-dependency install could not resolve the registry, so no new dependency or lockfile change was added. Browser execution requires installed Chromium and its system libraries.

## Costs and limitations

There are zero additional monitoring requests, queries or writes per ordinary user transaction, and no added Gemini or external fraud-service calls. Each explicit inspection makes one source-sampling RPC and one persistence RPC, in addition to staff authorization and dashboard refreshes. Existing admin notification polling adds one count RPC per refresh. Storage grows with distinct sampled source observations, changed finding snapshots, cases and reviewer audit entries. Exact hosting charges and production latencies were not measured; no dollar estimate is asserted.

Not yet implemented from the larger specification: scheduled population-wide processing, registration/login/failed-request observations, device or network association, task-proof reuse analysis, conversation-content similarity, coordinated payout timing, replay-attempt analytics, username/address search, configurable weights, complete cluster exposure totals and full list pagination. The primary admin can now explicitly scan all accounts from the dashboard; that scan uses cursor-paged batches and bounded per-account samples. No fingerprinting identifiers or IP collection were introduced. The current UI deliberately labels bounded samples and avoids presenting partial financial totals as complete exposure.

Financial hardening proposals remain separate work. Automatic enforcement, payout holds, CAPTCHA escalation and score-based eligibility changes are prohibited under this feature; they are not a deferred activation switch.

## Exact implementation files

New: `src/lib/fraud/core.ts`, `src/lib/fraud/server.ts`, `src/lib/fraud/diagnostics.ts`, `src/app/api/admin/fraud/route.ts`, `src/components/admin/FraudMonitoringPanel.tsx`, `supabase/migrations/202611170001_fraud_monitoring_only.sql`, `supabase/migrations/202611170002_fraud_monitoring_auth_boundary.sql`, `tests/fraud-monitoring.test.mjs`, `tests/fraud-api.test.mjs`, `tests/fraud-user-access.test.mjs`, `tests/fraud.browser.mjs`, `scripts/test-fraud-monitoring-db.mjs`, and this report.

On-demand full account scan adds `supabase/migrations/202611170003_fraud_inspect_all_users.sql`. It exposes a primary-admin-only, cursor-paged account UUID reader capped at 25 rows per API request (database allows at most 50). The browser continues until the database returns an empty/short page and shows inspected-account progress. Each account is processed through the existing bounded sample and idempotent finding writer. There is no schedule or transaction-path dependency. A failed batch stops the scan with its cursor progress visible; rerunning starts from the beginning and stable evidence keys/finding fingerprints make retries safe.

Integration edits: `package.json`, `src/components/App.tsx`, `src/components/admin/ManagementPage.tsx`, `src/components/admin/AdminNavBadge.tsx`, `src/hooks/useAdminNavigationNotifications.ts`, `src/app/api/admin/navigation-notifications/route.ts`. Existing unrelated changes in shared files were retained. No user transaction handler was changed for this feature.

## Staging and release instructions — not executed

1. Review the local diff and run the tests above. Use an isolated staging Supabase project with the full prior migration chain. Never run the disposable test script against a remote database; it accepts no database URL.
2. Review `202611170001_fraud_monitoring_only.sql`, including custom-role creation, Auth SELECT policy, function ownership transfer and private-schema grants against that project's migration-role permissions. Apply only this reviewed migration through the separately approved staging migration process; use schema comparison and privilege checks to verify that operational function and trigger definitions remain unchanged.
3. With synthetic, independently eligible staging accounts, inspect a corroborated cluster and a legitimate shared-wallet group. Confirm source records, explanations, alert deduplication, assignment boundaries, staff role revocation, false-positive dismissal, concurrent review conflicts and no operational changes.
4. Re-run existing authenticated chat, daily limit, referral, task, game, deposit and withdrawal flows with scores at 0 and 100. Verify the same ledgers and available/reserved balances. Disable monitoring RPC access and repeat. Verify ordinary users cannot invoke fraud RPCs or select private tables through PostgREST, and the public assistant cannot retrieve private evidence.
5. Measure query plans, sample latency, administrative request durations, index-build impact and event/audit growth on representative staging volumes. Agree the case/audit archival policy and operational ownership before broad monitoring use.
6. Deploy only through the existing separately approved release process. To disable monitoring, remove access to its staff UI/RPCs; business activity requires no rollback or hold release. Preserve investigation/audit data during any approved rollback. No deployment, remote migration, push or merge was performed here.

## Migration ownership permission fix

The first remote push reported `must be able to SET ROLE "aiearn_fraud_monitor"` while transferring function ownership. Earlier local tests used a superuser and missed this hosted migration-role constraint. PostgreSQL requires the transferring role to be able to SET ROLE to the new owner, and requires the new owner to have CREATE on the schema. On PostgreSQL 16+, the automatic membership received by a non-superuser role creator has SET disabled. See [ALTER FUNCTION](https://www.postgresql.org/docs/current/sql-alterfunction.html) and [role attributes](https://www.postgresql.org/docs/18/role-attributes.html).

The corrected migration temporarily grants the newly created monitoring role to the current migration user. On PostgreSQL 16+ it explicitly enables SET and disables INHERIT; earlier versions use the compatible membership grant. It finalizes all RPC execution grants while the migration user still owns the functions, transfers ownership, and revokes both the temporary schema CREATE privilege and the temporary role membership before commit. The monitoring role never receives membership in the migration role or service role.

The disposable database test now applies the entire monitoring migration as a non-superuser with CREATEROLE and the required source-table/schema grant authority. It verifies all six RPC owners and execution permissions, removal of temporary SET access, and unchanged runtime monitoring-only boundaries. Twelve PostgreSQL checks pass, including the 100/100 score and outage scenarios.

The migration is wrapped in BEGIN/COMMIT, so the reported failed push should roll back its changes. Retry the normal `npx supabase db push` using the corrected file. Do not mark the failed migration as applied or manually grant operational roles to the monitoring role. If the retry reports a pre-existing object, inspect the linked project's migration history and object state before making a repair. The agent did not reconnect to or modify the remote database for this fix.

## Follow-up for the unavailable dashboard

A subsequent read-only diagnostic against the configured database returned SQLSTATE `42501`, `permission denied for schema auth`, for both `fraud_dashboard` and `fraud_sample_activity`. No findings, investigations, account records or financial records were written by that diagnostic. The current migration-only custom-role setup could not use the Auth schema in that environment. An isolated regression also demonstrated that existing source-table RLS policies referencing `auth.uid()` require this access during query planning.

`202611170002_fraud_monitoring_auth_boundary.sql` repairs an already installed monitoring system without broadening the runtime monitoring role's Auth permissions:

- The private staff guard reads the trusted PostgREST JWT claims setting directly, retaining the service-role and staff-role checks.
- A private `STABLE SECURITY DEFINER` sample helper uses the migration role's existing source access. It contains only fixed, bounded reads and the primary-staff check. It returns the same whitelisted observation metadata; no caller-selected SQL or mutation actions are accepted. The limited monitor role can execute this helper but cannot alter it. Browser roles and the service role cannot invoke it directly.
- The public sampling RPC remains owned by the limited monitor role and delegates to this helper. This avoids changing existing RLS policies or granting authenticated/service role membership to the monitor. Other public monitoring RPCs retain their limited owner and authorized-staff checks.
- Temporary SET membership and public-schema CREATE access are used only to replace the existing monitor-owned wrapper, then removed. RPC execution ACLs are reasserted as the actual owner.

The database regression now denies Auth-schema usage to the monitor, reproduces the dashboard failure, applies the follow-up as a non-superuser, and verifies dashboard, source sampling, saving and investigation review. All thirteen database checks pass, including the unchanged 100/100-risk and outage scenarios. The bridge's body is also checked for absence of mutation statements or dynamic SQL.

The API now preserves safe database error classifications: missing migrations and insufficient permissions produce distinct staff-facing codes with a request reference. Logs contain only a fixed operation name, request reference, SQLSTATE, HTTP status and elapsed duration; raw SQL errors, evidence, account IDs and credentials are excluded. The admin panel displays a migration/permission repair message instead of only `FRAUD_MONITORING_UNAVAILABLE`.

For the existing deployment, run the usual reviewed `npx supabase db push` and confirm that **202611170002_fraud_monitoring_auth_boundary.sql** is included. Refresh monitoring after it succeeds. The database repair preserves existing public RPC signatures, so it works with the current deployed API. The clearer diagnostics require the updated application code to be released through the normal process. No remote migration or deployment was performed by the agent.

## Risk-sorted investigation pages

The dashboard now requests 20 investigations per page through `fraud_dashboard_page`. Cases are sorted by score descending, then most recently updated, with a stable ID tie-breaker. The page query and counts are restricted to cases the current staff member may review. The UI provides Previous and Next controls and shows the current page and total count. This affects only investigation display and adds no enforcement path. Apply `202611170004_fraud_case_risk_pagination.sql` and release the corresponding application code together; this does not replace or alter the full-account scan migration.

## Automatic monitoring from authenticated activity

The original dashboard and unread-count RPCs only read cases. Manual UUID inspection and the staff batch scan were the only paths that sampled activity and saved assessments. The original investigator-initiated assessment also used a withdrawal match to select related accounts for its corroboration summary. The automatic engine evaluates each rule on its own evidence. The read-only primary-admin account comparison shows registration, direct referrals, withdrawal matches, retained network matches, bounded committed activity, and independent findings that involve both accounts. The username availability and email action routes use network indicators for rate limiting. Those indicators provide no verified account-linked IP history for fraud monitoring.

Shared IP is an independent informational finding with zero risk points. The Netlify edge function reads the platform client IP, normalizes the address, discards special-use and configured infrastructure ranges, and generates a keyed identifier. It signs the identifier for the authenticated request. The Next.js route verifies that signature and ignores forwarding headers. Exact IPv6 addresses are used so devices on a common prefix are not grouped. Staff evidence contains account names, UUIDs, timestamps, and pseudonymous observation event references. [Netlify Edge Functions API](https://docs.netlify.com/build/edge-functions/api/#ip)

Each address episode has a single case. Repeat observations refresh evidence at most once per account and address per minute. A distinct account can reopen a dismissed case. If the whole address has gone unobserved longer than the window, a later match starts a new episode. Observations within five minutes are marked as near in time. Historical matches carry the same informational classification because households, carriers, and reassigned addresses can all share an address. Staff views expire when fewer than two recent accounts remain. Network evidence is eligible for physical deletion 30 days after its last observation and is purged in bounded batches during activity. Expired evidence stays hidden when there is no activity to drive cleanup.

Before enabling the feature, apply both November 20 fraud migrations in staging and configure `FRAUD_MONITORING_ENABLED=true` in the Functions environment. Set the same dedicated `FRAUD_NETWORK_HMAC_KEY` for the Netlify edge and Next.js server using the deployment secret store. Generate 32 random bytes encoded as 64 hex characters, with a separate value for each environment. Keep the value out of client environment variables, logs, and version control. Set `FRAUD_NETWORK_EXCLUDED_CIDRS` to the addresses or CIDRs for any ingress proxy or gateway observed by Netlify. Validate the origin path and the exclusions before enabling collection. `FRAUD_NETWORK_WINDOW_HOURS` defaults to 168 and accepts integers from 1 through 720. Rotate the key in both runtimes together. A new key starts a fresh correlation history while evidence under the old key ages out.

The primary-admin health section reports recorded successes, failures, and newly created or reopened findings. A complete database outage is visible in server diagnostics because the database cannot record its own failure. Existing authenticated activity sends a bounded monitoring RPC. Indexed committed sources are evaluated for each active account at most once every 15 minutes. Specific authenticated rejection or verification paths report attempt metadata through the existing request lifecycle. The application stays responsible for its original decisions and money movement. Notifications use the existing admin inbox count and refresh.

## Independent rule coverage

All supported conditions create their own case and notification. Case references identify the rule, affected accounts, evidence IDs, time and confidence. A stable case key deduplicates repeated observations of the same group or source. Investigators can correlate findings with the two-account comparison. Confidence describes the recorded evidence. High-confidence security alerts still require human investigation.

| Category | Trigger and evidence | Confidence and coverage limits |
| --- | --- | --- |
| Shared IP | Independently authenticated observations at the same exact public address within the configured window. | Informational. Network evidence starts at enablement. Near-time proximity, household sharing and carrier gateways cannot identify an individual. |
| Shared device | No trusted, durable device identifier exists in the allowed application evidence. Session IDs and CAPTCHA tokens serve other purposes. | Unsupported. There is no collection or historical backfill. |
| Shared withdrawal destination | Recent submitted withdrawals from two or more accounts name the same Solana destination. The case stores withdrawal references and account IDs. | Informational. Uses 30 days, the subject's last 20 withdrawals and up to 50 matching records per destination. Shared custodial wallets are possible. |
| Conversation and diamond reward farming | Committed rewarded conversation timestamps show at least six gaps in the same tenth-second range from 1 to 20 seconds on each of three UTC days. | Low. Checks at most 150 records over 14 days. Automated timing is a hypothesis. Chat text and non-rewarded conversations are outside this rule. |
| Referral farming | At least three direct active referrals were attributed within the same ten-minute UTC bin. Their registrations are within an hour of attribution and each begins earning chat rewards within an hour of attribution. | Low. Checks up to 100 recent relationships per referrer, with a 30-day lookback. Legitimate promotion can create a burst. |
| Task and quest abuse | A rejected submission repeats an existing public proof key within the same campaign, or an X task submission repeats another account's post for the same task. | Moderate. Uses exact existing proof keys and cross-account ownership. It stores the source submission ID. Free-text similarity and cross-campaign proof comparisons are unsupported. |
| Game settlement and wager anomalies | A recorded Diamond Flip worker failure or later authenticated activity finds an accepted wager at least 15 minutes old with at least three settlement attempts. A rejected Prediction entry also triggers when an existing wager key is presented with a different number or round. | Moderate. A stalled settlement may be operational. Wager detection covers the observed Prediction conflict path. |
| Payment and invoice manipulation | A finalized signature already attached to another account is presented on an authenticated invoice claim. A rejected creation request supplies an invoice key bound to a different account or plan. | High for the cross-account verified signature and moderate for the key conflict. Unverified transactions and past rejected attempts are outside the evidence. |
| Withdrawal anomalies | A payout worker outcome or later authenticated activity finds a recent committed withdrawal in reconciliation-required or failed-review status. | Moderate. This may indicate a payout operations issue. A normal pending review is not an anomaly. |
| Reward replay and eligibility | Completed chat request references conflict with the committed rewarded account or conversation. A rejected claim refers to an entitlement assigned to a different account. | High. Ordinary same-account, same-conversation retries and valid idempotent claims produce no alert. |

Committed rules evaluate activity when the affected account next sends authenticated activity. In supported runtimes, submitted withdrawals and existing payout or settlement workers also emit bounded post-commit signals. Direct database edits and other uninstrumented operations are picked up on later authenticated activity. Staff inspections still use bounded source history. Attempt coverage starts with the new request hooks. Missing device history, unobserved attempts, and discarded network observations cannot be reconstructed.
