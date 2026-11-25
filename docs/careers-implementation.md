# AI EARN Careers implementation and release report

## 1. Executive summary

The Careers feature is in the `feature/ai-earn-careers` worktree. It adds an authenticated workspace, a public landing page and super-admin controls. The implementation starts in Coming Soon. The production operations switch and both provider settings default to off. This branch is a staging candidate and requires the verification listed below before activation.

## 2. Implemented functionality

The dashboard shows Full Chat, Careers and Earn More in that order, with icons above labels and the existing Earn More unread indicator. The workspace loads data for Discover, My CV, My Jobs or Profile as each section opens. It supports a seven-step questionnaire, saved drafts, reviewed PDF imports, one-time registration, CV generation and editing, PDF downloads, provider discovery, tracked applications, feedback and independent career-data deletion.

The application uses the existing session, layout, theme, staff roles, origin controls, notification table and Gemini configuration. It includes no scheduled job scanning or provider polling.

## 3. Architecture

Next.js renders the public page and hosts the private API routes. The dashboard is loaded on the Careers route. PDF.js and PDF-Lib load when a user chooses to import or download. The server uses Zod for input and model-output validation and Supabase service RPCs for persistence. PDF.js extracts text in a same-origin browser worker. PDF-Lib embeds a selectable-text font and paginates CV content locally.

The application reads Careers business settings from one database row. Authenticated users reach private records through server-side owner-scoped RPCs. The browser receives the authenticated user's data and approved aggregates through separate routes.

## 4. Source inventory

- `src/components/careers/` contains the workspace, questionnaire, administration panel and styles.
- `src/lib/careers/` contains shared schemas, PDF handling, Gemini integration, provider adapters, ranking and the server bridge.
- `src/app/careers/`, `src/app/api/careers/` and `src/app/api/admin/careers/` contain the landing page, private workspace metadata and APIs.
- `App.tsx`, `ManagementPage.tsx`, the root layout, homepage, sitemap, robots and middleware connect the feature to existing navigation, authentication and SEO.
- `scripts/prepare-careers-pdf.mjs`, `public/careers-assets/`, the package manifests and `.env.example` contain build and environment support. The PDF worker and mapping assets are generated from the installed package.
- `tests/careers.test.mjs`, `tests/careers.browser.mjs`, `tests/sql/careers.sql` and `tests/sitemap.test.mjs` cover the new contracts.

## 5. Database migrations

| Version | Purpose |
| --- | --- |
| 202611260001 | Settings, entitlements, profiles, drafts, CVs, jobs, discoveries, operations, feedback, provider metrics and private bucket. Adds Careers to global burn and reservation reconciliation. |
| 202611260002 | Owner-scoped read and mutation RPCs, provider budgets/cache, approved public statistics and audit-backed administration. |
| 202611260003 | Private file reservations and cleanup, transactional upload registration and extraction throttling. |

Career history uses indexed user and status pagination. Structured profile sections are stored as bounded JSON with application validation. Career entitlements, operation records, discoveries, and applications have independent keys.

## 6. RLS and Storage

Every Careers table has RLS enabled with no direct public or authenticated access. Public RPC definitions revoke execute from public, anonymous and authenticated roles. Only the server uses service credentials. The CV bucket is private and uses server-issued owner-prefixed random object paths. A verified owner can request a 60-second signed download link. Old files stay attached until their replacements are stored and confirmed.

Object deletions have durable cleanup records. Failed deletions are retried when the owner revisits Profile. Automatic account-wide storage cleanup and the response to a permanent Storage deletion failure still need an operational process before launch.

## 7. Diamond accounting

Profile registration saves an entitlement, updates the existing wallet and records a complete burn in one transaction. Recreating a deleted profile reuses the entitlement. A generation or scan reserves the configured fee in the existing wallet. A unique operation and per-user database lock prevent overlapping reservations. The finalizer uses a lease and saves successful output and the burn together. Empty and failed operations release the full reservation. Expired leases are released when queried or before the next relevant operation. Late completion cannot burn an expired reservation.

The established public burn total includes completed Careers operations once, and the supply reconciliation includes open Careers reservations. Careers does not change reward, staking, or referral logic. The current profile deletion pathway retains minimal operation records and the registration entitlement.

## 8. External providers

- Jooble Nigeria uses the regional REST endpoint with an NG-issued server key. Search sends a job term and Nigerian location. The free quota documented by Jooble is capped locally at 100 requests per UTC day. Jooble responses are kept out of the shared recent-response cache.
- Himalayas uses its filtered remote jobs endpoint and a server-side bearer key. Original supplied application URLs and linked source attribution are preserved. Remotely restricted jobs are filtered by the worker's country or explicit relocation preference. A small shared cache uses a bounded lifetime, and known expired matches are excluded.
- Adapters issue bounded, timed requests only from a user scan. Concurrent identical searches share an in-process request. Usage, failures, time and cache hits are tracked by provider and UTC day.

References: [Jooble REST API](https://jooblehelpcenter.freshdesk.com/en/support/solutions/articles/60001448238-rest-api-documentation), [Himalayas API](https://himalayas.app/docs/remote-jobs-api), [Himalayas terms](https://himalayas.app/terms).

## 9. Environment configuration

| Variable | Purpose |
| --- | --- |
| `JOOBLE_NG_API_KEY` | Regional partner credential. Store in the server Functions scope. |
| `HIMALAYAS_API_KEY` | Himalayas credential. Store in the server Functions scope. |
| `CAREERS_OPERATIONS_ENABLED` | Deployment switch for live operations. Leave false on production until activation. |
| `CAREERS_STAGING_ACCESS` | Enable staging tester access on a branch deploy or deploy preview. |
| `CAREERS_STAGING_TESTERS` | Comma-separated Supabase user IDs allowed to access disabled functionality on staging. |

The existing `GEMINI_API_KEY`, `GEMINI_MODEL`, and Supabase variables are reused. The Next build captures the Netlify deploy context. Use `npm run build` so the pinned PDF worker is staged before compilation.

## 10. Provider operation and data handling

Add the corresponding server-side API key and enable the provider under **Admin → Careers**. A missing key leaves the provider unavailable for scans. Successful scans use the configured Diamond fee and existing delivery and settlement rules.

Himalayas listings retain the supplied application URL and linked source attribution and are kept within AI EARN. The shared response cache has a ten-minute lifetime. Expired listings are excluded from discovery, and expired application-history entries hide the provider description, salary, skills and application link. Jooble uses the original listing link, credits Jooble Nigeria and skips the shared response cache.

## 11. Matching and deduplication

The deterministic matcher starts with skills 40%, title 25%, experience 15%, location 15% and education 5%. It normalizes available inputs, filters known mandatory restrictions, and reweights fields with usable evidence. A percentage means estimated profile compatibility. Work permission, sponsorship and timezone are surfaced for confirmation when unavailable. Provider identity and canonical application URLs are deduplicated both before and during database delivery. The matcher deliberately avoids merging merely similar company/title records across providers. Cross-provider aliases with distinct URLs can therefore still represent the same vacancy.

## 12. Public discovery and SEO

The server-rendered `/careers` page includes metadata, a canonical URL, sharing metadata, WebPage structured data, pricing, membership limits, genuine aggregates, consented testimonials and FAQs. The homepage links to it. The sitemap lists only the main Careers landing page. Robots rules exclude the workspace and APIs, and workspace metadata requests no indexing. The public page performs one cached statistics read and does not fetch job providers or Gemini.

## 13. Administration

Open **Admin → Careers** with a super-admin MFA session. Set feature state, fees, tier limits, provider state and request budget, PDF limits, and provider timeout. Confirm changes with an audit reason. The overview includes successful, empty and failed operation counts, Careers burns, provider activity and feedback. Reviews require consent and moderation before publication. Use the existing administrator Notifications workflow to send Careers announcements or availability updates.

## 14. Automated verification

- Careers unit tests check required fields, provider selection and normalization, unsafe links, ranking and eligibility, selectable multi-page PDF export, and private/public route contracts. The provider API fixture also exercises both provider requests through the admin, scan and financial finalization endpoints, including missing keys, disabled providers and exhausted quotas.
- The SQL fixture runs all three migrations against an isolated PostgreSQL engine with stubbed upstream relations. Assertions cover insufficient balance, stale fees, duplicate keys, single-flight exclusion, open reservation reconciliation, full burns, failed and empty releases, late completion, every tier and expiry, private access, upload replacement metadata, explicit application counts, feedback, deletion and free recreation.
- Type checking, lint and the optimized build passed. The full Node regression run passed 96 of 104 test files. The eight failures also reproduce at the original branch head: dashboard-display-cache, Diamond Flip deployment and history, homepage SEO, referral claims migration, roadmap HTTP and content, and treasury security API. The Careers and updated sitemap suites passed.
- Reproduce locally with `npm run test:careers`, `CAREERS_PGLITE_MODULE=/path/to/pglite/dist/index.js npm run test:careers-db`, and `npm run lint && npm run typecheck && npm run build`. The database harness creates an in-memory database using fixture upstream relations.
- The SQL fixture exercises single-flight semantics. Independent sessions racing on a real Supabase/PostgreSQL deployment still require staging validation.

## 15. Staging verification

The branch has not been deployed. Live authenticated Supabase Storage, provider requests, Gemini requests and a shared Netlify staging run remain pending. Loopback Chromium verified the public HTTP response, canonical tag, sitemap, robots rules and unauthorized API responses. At 360 px in dark mode and 1280 px in light mode, it verified dashboard button order, no Careers API calls on the dashboard, PDF text extraction with the real browser worker, draft resume, explicit registration confirmation and responsive layout. Authentication, registration and Gemini responses in the browser harness use fixtures.

Run the browser suite with an installed Playwright and Chromium, a loopback build with synthetic public Supabase configuration, and `CAMPAIGNS_TEST_ORIGIN=http://127.0.0.1:3107 npm run test:careers-browser`. `CAMPAIGNS_BROWSER_MODULE` can point to a separately installed Playwright module.

## 16. Measurements

The PDF unit test exercised a long document by generating and extracting selectable text in approximately 0.8 seconds on the development host. The local browser process measured about 305 ms across the public HTTP and authorization smoke checks. This includes the PDF library imports in the test process. The optimized build reported 96.6 kB of first-load JavaScript for the public route. Production cache latency, provider latency, scan latency and query plans under realistic load have not been measured.

## 17. Security findings and safeguards

Private routes verify the user and ignore client-supplied account identities and tiers. State-changing routes require the existing mutation-origin check. Staff writes require super-admin MFA and record an audit event. PDF files are bounded and checked for extension, MIME, magic bytes and page count. PDF.js runs locally and model prompts treat document contents as untrusted. Extracted models are parsed with a strict schema. CV generation rebuilds factual sections from structured records and rejects unsupported numeric claims in AI rewrites. The user reviews the draft before using it. Provider HTML is treated as text and application URLs must use HTTPS.

## 18. Known limitations

- The initial adapters use one request per selected provider and one primary title/location. Broader geographies, combining multiple titles per provider, and more fine-grained rate-limit backoff need live validation and tuning.
- Provider listings do not reliably carry structured mandatory qualifications, sponsorship or specific workplace details. Jobs with unknown arrangements are excluded when the requested arrangement cannot be confirmed. Rankings cannot establish eligibility or hiring probability.
- The Gemini prose check rejects unsupported numbers and reconstructs factual sections, but it cannot prove every natural-language paraphrase. Review of AI output remains required.
- Browser-stored registration return targets survive same-tab verification. Verification on a different browser or device uses the existing default sign-in destination.
- Long or graphics-only PDFs can require manual fallback. PDF labels remain in English even when rewritten prose is generated in another supported language, and the embedded font does not cover all writing systems.
- Public statistics use a short server cache. The underlying job table still retains provider payloads after expiration. The UI hides expired descriptions, salaries and links. Automatic purge of persisted provider payloads remains an operational data-retention limitation.
- Feedback approval screens obvious emails, phone-like numbers and URLs, but moderators must also check for names and less obvious contact information.

## 19. Launch blockers

Configure the provider credentials and test Gemini against representative multilingual CVs, run the staging database and Storage integration suite against the actual migration chain, test concurrent requests with independent connections, verify privacy deletion and operational cleanup, and measure realistic scan latency and query plans. Review legal/privacy wording, provider retention and AI output safeguards before declaring production readiness. The full repository regression suite also contains baseline failures listed in local validation results.

## 20. Staging deployment

1. Use a disposable or isolated staging Supabase database for permission and wallet tests. Verify the three Careers migration versions against that target's schema and history. Apply only a reviewed migration that is actually missing; do not rerun migrations already applied.
2. Deploy the feature branch to a staging context with `npm run build`. Configure a staging-only tester ID allowlist and set `CAREERS_STAGING_ACCESS=true`.
3. Use fixture responses for automated tests. With valid staging keys, confirm that configured coverage, quotas, charging, signed files, consent and deletion behave correctly.
4. Verify the public routes at their staging URLs, including production-equivalent sitemap URLs and staging crawler restrictions. Review logs for secret and personal-data exposure.

## 21. Production activation checklist

Confirm migration reconciliation and backups, pass the staging checks and confirm Netlify environment scopes. Deploy with Careers Coming Soon and operations disabled, verify the existing application, then explicitly approve `CAREERS_OPERATIONS_ENABLED=true` and set Live in the super-admin Careers panel. The production rollout is outside the current task.

## 22. Safe rollback

Set Careers to Maintenance and disable the deployment and provider switches. Allow existing leases to finish or expire before removing the application code. Keep additive database objects, entitlement and financial history, and pending file cleanup records for recovery. Do not reverse a migration or refund a burn by editing wallet balances. Any database rollback after real usage requires a reviewed forward migration and accounting reconciliation.

## 23. Navigation and admin configuration follow-up

The Careers workspace shared the account shell, whose fallback rendered the Dashboard for any route not explicitly excluded. `/careers/workspace` was missing from that exclusion, so clicking Careers rendered both pages. The route now renders only the Careers workspace. It shows a dedicated Coming Soon or Maintenance screen until authoritative availability says the full workspace may open.

The admin API previously converted every unexpected database error into the same `CAREERS_ADMIN_UNAVAILABLE` response and the panel discarded the HTTP status and code. That prevented the original failed admin request from being diagnosed. The API now logs a correlation ID, action, safe database status/code and configured Supabase project ref, and the panel shows actionable status and request details without returning database messages or credentials. A successful response now refreshes the form from the settings returned by the database, and the public Careers cache is invalidated after a successful save.

Read-only diagnostics against the locally configured project `jithxqezjiiqgtbeoxni` returned HTTP 200 from `careers_public` with state `coming_soon`. Calling `careers_admin` with a deliberately nonexistent actor returned the expected `CAREERS_FORBIDDEN` from the function, confirming that the admin RPC is present and callable on that project. These probes rule out a missing Careers RPC on the configured project; they do not reveal the exact failure from a prior authenticated Netlify request. No database migration was needed or reapplied.

The admin overview now shows the project ref and deployment context. If the persisted state is Live while deployment operations are disabled, it names `CAREERS_OPERATIONS_ENABLED` and the staging tester requirements. The isolated SQL test now verifies that a super-admin settings update to Live increments the revision and is returned by both the admin and public settings reads.

The old deployed request's exact cause and an authenticated save through the deployed admin panel remain unverified: no old request correlation ID or Netlify runtime logs were available, and no deployment was performed. After deploying this branch to a non-production preview, a failing request will display its HTTP status, safe error code and correlation ID for direct log matching. Use the panel's reported Supabase project ref to compare preview configuration before changing database history.

### Available Jobs

The general Available Jobs feed is separate from Personalized Job Discovery. Opening Discover automatically requests one daily selection without reading the career profile, CV, location preferences, profession, skills or work arrangement. The feed is open to members who have not registered a Careers profile. It displays each vacancy’s known location, employment type, local or remote label, geographic eligibility, salary and publication date when supplied, and required provider attribution. Users decide whether a listing suits them. Saving, marking applied, and following the employer link remain free.

Migration `202611260006_careers_daily_job_feed.sql` follows `202611260005_careers_available_jobs.sql` and replaces the old preference-filtered RPC. It records a per-user, per-UTC-day selection marker, including when inventory is empty. Reopens, refreshes and devices read the same selection until 00:00 UTC; a new UTC day uses a user/day seeded random order. The database considers a bounded sample of up to 500 unexpired, eligible inventory entries, prioritizes jobs not previously discovered by any member, and excludes jobs already in that user’s history. It never fabricates vacancies or refills an empty/short selection later in the same day. The server RPC receives no user preference or provider-key data. It only reads the existing shared inventory and admin enablement settings. Browsing does not call Jooble, Himalayas, Gemini or paid scan operations and never changes Diamond balances.

Free members receive the configured Free daily allowance (2 by default); every active paid tier shares one configured paid allowance (10 by default). Multiple subscriptions do not multiply it. The server serializes allocation with paid scan completion and enforces the allowance across devices. Daily selection snapshots keep an allowance stable for that UTC day even if an admin changes the configuration mid-day. The existing unique user/job history means paid Personalized Job Discovery excludes jobs already shown in the feed. Job saves, applications and existing history remain in the same owner-scoped My Jobs records. Deleting Careers data retains the current day’s allocation keys so deleting a profile cannot reset the allowance.

Inventory remains subject to provider eligibility, attribution, expiry and retention rules. Recent Himalayas discoveries from personalized scans may enter inventory when allowed. Manual administrator refresh can publish provider eligible results; a database lease prevents overlapping refreshes. Jooble results without a supplied expiry have a ten-minute inventory window and do not enter the shared response cache. Expired and withdrawn listings are hidden and their application links and descriptions are suppressed in history. The normalized job table retains historical provider payloads, which remains a storage retention limitation. Public statistics are aggregate only and use the existing Careers cache.

In Admin → Careers, set the feed controls and allowances with an audit reason. Refresh inventory manually using an enabled provider, configured server key, supported provider country and query. Verify the forward migration on an isolated staging database before deploying. The shared hosted database requires explicit approval for migrations. If inventory is empty when a member first opens Discover, the empty result is fixed for that UTC day; a new day will select from inventory available then.

For local validation, set `CAREERS_PGLITE_MODULE` and run `npm run test:careers-db`. Set `CAREERS_POSTGRES_BIN` to the directory containing `initdb`, `pg_ctl` and `psql` to also run 12 simultaneous allocation calls on a disposable PostgreSQL instance.

Feed acceptance requirements: no country, profile, CV or preference inputs in the browsing API/RPC; automatic display on first Discover open; same selected job IDs for repeated calls on the same UTC day; no more than the snapshotted Free or paid allowance; new seeded selection after the UTC date changes; empty selection persists for that day; no provider, Gemini, AI allowance, Diamond or referral side effects; saved/applied history remains owner scoped; personalized scans continue excluding available-feed discoveries.

### Financial burn history and expired reservation recovery

Forward migration `202611260007_careers_financial_reconciliation.sql` corrects the shared public burn aggregate to include account-deletion and Careers burns alongside withdrawal, prediction, Diamond Flip, platform wallet, Diamond Spin and stake burns. It preserves existing totals fields and adds explicit account-deletion and Careers fields. No wallet is changed to repair reporting.

Completed Careers operations now write their immutable fee and operation kind to `careers_private.financial_burns` under a stable opaque reference. This ledger does not store account IDs, profile data or operation IDs, has no account foreign key, and denies application-role access. A backfill captures completed operations still present at migration time. It cannot recreate records already erased before the migration.

The migration adds an indexed, service-role-only batch RPC that processes at most 250 expired reservations per invocation. The Netlify scheduled function calls it every five minutes with a batch of 100. Recovery acquires the same user lock as Careers settlement, checks for durable CV or job-discovery output, burns the original accepted fee only when output exists, and otherwise releases the reserve. Failures are counted and surfaced by the worker rather than refunded through an admin path. The worker runs independently of feature availability, including Maintenance. This adds one small scheduled invocation every five minutes; each pass examines only the bounded indexed batch.

For local validation, run `CAREERS_PGLITE_MODULE=/path/to/pglite/dist/index.js npm run test:careers-db`. Setting `CAREERS_POSTGRES_BIN` to an isolated PostgreSQL 18 bin directory additionally runs independent-session lock and settlement races. Do not point these tests at a shared or production database. The migration has not been applied to hosted Supabase.
