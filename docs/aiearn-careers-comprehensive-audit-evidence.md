# Careers audit evidence

25 November 2026, Africa/Lagos. This appendix preserves sanitized output summaries. Numeric TAP counts are top-level counts printed by each script. Some Node commands count files rather than individual cases. A dash means the command did not emit a TAP count.

## Working candidate

```text
## feature/ai-earn-careers
 M docs/careers-implementation.md
 M scripts/test-careers-db.mjs
 M src/app/api/admin/careers/route.ts
 M src/app/api/auth/google/route.ts
 M src/app/api/careers/route.ts
 M src/app/careers/page.tsx
 M src/app/globals.css
 M src/app/layout.tsx
 M src/components/App.tsx
 M src/components/careers/CareersAdmin.tsx
 M src/components/careers/CareersDashboard.tsx
 M src/components/careers/careers.css
 M src/lib/careers/matching.ts
 M src/lib/careers/provider-normalization.ts
 M src/lib/careers/providers.ts
 M src/lib/careers/server.ts
 M src/lib/supabase/google-config.ts
 M src/lib/supabase/server-auth.ts
 M supabase/.temp/cli-latest
 M tests/careers-providers-api.test.mjs
 M tests/careers.browser.mjs
 M tests/careers.test.mjs
 M tests/google-auth.browser.mjs
 M tests/google-auth.test.mjs
 M tests/sql/careers.sql
?? src/app/api/careers/available/
?? src/components/careers/AvailableJobs.tsx
?? src/components/careers/CareersErrorBoundary.tsx
?? supabase/migrations/202611260004_careers_admin_settings_update_scope.sql
?? supabase/migrations/202611260005_careers_available_jobs.sql
?? tests/helpers/careers-postgres.mjs
?? tests/sql/careers-available-jobs.sql
```

HEAD was `406caeaf6febb3db11b23637d2675fe471fc72cc`. The status above excludes the two audit documents. Production artifacts were generated locally. The browser server used loopback and disabled hosted database access.

## Automated checks

| Exact command | Exit | TAP pass | TAP fail | TAP skip | Reported duration |
|---|---:|---:|---:|---:|---:|
| `npm run typecheck` | 0 | — | — | — | — |
| `npm run lint` | 0 | — | — | — | — |
| `npm run build` | 0 | — | — | — | — |
| `npm run test:careers` | 0 | 3 | 0 | 0 | 1197.621986 ms |
| `npm run test:auth-session` | 0 | 1 | 0 | 0 | 384.319913 ms |
| `npm run test:auth-captcha` | 0 | 1 | 0 | 0 | 162.718813 ms |
| `npm run test:request-origin` | 0 | 1 | 0 | 0 | 96.37798 ms |
| `npm run test:admin-endpoint-auth` | 0 | 1 | 0 | 0 | 701.664895 ms |
| `npm run test:admin-rbac` | 0 | 8 | 0 | 0 | 10.264492 ms |
| `npm run test:subscriptions` | 0 | 12 | 0 | 0 | 14.168268 ms |
| `npm run test:financial-guards` | 0 | 1 | 0 | 0 | 930.873452 ms |
| `npm run test:public-diamond-totals` | 0 | — | — | — | — |
| `npm run test:diamonds-wallet` | 0 | 1 | 0 | 0 | 606.460139 ms |
| `npm run test:chat` | 0 | 5 | 0 | 0 | 14.730961 ms |
| `npm run test:chat-client` | 0 | 6 | 0 | 0 | 40.899551 ms |
| `npm run test:chat-idempotency` | 0 | 1 | 0 | 0 | 1207.09405 ms |
| `npm run test:payments` | 0 | 9 | 0 | 0 | 14.613611 ms |
| `npm run test:referrals` | 0 | 8 | 0 | 0 | 23.8593 ms |
| `npm run test:leaderboard` | 0 | 2 | 0 | 0 | 7.338396 ms |
| `npm run test:diamond-flip` | 0 | 9 | 0 | 0 | 926.111012 ms |
| `npm run test:universal-stake` | 0 | 2 | 0 | 0 | 55.479989 ms |
| `npm run test:social-tasks` | 0 | 1 | 0 | 0 | 76.832922 ms |
| `npm run test:prompt-library` | 0 | 1 | 0 | 0 | 739.15244 ms |
| `npm run test:admin-navigation-notifications` | 0 | 5 | 0 | 0 | 14.785953 ms |
| `npm run test:campaigns` | 0 | 2 | 0 | 0 | 570.898206 ms |
| `npm run test:earn-more-notifications` | 0 | 1 | 0 | 0 | 82.584221 ms |
| `npm run test:account-settings` | 0 | 1 | 0 | 0 | 478.867406 ms |
| `npm run test:reward-remediation` | 0 | 4 | 0 | 0 | 532.593233 ms |
| `npm run test:subscription-allocation` | 0 | 5 | 0 | 0 | 15.915006 ms |
| `npm run test:treasury-security` | 1 | 0 | 1 | 0 | 443.426413 ms |
| `npm run test:treasury-security` on archived HEAD | 1 | 0 | 1 | 0 | — |
| `ACCOUNT_DELETION_TEST_DB_SOCKET=<disposable-socket> ACCOUNT_DELETION_TEST_DB_PORT=55219 node tests/account-deletion-burn-db.mjs` | 0 | — | — | — | — |
| `node --experimental-strip-types --test tests/google-auth.test.mjs tests/homepage-seo.test.mjs` | 1 | 1 | 1 | 0 | 891.221883 ms |
| `node /tmp/aiearn-audit/head/tests/homepage-seo.test.mjs` | 1 | 0 | 1 | 0 | 17.958429 ms |
| `LD_LIBRARY_PATH=/tmp/aiearn-jobs-runtime/usr/lib/x86_64-linux-gnu CAREERS_POSTGRES_BIN=/tmp/aiearn-jobs-runtime/usr/lib/postgresql/18/bin CAREERS_PGLITE_MODULE=/tmp/aiearn-pglite/package/dist/index.js npm run test:careers-db` | 0 | — | — | — | — |
| `LD_LIBRARY_PATH=/tmp/aiearn-jobs-runtime/usr/lib/x86_64-linux-gnu CAMPAIGNS_BROWSER_MODULE=/tmp/aiearn-playwright/node_modules/playwright/index.mjs npm run test:careers-browser` | 0 | — | — | — | — |
| `node /tmp/aiearn-audit/financial-check.mjs` | 0 | — | — | — | — |
| `npm audit --json --fetch-retries=0 --fetch-timeout=12000` | 1 | — | — | — | — |

The homepage failure recurs on archived HEAD. The assertion is case-sensitive and expects lowercase text matching `positions can lose value`. The combined command passed the Google Auth file. Treasury security fails while loading the alias `@/lib/fraud/automatic` in its test harness. The same module-resolution failure occurs on archived HEAD, so the command provides no runtime treasury authorization evidence. The separate account-deletion SQL suite passed its expected-denial, rollback, concurrency, supply and isolation checks against disposable PostgreSQL. There were no skipped TAP groups reported in the selected test matrix. Suites outside the matrix have no implied result, including authenticated browser OAuth, hosted withdrawals and deposits, and combined financial product concurrency.

The browser script ran against `npm run start -- --hostname 127.0.0.1 --port 3107`. The first health probe preceded server startup. The subsequent successful browser run used real Chromium and PDF rendering, with fixture identities, API responses and data.

```text
Local public HTTP checks completed in 200 ms.
Fixture-based registration and draft resume passed at 360px.
Fixture-based registration and draft resume passed at 1280px.
Careers SQL assertions passed against isolated PostgreSQL (PGlite).
12 concurrent PostgreSQL requests returned the same two allocated jobs.
Synthetic ledger reconciliation: before Careers 7, after Careers 0, recorded closure ledger remains 7.
```

### Shared burn reporting reproduction

On an isolated in-memory database, use the same dependency-table prelude as `scripts/test-careers-db.mjs`. Create a representative `account_closure_private.diamond_burns` with a single synthetic amount of 7. Apply only the `get_public_diamond_totals` definition from `202611250003_account_deletion_burn.sql`. Record the total, apply `202611260001_careers_foundations.sql` and record the total and underlying ledger amount again. Observed totals were 7 before, 0 after, and 7 in the ledger. This tests the compatibility of function definitions without touching account state.

### Dependency audit

The full lockfile registry response reported 22 package entries with advisories, including 1 critical, 9 high and 12 moderate. The counts are registry package classifications and do not represent the application finding counts. Direct entries selected for review include Next.js 14.2.35, PDF.js 5.7.284, Zod 3.25.76, the Solana packages and the development ESLint configuration. No package changes were applied. The Zod resource advisory is relevant to request validation review. See [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).

### Staging HTTP samples

For each path, ran `curl -sS --max-time 12 -o /dev/null -w '%{http_code} %{content_type} %{time_total}s %{url_effective}\n' URL`. Responses expose no private payloads. No staged financial test was executed.

```text
200 text/html; charset=utf-8 2.231794s https://testing--aiearnchat.netlify.app/careers
200 text/html; charset=utf-8 0.859053s https://testing--aiearnchat.netlify.app/careers/workspace
401 application/json 1.152446s https://testing--aiearnchat.netlify.app/api/careers
200 text/html; charset=utf-8 1.884532s https://testing--aiearnchat.netlify.app/api/careers/available
403 application/json 0.645388s https://testing--aiearnchat.netlify.app/api/admin/careers
200 text/plain 0.826932s https://testing--aiearnchat.netlify.app/robots.txt
200 application/xml 0.574371s https://testing--aiearnchat.netlify.app/sitemap.xml
```

### Staging indexing check

GET responses for the Careers landing and workspace had no `X-Robots-Tag` header. The landing rendered the production Careers canonical and no robots meta tag. The workspace rendered `noindex, nofollow`. The staged robots file explicitly allows `/careers` and disallows `/careers/workspace` and `/api/`. No search engine index status was checked.
## Follow-on daily feed correction

The earlier inventory table is the pre-correction audit snapshot. The follow-on candidate adds `202611260006_careers_daily_job_feed.sql`, replaces the profile-filtered browse RPC and updates the automatic Discover feed. After the correction, `npm run test:careers` passed (3 test files), isolated PGlite SQL assertions passed through migration `202611260006`, and PostgreSQL 18 on a disposable local instance verified 12 simultaneous requests returned the same two jobs. Careers browser fixtures passed at 360px dark mode and 1280px light mode. TypeScript, lint and the production build all passed. No hosted database mutation or deployment was performed.

