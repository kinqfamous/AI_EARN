# AI EARN Careers implementation and release report

## 1. Executive summary

The Careers feature is in the `feature/ai-earn-careers` worktree. It adds an authenticated workspace, a public landing page and super-admin controls. The implementation starts in Coming Soon. The production operations switch and both paid provider approval switches default to off. This branch is a staging candidate and requires the verification listed below before activation.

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

- Jooble Nigeria uses the regional REST endpoint with an NG-issued server key. Search sends a job term and Nigerian location. The free quota documented by Jooble is capped locally at 100 requests per UTC day. Jooble responses are kept out of the shared recent-response cache pending retention permission.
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
| `CAREERS_JOOBLE_PAID_APPROVED` | Controls whether the approved Jooble integration can accept a paid scan. |
| `CAREERS_HIMALAYAS_PAID_APPROVED` | Controls whether the approved Himalayas integration can accept a paid scan. |

The existing `GEMINI_API_KEY`, `GEMINI_MODEL`, and Supabase variables are reused. The Next build captures the Netlify deploy context. Use `npm run build` so the pinned PDF worker is staged before compilation.

## 10. Provider permissions

Himalayas allows commercial integrations under its attribution, linking, expiry and redistribution conditions. Explicit permission for the proposed Diamond-charged scan remains unconfirmed. Jooble documents the regional search API and quota, but commercial charging and retention terms for this use also remain unconfirmed. Leave each paid approval switch false until the provider confirms the intended use. Review expiration and archival handling with Himalayas before enabling scans. The workspace keeps private application history and suppresses expired provider descriptions and application links. Persisted payloads are still retained in the private jobs table, so confirm and implement any required purge before enabling paid use.

## 11. Matching and deduplication

The deterministic matcher starts with skills 40%, title 25%, experience 15%, location 15% and education 5%. It normalizes available inputs, filters known mandatory restrictions, and reweights fields with usable evidence. A percentage means estimated profile compatibility. Work permission, sponsorship and timezone are surfaced for confirmation when unavailable. Provider identity and canonical application URLs are deduplicated both before and during database delivery. The matcher deliberately avoids merging merely similar company/title records across providers. Cross-provider aliases with distinct URLs can therefore still represent the same vacancy.

## 12. Public discovery and SEO

The server-rendered `/careers` page includes metadata, a canonical URL, sharing metadata, WebPage structured data, pricing, membership limits, genuine aggregates, consented testimonials and FAQs. The homepage links to it. The sitemap lists only the main Careers landing page. Robots rules exclude the workspace and APIs, and workspace metadata requests no indexing. The public page performs one cached statistics read and does not fetch job providers or Gemini.

## 13. Administration

Open **Admin → Careers** with a super-admin MFA session. Set feature state, fees, tier limits, provider state and request budget, PDF limits, and provider timeout. Confirm changes with an audit reason. The overview includes successful, empty and failed operation counts, Careers burns, provider activity and feedback. Reviews require consent and moderation before publication. Use the existing administrator Notifications workflow to send Careers announcements or availability updates.

## 14. Automated verification

- Careers unit tests check required fields, provider selection and normalization, unsafe links, ranking and eligibility, selectable multi-page PDF export, and private/public route contracts.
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
- Public statistics use a short server cache. The underlying job table still retains provider payloads after expiration. The UI hides expired descriptions, salaries and links. Storage retention and any required purge must be agreed and implemented before enabling paid provider use.
- Feedback approval screens obvious emails, phone-like numbers and URLs, but moderators must also check for names and less obvious contact information.

## 19. Launch blockers

Obtain both provider approvals and credentials, test Gemini against representative multilingual CVs, run the staging database and Storage integration suite against the actual migration chain, test concurrent requests with independent connections, verify privacy deletion and operational cleanup, and measure realistic scan latency and query plans. Review legal/privacy wording, provider retention and AI output safeguards before declaring production readiness. The full repository regression suite also contains baseline failures listed in local validation results.

## 20. Staging deployment

1. Use a disposable or isolated staging Supabase database for permission and wallet tests. Reconcile migration history, including applicable migration files from other branches, before applying the three Careers migrations.
2. Deploy the feature branch to a staging context with `npm run build`. Configure a staging-only tester ID allowlist and set `CAREERS_STAGING_ACCESS=true`.
3. Use mocked provider responses while approvals are pending. With authorized test keys, confirm that configured coverage, quotas, charging, signed files, consent and deletion behave correctly.
4. Verify the public routes at their staging URLs, including production-equivalent sitemap URLs and staging crawler restrictions. Review logs for secret and personal-data exposure.

## 21. Production activation checklist

Confirm migration reconciliation and backups, pass the staging checks, confirm both provider approvals individually, and confirm Netlify environment scopes. Deploy with Careers Coming Soon and operations disabled, verify the existing application, then explicitly approve `CAREERS_OPERATIONS_ENABLED=true` and set Live in the super-admin Careers panel. The production rollout is outside the current task.

## 22. Safe rollback

Set Careers to Maintenance and disable the deployment and provider switches. Allow existing leases to finish or expire before removing the application code. Keep additive database objects, entitlement and financial history, and pending file cleanup records for recovery. Do not reverse a migration or refund a burn by editing wallet balances. Any database rollback after real usage requires a reviewed forward migration and accounting reconciliation.
