# AI EARN Careers comprehensive audit

## A. Executive summary

**Verdict — NOT READY FOR PRODUCTION.** The candidate has useful database controls for owner isolation, atomic charging and daily allocation. A synthetic cross-feature test confirmed that the Careers foundations migration drops account-deletion burns from shared supply reporting. Interrupted reservations also lack automatic recovery. The browser PDF importer uses an affected PDF.js version, and the shared Next.js version has critical upstream advisories whose deployed reachability remains unresolved. The Netlify testing alias does not serve the candidate Available Jobs API.

The Careers fixtures reconcile ordinary registration, CV generation, successful scans and empty or failed operations. Free browse concurrency held the two-job limit across 12 independent PostgreSQL requests. No cross-account CV disclosure, duplicate burn or arbitrary balance write was demonstrated. Private data access, model output quality, file cleanup, provider accuracy and production performance still need release work.

## B. Scope and environment

- Audit date was 25 November 2026, Africa/Lagos. The branch was `feature/ai-earn-careers` at `406caeaf6febb3db11b23637d2675fe471fc72cc`. The audited candidate included pre-existing tracked edits and untracked migrations `202611260004` and `202611260005`, plus the untracked Available Jobs, workspace boundary and test files. HEAD alone is not the audited candidate. See the evidence appendix for the baseline.
- Local Next.js production build, Node 22, fixture-backed Chromium at 360 px dark and 1280 px light, disposable PGlite and PostgreSQL 18. The SQL harness applies the five Careers migrations over representative dependency tables. The targeted financial check additionally loads the predecessor reporting function. This is not a complete hosted Supabase schema replay.
- Read-only HTTP probes reached the existing Netlify testing alias. Deployment commit, actual target database, migration history, bucket policies, environment scopes, private session behavior, logs and real provider credentials were not independently available. The testing alias is understood from the deployment brief to share the production database. No hosted writes or authenticated financial tests were performed.
- Assessment uses [OWASP ASVS 5.0](https://owasp.org/projects/asvs) and [OWASP API Security Top 10](https://owasp.org/projects/api-security-project) for authentication, object and function authorization, input boundaries, resource limits, configuration and third-party response handling. Financial criteria were atomicity, ownership, immutable quotes, idempotency and reconciliation. This is neither ASVS certification nor a legal opinion.
- Only audit documentation was changed. Dependency review used advisory metadata and regular builds. No active payloads, real CVs, credentials, or destructive tests were used.

## C. Architecture inventory

| Surface | Files and authorities |
|---|---|
| Navigation, state and UI | `src/components/App.tsx`, `src/app/careers/workspace/page.tsx`, `CareersDashboard.tsx`, `CareersErrorBoundary.tsx`, `ProfileForm.tsx`, `AvailableJobs.tsx`, `CareersAdmin.tsx`, `careers.css`. Auth comes from the existing application session. Dashboard cache is mounted per authenticated user. |
| User API | `src/app/api/careers/route.ts` covers profile, CV, job history, feedback, operation status and signed upload downloads. POST covers draft, registration, extraction, generate, scan, edit, tracking and deletion. `src/app/api/careers/available/route.ts` reads existing allocations or allocates on POST. `src/lib/public-api.ts`, `src/lib/supabase/server-auth.ts` and middleware establish server identity and request origin controls. |
| Privileged API | `src/app/api/admin/careers/route.ts` checks super-admin and AAL2. `careers_admin` persists settings and moderates feedback. `careers_available_refresh` leases and audits inventory refreshes. `public.admin_audit_logs` stores administrative activity. |
| Database | `careers_private` tables include settings, entitlements, profiles, drafts, operations, CVs, uploads, jobs, discoveries, feedback, provider usage/cache, file operations, extraction budget, inventory, allocations and refresh lease. Migrations `202611260001` through `202611260005` define these. `careers_read`, `careers_change`, `careers_available_jobs`, `careers_file`, `careers_register_upload` and `careers_allow_extraction` provide the service boundary. |
| Finance | `careers_save_profile` creates entitlement, profile and charge in one transaction. `careers_begin` reserves from the shared wallet. `careers_finish` persists CVs or discoveries and settles or releases. `release_expired` recovers on eligible calls. `get_public_diamond_totals` and `get_public_roadmap_supply` report the shared ledger. |
| External processing | `src/lib/careers/{ai,pdf,providers,provider-normalization,matching,server,schema}.ts`. Jooble Nigeria and Himalayas run through server adapters. Gemini supplies structured CV extraction and rewriting with no tools. PDF.js parses locally and pdf-lib validates and renders. Private `careers-cvs` Storage uses server-owned UUID paths and 60-second signed downloads. |
| Public reporting and deployment | `src/app/careers/page.tsx`, `src/app/{robots,sitemap}.ts`, `src/middleware.ts`, `next.config.mjs`, `netlify.toml`. The cached `careers_public` RPC provides aggregate metrics and approved testimonials. Branding and public metadata remain AI EARN. |
| Test and requirements baseline | `docs/careers-implementation.md`, `tests/careers*.mjs`, `tests/sql/careers*.sql`, `scripts/test-careers-db.mjs` and the audit brief. No internal commercial permission gate was found in the runtime Careers implementation. Provider keys, enabled flags, attribution and coverage rules are separate. |

## D. Findings summary

| Severity | Total |
|---|---:|
| Critical P0 | 0 |
| High P1 | 7 |
| Medium P2 | 11 |
| Low P3 | 2 |
| Informational | 2 |

Severity reflects evidence for this application. The dependency registry’s critical classification is preserved separately from the unverified deployment reachability.

## E. Detailed findings

Line ranges refer to the audited working tree. Verification labels distinguish observed behavior from source findings. Each suggested check uses synthetic data or an isolated deployment.

### CAREERS-01 — Shared burn reporting drops account-deletion burns · P1

**Confirmed by isolated SQL, high confidence. Production blocker.** `202611250003_account_deletion_burn.sql:119–149` includes the deletion ledger. `202611260001_careers_foundations.sql:282–311` replaces the function and omits that ledger and response field. The roadmap supply RPC consumes the resulting total in lines 312–370. The synthetic predecessor returned 7 total burns. Applying Careers returned 0 while the recorded deletion ledger remained 7. This affects public burn totals and can make roadmap supply reconciliation fail. It did not change wallet balances or reverse an actual burn.

**Remediation and regression.** Add a forward migration composing both ledger sources and retaining the established response contract. Seed both burn sources and open liabilities in a representative upgrade fixture and assert that both amounts survive function replacement. Preserve the historical records.

### CAREERS-02 — Expired reservations can remain locked indefinitely · P1

**Confirmed by source and recovery fixture, high confidence. Production blocker.** `202611260001_careers_foundations.sql:41–52,152–181,233–244`, `202611260005_careers_available_jobs.sql:276–280,295–301`, and `CareersDashboard.tsx:171–200`. The timestamp marks a lease eligible for recovery. No independent worker releases it. Existing tests simulate expiration and prove that a subsequent status request releases it. A user who never returns may remain unable to spend those reserved Diamonds. Account closure also checks the reserved wallet total in `202611250003_account_deletion_burn.sql:18–22`.

**Remediation and regression.** Add an internal bounded reconciliation process compatible with existing advisory locks. Test delayed recovery without any user request and race the worker against settlement using a disposable database. Assert one terminal row, one financial transition and conservation.

### CAREERS-03 — The PDF importer uses an affected PDF.js release · P1

**Confirmed dependency match and reachable import path, high confidence. Production blocker.** `package-lock.json:6304` resolves `pdfjs-dist@5.7.284`. `src/lib/careers/pdf.ts:3–11` opens user-supplied files with the generated worker. The upstream advisory lists this version as affected by arbitrary JavaScript execution upon opening a malicious PDF. Usage is a local browser import. Account or session compromise was not demonstrated. [PDF.js advisory](https://github.com/advisories/GHSA-hq66-cqwq-w95j)

**Remediation and regression.** Upgrade to a supported patched release, review worker isolation and the deployed CSP, then run ordinary, malformed and encrypted PDF fixtures with the rebuilt worker. Verify installed and shipped versions match. Do not use executable samples in a shared environment.

### CAREERS-04 — The existing read route returns Careers data outside its availability and restriction policy · P1

**Confirmed by source, high confidence. Production blocker.** `src/app/api/careers/route.ts:41–63` checks identity but executes the data read before computing availability. The signed upload branch returns before availability handling. `202611260005_careers_available_jobs.sql:249–293` scopes rows to the owner but does not call the restriction guard. By comparison, `src/app/api/careers/available/route.ts` and the new allocation RPC gate access. Returning `available:false` does not suppress the private payload. This is a policy bypass for the authenticated owner, with no confirmed cross-account leak.

**Remediation and regression.** Specify which reads remain intentionally available for recovery and privacy requests. Default other sections and signed URLs to the agreed restriction policy at the server boundary. Test a synthetic restricted account and each availability state against response field presence, while preserving authorized recovery.

### CAREERS-05 — Expensive operations have incomplete resource limits · P1

**Confirmed by source, high confidence. Production blocker.** `src/app/api/careers/route.ts:66–84,108–127` buffers request bodies, including multipart, before validating some effective size and PDF constraints. `src/app/api/careers/available/route.ts` and `src/app/api/admin/careers/route.ts` parse JSON before a Careers-specific byte cap. `careers_begin` at `202611260001_careers_foundations.sql:169–187` limits paid operations to one active request and a five-second interval per kind, without an application-level daily Gemini budget. `src/lib/careers/providers.ts:11–33` bounds request duration and parsed row count but buffers upstream JSON first. Provider daily quotas and the extraction minute limit are real controls. They do not cover the remaining cost paths. Actual platform request ceilings were not verified.

**Remediation and regression.** Apply bounded body handling before parsing, a sustained usage budget per user and deployment, upstream response limits and controlled parsing deadlines. Run ordinary boundary-sized benign fixtures. Demonstrate bounded work and no reserved funds after rejected requests.

### CAREERS-06 — The testing alias does not serve the Available Jobs candidate · P1

**Confirmed by public HTTP, high confidence. Production blocker.** The new route exists under `src/app/api/careers/available/route.ts` and appears in the local production build. The testing alias returned HTTP 200 HTML for the endpoint while existing Careers returned 401 JSON and admin returned 403 JSON. This is consistent with a fallback or a different deploy artifact. It does not establish a missing schema migration. No admin settings persistence, provider call or new allowance was verified on the live alias.

**Remediation and regression.** Identify the alias’s exact immutable deploy and commit. Verify the database project, migration versions and effective RPC signatures using read-only authorized tooling. Publish a candidate only to an isolated staging environment and confirm unauthenticated JSON contracts before authenticated smoke tests.

### CAREERS-07 — Shared Next.js version falls in critical advisory ranges · P1

**Confirmed dependency match, runtime reachability not verified. High confidence in version match. Production blocker.** `package-lock.json:5811` pins Next.js 14.2.35. Image components appear in `src/components/App.tsx` and `next.config.mjs:1–10` does not disable image optimization. Critical image optimizer advisories include this version. The Netlify adapter’s deployed request handling and required runtime conditions remain unverified. The npm registry also returned a Windows-specific critical advisory, which is not evidence of an affected Linux host. [AVIF advisory](https://github.com/advisories/GHSA-2xp9-vwfh-vxw4) · [SVG advisory](https://github.com/advisories/GHSA-2464-fhr4-w9xw) · [Windows advisory](https://github.com/advisories/GHSA-p293-qw3h-jr36)

**Remediation and regression.** Validate host applicability, use a supported patched release and rerun the full application and deploy-adapter regression suite. Confirm the lockfile and shipped packages. No active advisory reproduction is needed for sign-off.

### CAREERS-08 — Reusing the existing PDF can silently skip profile updates · P2

**Confirmed by source, high confidence.** `src/app/api/careers/route.ts:83–91` returns success on a duplicate digest before `careers_register_upload` can save submitted profile changes. `202611260003_careers_storage.sql:21–28` checks the current digest. This avoids reuploading identical bytes but can tell the user a profile was saved when it was not. No extra charge is implied.

**Remediation and regression.** Save valid profile edits atomically without uploading duplicate bytes. Use the same fixture PDF twice with changed synthetic profile fields and assert the updated fields persist while the entitlement and balance stay unchanged.

### CAREERS-09 — API replay can report the wrong paid operation kind · P2

**Confirmed by source, high confidence.** `src/app/api/careers/route.ts:135–145` returns an existing operation before `careers_begin` checks for a kind mismatch at `202611260001_careers_foundations.sql:169–175`. A prior result can be presented as success for the wrong requested action. The early return does not establish a second charge. UI completion in `CareersDashboard.tsx:171–185` is also section-dependent rather than checking the operation kind.

**Remediation and regression.** Require lookup and reservation paths to enforce the same operation contract. Test same-kind replay and mismatched kinds with synthetic fixtures and assert distinct response codes, unchanged wallet and correct result routing.

### CAREERS-10 — PDF extraction sends more personal data than output requires · P2

**Confirmed by source, high confidence.** `src/lib/careers/ai.ts:18–24` removes common email, phone and URL patterns but sends the remaining extracted document text, which can include name, street address, identifying documents, personal references and free-form sensitive text. `CareersDashboard.tsx:228–238,293` confirms AI import opt-in and inserts common contact fields separately. The model’s output schema omits contact fields but does not govern outbound text.

**Remediation and regression.** Minimize input to necessary professional text with a local preview or local extraction fallback. Update disclosure to match actual transfers and verify provider retention settings. Use synthetic personal markers and inspect only the fixture request captured at the model adapter boundary.

### CAREERS-11 — CV output schema cannot verify semantic truth or full localization · P2

**Confirmed by source, high confidence.** `src/lib/careers/ai.ts:27–56` validates output shape, indices and new numeric tokens. Free-form statements can still add unverified skills or claims. Headings and “Present” are generated in English despite the requested language. Formal employer, credential and education rows are drawn from the source profile, narrowing exposure. Live model hallucination frequency is unknown.

**Remediation and regression.** Keep sourced facts distinguishable from model suggestions and require review before export. Localize fixed labels. Use fixture responses with an unsupported nonnumeric claim and valid localized content. Assert that unsupported prose cannot silently become a verified accomplishment.

### CAREERS-12 — Normalization loses eligibility evidence · P2

**Confirmed by source, high confidence.** `provider-normalization.ts:8–19,29–47` maps names to country codes and loses some unrecognized restrictions, retains a time zone boolean, and does not populate several optional qualification and sponsorship fields consumed by `matching.ts:32–69`. Jooble arrangement inference filters unknown arrangements later and may be overly restrictive. `202611260005_careers_available_jobs.sql:129–143` filters known country restrictions but can include unspecified eligibility with a warning. This supports recommendations, with incomplete evidence for hard employer constraints.

**Remediation and regression.** Map the actual authorized provider contract, preserve explicit restrictions and distinguish missing from unrestricted data. Use country codes, mixed region labels, fully restricted jobs and mismatched work authorization in synthetic fixtures.

### CAREERS-13 — Canonical deduplication and lifecycle are incomplete · P2

**Confirmed by source, high confidence.** `src/lib/careers/providers.ts:37–41,58–64` strips a subset of tracking parameters and hashes the application link. `202611260001_careers_foundations.sql:249–265` and `202611260005_careers_available_jobs.sql:208–231` use URL fingerprint or same-provider ID. Distinct tracking wrappers or URL variants for the same vacancy remain distinct; cached or withdrawn listings are only refreshed when new evidence arrives. Expired full provider records remain stored. Potential duplicate charging applies only when a logically identical vacancy escapes both identity rules and is delivered as new.

**Remediation and regression.** Consistently canonicalize permitted URL variants, retain reliable provider identifiers and establish retention and withdrawal cleanup while preserving history. Test overlapping provider fixtures, URL variations, expiry and transition to withdrawn.

### CAREERS-14 — Storage cleanup can fail after a successful commit · P2

**Confirmed by source, high confidence.** `src/app/api/careers/route.ts:58–60,87–97,116–119`, `src/lib/careers/server.ts:35–40` and `202611260003_careers_storage.sql:18–53`. Upload and database state commit separately. A thrown cleanup timeout can produce a failed response after a successful upload or charge. A returned storage deletion error can leave an object and pending marker for a later profile request. The replacement order protects the old document until confirmation. Current account-deletion approval burns the balance but does not itself demonstrate blob erasure.

**Remediation and regression.** Treat committed registration and deferred file cleanup as separate status outcomes. Add bounded retry and reconcile upload markers against Storage in an authorized worker. Use a fake Storage timeout after confirmation and assert durable profile, one charge and eventual cleanup.

### CAREERS-15 — Public metric and testimonial semantics need tighter controls · P2

**Confirmed by source, high confidence.** `202611260005_careers_available_jobs.sql:318–327,335–364,373–378` counts inventory by expiry and DB provider setting, without request-time key or eligibility checks. Application timestamps inferred from later status updates can include status transitions without an explicit application confirmation. Allocation and discovery counts can decrease after privacy deletion. Approved testimonial filtering covers common contact patterns but cannot identify names, addresses, wallet strings or CV excerpts. React renders text rather than trusted HTML. No leaked testimonial was observed.

**Remediation and regression.** Separate current, reported and lifetime definitions. Review testimonial content under a documented privacy workflow and use synthetic identifiers for moderation tests. Add metric fixtures for disabled credentials, removal, later status without application and repeated status changes.

### CAREERS-16 — Workspace state and error handling can become stale · P2

**Confirmed by source, high confidence.** `CareersDashboard.tsx:124–157,169–202,216,299` keeps a short per-account cache but does not cancel all stale requests, and stale failure handling can update the active view. Discover scan results can be used as fallback while My Jobs data is missing. Account-scoped remount reduces cross-account risk. The data deletion callback clears scan results but leaves local CV drafts in memory until unmount. Availability blocking can also hide the operation recovery control.

**Remediation and regression.** Tie response and error application to the exact query and session, clear drafts on deletion, and present authorized recovery even when new paid work is paused. Test switching tabs during delayed reads, ending the session, deleting a draft and changing availability while processing.

### CAREERS-17 — Account erasure and allocation retention lack a completed policy · P2

**Confirmed by source, high confidence.** `202611260001_careers_foundations.sql:37–52` cascades operations with auth user deletion. Historical aggregate fees are drawn directly from those rows at lines 305–307. `202611260005_careers_available_jobs.sql:305–312` retains current-day user and job allocation keys after profile deletion. Those keys cease counting the next day but have no independent expiry cleanup. The actual impact of hard account erasure is conditional on a separate deletion workflow and was not observed on hosted data.

**Remediation and regression.** Preserve immutable financial history independently of erasable identity, and use a bounded allowance record that satisfies the deletion policy. Test lifecycle transitions against a disposable auth database and Storage fixture, including retention after the UTC boundary.

### CAREERS-18 — Admin refresh and inventory coverage diagnostics are incomplete · P3

**Confirmed by source, high confidence.** `src/lib/careers/providers.ts:13–16,26–33,69–72` reports a cache hit without original rejected-row counts and collapses upstream HTTP statuses into one provider error. `CareersAdmin.tsx` correctly displays disabled or missing keys and reports refresh totals. Hosted quota behavior remains unverified.

**Remediation and regression.** Preserve safe provider status categories and label unavailable counts for cached batches. Verify 429, timeout, malformed response and cached results with mocked adapters.

### CAREERS-19 — PDF layout has limited evidence beyond fixture cases · P3

**Confirmed by source and fixture, high confidence.** `src/lib/careers/pdf.ts:29–65` embeds a single font, wraps text and breaks pages line by line. It does not group an experience heading and its entries across the page boundary. The CSS editor preview and PDF output use separate layout implementations. The selectable, multipage fixture passed. Representative CJK, right-to-left and ATS evaluation remains unverified.

**Remediation and regression.** Add multilingual and layout fixtures with representative text extraction and visual comparison. Keep ATS claims qualified.

### CAREERS-20 — The testing landing page lacks a noindex directive · P2

**Confirmed by public HTTP and rendered metadata, high confidence.** `src/middleware.ts:54–56` emits a staging header only when the runtime context is set and differs from production. The testing alias returned no `X-Robots-Tag` and no robots meta directive for `/careers`. Its public robots rules allow the route and its canonical points to production. The workspace does include a noindex meta tag and is disallowed by robots. Search engines can crawl the staging landing page. Actual search engine indexing was not checked.

**Remediation and regression.** Have the deployment explicitly set the staging indexing policy and verify it from the alias. Test rendered robots directives and headers for staging and production separately, including alias deployments that use the production build context.

### CAREERS-I01 — Role and ownership defenses held in tested paths · Informational

**Verified in representative fixtures.** `202611260001_careers_foundations.sql:114–125,372–377`, `202611260003_careers_storage.sql:86–90` and `202611260005_careers_available_jobs.sql:244–247` restrict execution and table access. The API derives the member from the verified bearer session. The browser fixture verified private route behavior as a synthetic session. Live PostgREST ACLs, real Storage access and account switching were not certified. Regression checks should exercise each endpoint and bucket as two users with real tokens on an isolated project.

### CAREERS-I02 — Two adjacent regression failures predate the audit candidate · Informational

**Confirmed by comparison.** `tests/homepage-seo.test.mjs:33` fails against the reviewed tree and the clean archived HEAD on its case-sensitive liquidity copy assertion. Treasury security has the same missing module alias in both trees and exits before its assertions. The Careers sitemap regression and local public HTTP checks passed. Resolve the separate homepage assertion and Treasury test harness before wider sign-off.

## F. Business requirements verification matrix

PASS denotes the behavior supported by the stated evidence. Browser and provider fixtures cover UI or contract behavior, with live scope marked separately.

| Mandate | Verdict | Evidence and remaining work |
|---|---|---|
| Dashboard entry, internal navigation, responsive display | PASS | Chromium dashboard entry, cached section navigation and no unrelated Available Jobs fetch at both widths. |
| Manual registration, draft recovery, one-time entitlement, free edits | PARTIAL | SQL proves entitlement, first charge, repeat safety and entitlement after profile deletion. Browser fixture covers draft resume and mixed import/registration. A separate full manual-only journey with live auth was not run. |
| PDF import, upload, replacement, private download | PARTIAL | Browser real text extraction and generated download exercises parser and worker. SQL storage metadata and replacement sequence passed. Actual Storage bytes, signed URL authorization, duplicate profile edits and cleanup fault injection remain open. CAREERS-03, 08, 14. |
| Dynamic CV fee, profile requirement, preview, edits, selectable text, PDF | PARTIAL | SQL paid CV settlement, browser edit/preview/download and multipage PDF fixture. Real Gemini, all languages and ATS compatibility not verified. CAREERS-10, 11, 19. |
| Free browsing without registration, save and track, original link | PASS | SQL owner-scoped history and wallet invariant. Browser fixture verifies details, link target, save and explicit applied status. No external application was submitted. |
| 2/10 allowance, paid tier, expiry, upgrade, concurrency, refresh and filters | PASS | SQL checks defaults and active tier, upgrade and expiration, simulated day rollover and category sharing. Independent PostgreSQL concurrency 12/12. Browser confirms refresh and retry remain read-only. Real overnight transition and separate device sessions were not used. |
| Local/global coverage, reliable eligibility, deduplication, expiry | PARTIAL | Synthetic country and expiry tests pass. Provider field coverage, cross-provider identity and retention limitations remain. CAREERS-12, 13. |
| Paid discovery, tier caps, free-versus-paid deduplication and one scan fee | PARTIAL | Scan rules and completed/empty/failed settlement tested in SQL and provider adapter fixtures. Real listings and combined product concurrency unverified. CAREERS-09. |
| Reservation recovery independent of user return and ledger integrity | RESOLVED FOR PHASE 1 | Additive migration 202611260007 restores account-deletion burns, adds identity-free Careers burn history, and installs bounded scheduled recovery. Isolated PGlite assertions and PostgreSQL 18 lock-race tests pass; see Phase 1 remediation review below. |
| User identity, ownership, restricted account and direct API | PARTIAL | Service auth, owner-scoped SQL, representative denied role and origin tests. Restricted/availability read policy gap confirmed. Live revoked sessions, account switches and full Storage/RLS matrix not tested. CAREERS-04. |
| Admin role/MFA, authoritative settings, revision, moderation, manual refresh | PARTIAL | API fixtures reject missing MFA/non-admin. SQL confirms settings, audit writes, singleton update and overlapping lease refusal. Actual production safe-update extension and concurrent settings write across real sessions not tested. |
| Availability controls and staging isolation | PARTIAL | Local Coming Soon, Live, Maintenance and independent disable tests. Hosted build and database isolation cannot be confirmed. CAREERS-04, 06. |
| No paid registration or Diamond impact for browse, save, apply | PASS | Fixture financial invariant and no browser provider requests. Free job tracking does not initiate an operation or charge. |
| No implicit provider / Gemini traffic for browse, refresh, landing | PASS | Request path inspection, API fixtures verify zero provider calls on browse, browser fixture verifies reload uses GET. Hosted vendor monitoring remains unverified. |
| Public statistics, SEO, sitemap, robots | PARTIAL | Public local HTTP and sitemap pass, staging public HTTP reachable. Metric semantics need correction and the staging landing noindex directive is missing. CAREERS-15, 20. |
| Privacy and data lifecycle, safe uploads and abuse budgets | FAIL | Persistent retention and unnecessary outbound data, affected importer and missing resource ceilings. CAREERS-03, 05, 10, 14, 17. |
| Live Jooble, Himalayas, Gemini, Supabase Storage and authenticated Netlify | NOT TESTED | Hosted credentials and approved isolated staging project not available. No live vendor request inferred from fixture success. |
| Application submission or ATS certification | NOT APPLICABLE | Careers links to provider/employer and records user-reported status. |

## G. Financial reconciliation

The isolated legacy Careers fixture starts one wallet with 50 minted and available. Registration burns 10 once. A failed CV reserves then returns 10, leaving 40 available and 10 burned. The successful CV burns 10 and the successful scan burns 10. A duplicate-only scan and an expired scan release reservations. Ending wallet is **20 available, 0 reserved, 30 burned** and the fixture’s global burn total is 30. It exercises fee mismatch, duplicate reservation, settlement replay, insufficient balance and recovery via status lookup.

The Available Jobs fixture starts a separate wallet at 50. Browsing, saving and applying preserve **50 available, 0 reserved, 0 burned**. Registration moves it to 40 available and 10 burned. A paid scan offering only a free discovery returns empty and restores its full reserve, leaving the same totals. The 12-session race created exactly two user-job histories and zero paid operations.

The baseline audit checks were superseded for CAREERS-01/02/17 by the Phase 1 tests below. The current tests cover recovery/settlement contention in both lock orders, account-deletion retention, and cross-source burn reporting, but do not race every product's wallet transaction against Careers. No hosted migration, provider request, full operational account deletion, or production deployment was performed.

## H. Security verification

- Verified bearer-derived member identity and deny paths from source and fixture contracts. Middleware’s freshness check complements upstream session validation. Auth service unavailability currently collapses to 401 in these routes. A complete live revocation and account-switch matrix remains open.
- SQL writes scope ownership to user and object. The role fixture checks effective `EXECUTE` and table access denials. The private bucket DDL and owner path prefix defend downloads, with short-lived bearer links. No live Storage policy listing, foreign-user file retrieval or signed URL expiry test was run.
- Admin requests require super-admin, AAL2 and mutation origin. DB validates actor role separately. Settings use a single row and expected revision. The prior unqualified UPDATE is replaced by `WHERE id=true`. Representative updates and repeats succeeded without 21000.
- Provider destinations are fixed server endpoints, fetch redirects are rejected, job links are checked for HTTPS and credentials, and Himalayas uses its own allowed host. Provider keys remain server-side. Upstream redirects from application links and full content classification were not exercised.
- Provider output and Gemini input are untrusted. The model has no callable tools or supplied privileged data. Schema validation reduces shape corruption without proving semantic accuracy. CAREERS-03, 05, 10 and 11 define remaining controls.
- There is no demonstrated cross-account CV exposure. The private read policy gap is an owner/restriction issue, and the affected PDF parser and deferred blob cleanup still block a broad safety claim.

## I. Performance

Local production-build Chromium’s public HTTP sequence completed in **200 ms** for landing/HTML, sitemap, robots and unauthorized API checks combined. The test passed at 360 px and 1280 px. It did not measure interaction p95, hosted cold starts, payload percentiles or cost. Netlify samples show Careers landing at **2.232 s** and workspace shell at **0.859 s**. These are single elapsed HTTP samples from this environment, not browser navigation metrics.

Source review shows an auth verification and RPC per browse request. Normal allocation serializes shared job writes across users and sorts candidate data before a 50-row result limit. A limit on returned rows does not bound the candidate scan. Public aggregate counts can scan growing job/history tables on cache misses. Provider usage writes are awaited after both successes and failures. PDF Storage cleanup is sequential and can extend the profile response. These are cost risks, not measured throughput regressions. Benchmark the staged database with representative cardinality and authorized `EXPLAIN (ANALYZE, BUFFERS)`, then measure p50/p95 and provider/request counts without calling live vendors in load tests.

## J. External integrations and deployment

| Integration | Evidence |
|---|---|
| Jooble Nigeria | Fixture verifies keyed regional POST, quota denial and response normalization. Existing scan response caching is off; manual inventory may retain normalized results for a short browsing window. Exact commercial and retention obligations depend on the provider agreement. [Jooble API documentation](https://help.jooble.org/en/support/solutions/articles/60001448238-rest-api-documentation) |
| Himalayas | Fixture verifies bearer header, country parameter, quota-denied refresh and normalization. Original application link and attribution preserved. Review expiry and retention obligations. [Himalayas API terms](https://himalayas.app/terms) |
| Gemini | Code review and synthetic workflow coverage. Live model, configured plan, privacy retention and alignment with the deployment’s processing disclosure not verified. |
| Supabase | PGlite and PostgreSQL 18 exercised representative SQL. No live Storage, PostgREST introspection, migration history or project identity verification. |
| Netlify | Existing alias served public landing and workspace shell. The new API still returned HTML. Exact immutable deploy and runtime env scopes unverified. |
| Configuration review | `HIMALAYAS_API_KEY`, `JOOBLE_NG_API_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `SUPABASE_URL` and service key are server dependencies. `CAREERS_OPERATIONS_ENABLED`, `CAREERS_STAGING_ACCESS`, `CAREERS_STAGING_TESTERS` and build-derived `CAREERS_BUILD_CONTEXT` govern deployment availability. No values were read or recorded for this audit. |

## K. Regression results and evidence

Audit commands were run against the existing working tree before any documentation edits. Application behavior remained unchanged throughout the audit. The sanitized command results and baseline status are in the [evidence appendix](aiearn-careers-comprehensive-audit-evidence.md).

| Journey | Result |
|---|---|
| A — Free member | Browser fixture completed browse, save, explicit applied and My Jobs with synthetic auth. SQL verified free wallet and access without profile. |
| B — Paid member | SQL verified ten, subscription tier and expiry, upgrade and rollover. Paid member browser journey not run end to end. |
| C — Manual profile | SQL registration and entitlement passed. Browser draft flow passed, with import in the exercised journey. |
| D — PDF profile | Real browser PDF text extraction and synthetic registration captured. Local SQL pointer replacement tested; actual hosted storage replacement not run. |
| E — AI CV | SQL synthetic generation settlement and browser edit/preview/download coverage with the Professional fixture. Live generation not run. |
| F — Successful scan | Mock provider integration plus distinct SQL settlement and tier fixtures. Genuine live-job delivery not run. |
| G — Empty, duplicate, failed scan | Isolated SQL and API fixtures passed. |
| H — Interrupted operation | Isolated expiry and lookup release passed. Abandoned-client recovery remains a confirmed gap. |
| I — Admin | API fixture MFA, role, save and refresh and SQL config/audits passed. Hosted authenticated workflow and simultaneous settings saves not run. |
| J — Public | Anonymous local HTTP and SEO contract passed. Live alias public HTTP observed. Real public metric values not reconciled. |

## L. Remediation roadmap

1. **Financial integrity and shared dependency blockers.** Phase 1 addresses CAREERS-01, CAREERS-02 and the financial-history portion of CAREERS-17 through additive migration `202611260007_careers_financial_reconciliation.sql`; these changes are not deployed. Remaining work includes PDF.js, Next.js, broader integrated wallet concurrency and the nonfinancial retention concerns in CAREERS-17. CAREERS-03, 07, 17.
2. **Access and cost boundaries.** Centralize explicit read/recovery policies, enforce role and live-state authorization before signed URLs and private payloads, cap body/parse budgets and add sustained model budgets. Verify role and ownership on a dedicated Supabase project with synthetic accounts. CAREERS-04, 05.
3. **Core correctness and privacy.** Fix duplicate-file registration behavior, operation kind replay, deferred cleanup semantics, model data minimization and claim validation. Improve eligibility mapping and dedupe while retaining historical job IDs. Add failure/retry checks at the API, SQL and UI boundaries. CAREERS-08–14.
4. **Reliability and observability.** Trace request ID and operation ID through user API, provider tickets and settlement without logging user documents or secrets. Add alerts for overdue reserves, deferred blob deletes, quota exhaustion and stale inventories. Benchmark with representative storage and query volume. Fix metric semantics and client invalidation. CAREERS-15, 16, 18, 19.
5. **Staging and release.** Use read-only project and migration inspection first. Confirm effective PostgREST function signatures, grants and bucket settings and resolve differences explicitly. Rehearse additive upgrades on an isolated copy with synthetic users and configured fixtures, then use scoped vendor credentials for limited live smoke tests. Verify the Netlify build identity, alias, context and noindex headers. CAREERS-06, 20.

### Incident recovery and rollback

For uncertain registration, inspect the profile, entitlement, file marker, and accepted operation as the owner or through authorized read-only support. Use the confirmed operation ID and inspect wallet reconciliation before any retry. For CV/scan, use the existing operation status mechanism to resolve an expired lease after recording wallet and ledger state. Escalate reconciliation failures through the existing operations process, without manual burns or unrestricted refunds. Separate recovery routes from feature activation. For rollback, keep the schema and historical financial records, disable new work first, drain or reconcile open reservations and file operations, and retain a compatible recovery route while rolling back the client build. Do not revert applied migration history as a rollback substitute.

## M. Production readiness verdict

**NOT READY FOR PRODUCTION.** The financial fixes below are local candidate changes only. PDF.js is affected, read-side restrictions are inconsistent, and the new API was not present on the observed testing alias. Broader integrated concurrency, deployment identity, hosted schema and authenticated staging checks remain open. The finding count excludes any unproven exploit paths.

### Phase 1 financial remediation review — 25 November 2026

This review supersedes the original status of CAREERS-01, CAREERS-02, and the historical-finance portion of CAREERS-17 for the local candidate only. It does not change the overall NOT READY verdict or claim that hosted Supabase has this migration.

- **CAREERS-01 — resolved in the candidate.** Root cause: migration `202611260001_careers_foundations.sql` replaced `get_public_diamond_totals()` without summing `account_closure_private.diamond_burns`. New forward migration `202611260007_careers_financial_reconciliation.sql` composes withdrawal, prediction, Diamond Flip, platform wallet, Diamond Spin, stake, account deletion, and Careers burn sources while retaining the existing JSON fields and adding explicit deletion/Careers fields. It does not update wallets or historical account-deletion records. The isolated upgrade test observed 34 burns before applying Careers foundations, 27 after the regression, and 47 after restoring the 7 account-deletion and 13 completed-Careers burns; remaining source totals were preserved. Roadmap supply continues to consume the corrected total.
- **CAREERS-02 — resolved in the candidate.** Root cause: expiry was only processed by a later user request and had no independent scheduler. The migration adds a partial index on expired reserved operations and service-role-only `careers_reconcile_expired(p_batch)` with a hard 250-row ceiling. Netlify invokes it every five minutes in batches of 100. Recovery uses the same per-user advisory lock as settlement, inspects durable CV/discovery rows, settles persisted results, and releases only operations with no durable result. It remains available in maintenance. The scheduled function logs aggregate counters only. If a reconciliation invariant fails, it leaves that operation untouched and reports a worker error for investigation.
- **CAREERS-17 financial history — resolved for future burns and surviving completed operations.** Root cause: completed fees were derived from operation rows that cascade with auth deletion. Migration 007 backfills surviving completed operations and records future registration/CV/scan burns in an append-only, identity-free ledger with a stable unique reference. SQL assertions verified retention after profile and auth-user deletion and no duplicate reporting. Historical operation rows already deleted before this migration cannot be reconstructed from this database alone. Allowance-key retention and blob retention are separate, still-open CAREERS-17 concerns.
- **Verification.** `npm run test:careers-db` passed using isolated PGlite plus PostgreSQL 18 concurrency tests: 12 parallel allocation requests; recovery skipped while successful settlement held the lock; settlement replay did not reburn; recovery winning first released once and late completion did not burn. `npm run test:careers` passed 4/4 suites. `npm run test:public-diamond-totals`, `npm run test:diamonds-wallet`, `npm run test:diamond-flip` (9/9), and `npm run test:platform-wallet` (2/2) passed. Dedicated PostgreSQL suites passed for account deletion, Diamond Flip (15 scenario groups), platform wallet (8 groups), and stake/Diamond Spin (including fractional accounting, concurrency, settlement recovery and universal Stake). Referral (8/8), referral settlement (5/5), leaderboard (2/2), community social-task (5/5), and prediction fairness (7/7) tests passed. TypeScript, lint, and production build passed. `git diff --check` passed.
- **Scope limits.** The database checks use synthetic fixtures and isolated databases, not hosted Supabase. Per-feature wallet concurrency suites passed, but a simultaneous independent-connection race between Careers and each other wallet-consuming feature was not run. The prediction migration suite requires a separate isolated local Supabase instance and was not run; its runner was not pointed at Docker or hosted Supabase. No hosted migration, merge or deployment was done.

### Follow-on business rule correction — Available Jobs feed

This dated audit describes the candidate as it existed before the daily-feed correction. Its initial Available Jobs implementation depended on country, title, category, work arrangement and employment type inputs and required a user-initiated browse action. Those details are superseded by the follow-on candidate in migration `202611260006_careers_daily_job_feed.sql` and the updated `Available Jobs` section in [Careers implementation](careers-implementation.md).

The corrected acceptance criteria require an automatic profile-independent daily feed, stable selection per user and UTC day (including an empty selection), configured Free and paid limits without subscription multiplication, a bounded randomized inventory selection that prefers globally undiscovered jobs, no external vendor or AI calls, and zero Diamond or referral changes. Personalized Job Discovery retains profile preferences, matching and paid scan safeguards. The feed route, SQL fixture and API tests now encode these conditions. PGlite and the main Careers suite passed after the correction. The full comprehensive audit verdict above remains in force for unrelated findings; the corrected feed has not been deployed or verified against hosted Supabase.
