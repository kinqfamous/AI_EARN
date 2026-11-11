# Diamond Flip staging availability diagnosis — 10 November 2026

> **Historical report, superseded by the shared three-state workflow.** The isolated
> project, per-user tester, and branch-specific access requirements below were an
> earlier design. The current workflow uses one shared Supabase project and one
> global Active / Coming Soon / Paused state; see [staging.md](staging.md) and the
> final launch correction in [engineering-report.md](engineering-report.md).

## Outcome

Confirmed defects are fixed **locally** on `codex/diamond-flip`. Nothing was pushed,
merged, deployed, applied to Supabase, or changed in Netlify settings. Existing
uncommitted edits, including `supabase/.temp/cli-latest`, were preserved.

The corrected test address is **https://testing--aiearnchat.netlify.app**, the
`testing` branch deploy of the same Netlify site as https://aiearn.chat. The earlier
single-hyphen address was a different, nonexistent site and returned 404.

**The current remote testing environment is not ready for isolated financial
staging:** its Supabase URL and service-role credential are shared with production.
This was verified through read-only Netlify configuration inspection, comparing
credentials only in memory. No secret values are included in this report. No
Supabase credential was used for a remote database query or synthetic transaction.

The same source fixes can be retained for the main site through the normal reviewed
release process. Staging credentials, synthetic balances and testing settings must
not be promoted into production with that code.

## 1. Confirmed causes and evidence

| Finding | Evidence | Effect |
| --- | --- | --- |
| Visibility is unchecked | User-provided screenshot/configuration; `game_private.diamond_flip_state` in `202611100001_diamond_flip.sql` | Hidden is intentional until an authorized admin saves Visible on. No automatic visibility change was made. |
| Admin save writes the wrong audit column | `202611100001_diamond_flip.sql` and `202611100002_diamond_flip_configurable_fees.sql` insert `old_values`; canonical `202610300007_admin_moderator_rbac.sql:21` defines `previous_values` | PostgreSQL rejects the insert with undefined-column error; the configuration update rolls back. The previous API masked this as generic unavailability. Reproduced against the corrected canonical test schema. |
| The test fixture masked that schema mismatch | `tests/sql/diamond_flip_bootstrap.sql` incorrectly defined `old_values` | Prior isolated tests could pass while real-schema admin saves failed. The fixture now uses `previous_values`, and a before-fix regression proves the failure. |
| Testing mode depended on public readiness | Original `game_private.diamond_flip_state` required `c.readiness_approved` in the testing branch | An otherwise authorized staging user was hidden/blocked when readiness was unchecked. Testing now requires accounting/terms health, not public launch approval. |
| Testing identity relied on runtime `CONTEXT` | Original `src/lib/diamond-flip/server.ts` checked `process.env.CONTEXT` | Netlify supplies CONTEXT at build time, not function runtime. The repaired build captures nonsecret context/branch metadata explicitly and checks it on the server. |
| The Games availability RPC always used public mode | Original `diamond_flip_availability` called `diamond_flip_state(false)`; Earn More did not pass the isolated-testing argument | Testing stayed hidden even when the dedicated game snapshot could authorize a tester. The repaired RPC and both activity callers use the verified environment plus actual tester enrollment. |
| Required deployment flags are absent | Read-only Netlify site and shared-environment inspection | `DIAMOND_FLIP_ENABLED`, `DIAMOND_FLIP_ENVIRONMENT`, and `DIAMOND_FLIP_STAGING_SUPABASE_URL` were not configured. New participation therefore fails closed. |
| Testing and main share the database | Both URLs resolve in configuration to `jithxqezjiiqgtbeoxni.supabase.co`; branch and production service keys compare equal in memory | This is a code-preview branch, not an isolated financial environment. Real balances must not be used as synthetic fixtures. |
| Mobile layout allowed intrinsic-width expansion | Management grid children lacked shrink constraints; tables and long share values could widen the containing grid | The panel could remain wider than the viewport, leaving two columns and overflowing controls. New scoped responsive rules contain tables, wrap values and stack fields on mobile. |

The audit-column bug is a confirmed local reproduction explaining the save-failure
path. The exact SQL error from the user's live request is **not** claimed as
observed in remote logs; the old handler swallowed database details.

Netlify's runtime documentation lists URL, SITE_NAME and SITE_ID as read-only
runtime variables, not CONTEXT. Function-scoped values take effect after a new
deploy. See [Netlify function environment variables](https://docs.netlify.com/build/functions/environment-variables/).

## 2. All visibility and new-participation gates

### Games-card visibility

1. Verified authenticated user and successful activity-registry lookup.
2. The `diamond_flip` row exists in `earn_activities`, with `activity_type='game'`.
3. Database `visible=true` and configured state is not Hidden.
4. For Testing, the server verifies the staging deployment, then the database
   verifies the current user's row in `diamond_flip_testers`. Unauthorized users
   and production builds see no testing card.
5. SQL state, active terms and pool reconciliation must be healthy.
6. The Earn More API filters using that availability result. Failures now have
   sanitized server logs and a visible temporary-status message rather than
   silently appearing to be an intentionally hidden game.

Testing availability uses the existing one-event notification model; it does not
mark Predict Number or unrelated task notifications viewed.

### New wagers and deposits

- `DIAMOND_FLIP_ENABLED=true` in function runtime.
- Effective state Live or verified Testing; Hidden/Paused/Coming Soon cannot accept.
- Testing: explicit staging environment, non-production build context, approved
  branch, matching Netlify SITE_ID, matching server/browser/allowlisted staging
  Supabase URLs, and a staging project different from the declared production URL.
- Database tester enrollment, current accepted game terms, account restriction and
  maintenance checks, plus active paid membership when configured subscriber-only.
- Positive synthetic wallet funds, valid configured wager increment/limits, actual
  pool liquidity, single and combined exposure budgets, and full liability backing.
- Deposits/withdrawals/mode changes preserve the existing unresolved-exposure ordering.

Testing does **not** require a launch date, arming or public readiness approval.
It still requires valid terms and reconciled accounting. Admin status alone is not
staging tester enrollment. Subscription eligibility was not bypassed.

Public Live still requires visibility, explicit arming, UTC launch time reached,
public readiness approval, active terms, healthy accounting and the server flag.
Production builds cannot enable the testing override, even if a staging environment
marker is accidentally copied. Claims, accepted settlement and legitimate 24-hour
withdrawal processing keep their existing independent access/recovery rules.

## 3. Verified remote deployment configuration

Read-only Netlify inspection identified:

- Site `aiearnchat`, ID `69dd44f7-205c-4204-ba1c-9a59ae52adc3`.
- Testing deployment `6af31d7dd9b3ca9c2d4a002e`: Ready, branch `testing`, context
  `branch-deploy`, created 10 November 2026 at 13:34:53 UTC (14:34:53 Lagos).
- Main published deployment uses context `production`, branch `main`.
- The testing deploy has no build ID in the metadata. Build provenance was not
  inferred from that alone; approved local uploads must include the testing build
  context/branch, and main must be rebuilt separately from the same source.
- Both server/browser Supabase URLs have an `all` contextual value with the same
  project hostname; scopes include Builds and Functions.
- The service-role key has nonempty `branch-deploy` and `production` values, and
  those values are identical. Scopes include Builds and Functions.
- Public auth keys are configured across contexts; no key value was printed.
- The three original Diamond Flip enable/isolation keys are absent at site scope,
  and no shared Diamond Flip keys were found.
- `PAYMENTS_ENABLED=true` is inherited across contexts. No configuration was changed.

The corrected branch address could not be browsed unauthenticated by the HTTP
inspection tool because of repeated HTTP redirects. Deployment identity was
verified through Netlify's authenticated metadata, not inferred from that failure.
No authenticated browser session or current-user UUID was available to this agent.

## 4. Required staging configuration

Use a separate Supabase project or Supabase database branch with synthetic balances.
In Netlify, add **testing-branch-specific** overrides; do not replace the production
values or use the currently shared service-role key as a staging credential.

| Setting | Required testing value | Scope |
| --- | --- | --- |
| `SUPABASE_URL` | Isolated staging project URL | Builds + Functions |
| `NEXT_PUBLIC_SUPABASE_URL` | Same isolated URL | Builds + Functions |
| `SUPABASE_SERVICE_ROLE_KEY` | Staging project's own credential | Builds + Functions |
| Public anon/publishable auth keys | Matching staging project | Builds + Functions |
| `DIAMOND_FLIP_ENABLED` | `true` | Functions |
| `DIAMOND_FLIP_ENVIRONMENT` | `staging` | Functions |
| `DIAMOND_FLIP_STAGING_SUPABASE_URL` | Same isolated URL | Functions |
| `DIAMOND_FLIP_PRODUCTION_SUPABASE_URL` | Current production project URL (public reference, not a credential) | Functions |
| `DIAMOND_FLIP_STAGING_SITE_ID` | `69dd44f7-205c-4204-ba1c-9a59ae52adc3` | Functions |
| `DIAMOND_FLIP_STAGING_BRANCH` | `testing` | Functions |
| `PAYMENTS_ENABLED`, `PAYOUT_EXECUTION_ENABLED` | `false` for synthetic testing | Functions (and Builds if consumed there) |

`next.config.mjs` captures Netlify's build-time CONTEXT and BRANCH as nonsecret
`DIAMOND_FLIP_BUILD_CONTEXT` / `DIAMOND_FLIP_BUILD_BRANCH` constants. Use metadata from the actual target: hosted Netlify builds supply it. For an
approved locally built testing artifact, use `CONTEXT=branch-deploy BRANCH=testing`
for that build only. Never reuse the testing artifact on main or set a fake
non-production context for a production build. The runtime checks also require SITE_ID to match the
explicit allowlist. A production build is denied even on the same Netlify site.

After reviewing/applying the isolated migration chain, configure Testing and
Visible on. Arming and readiness may stay off and the date may stay empty. Enroll
test users in the isolated `diamond_flip_testers` table; provide synthetic paid
subscriptions when subscriber-only mode is selected, or deliberately select
Everyone in staging. Accept current terms, add real synthetic liquidity through
wallet deposits, and test the configured risk limits.

Changing Netlify variables and deploying the reviewed fixes remain user-authorized
release steps; neither was performed. The same code can later be promoted to main
with production environment values and the original public-launch controls.

## 5. Database readiness and current-user permissions

**Remote isolated staging readiness: not established.** The observed branch points
to the production database. No production database credential was used to run
staging schema probes, migrations, synthetic credits, bets or other transactions.

The screenshot suggests the older admin-read RPC works, but it does not prove all
required tables, RPC signatures, RLS/grants or current tester enrollment. Those
remote properties remain unverified. After deployment, the authorized admin page
shows safe runtime checks and `diamond_flip_diagnostics` results for tables, RLS,
RPC/table grants, private seeds, terms, registry, reconciliation, canonical audit
schema and the current authenticated admin's tester enrollment.

The new local migration is
`202611100003_diamond_flip_staging_availability.sql`. It changes functions and
permissions only: no wallet, fee, share or withdrawal arithmetic was changed.
Apply it to an isolated staging database first after reviewing the full chain.
Do not silently apply it to the shared production database as a staging shortcut.

## 6. Admin saving and error handling

After the fix, the actual PostgreSQL admin-save transaction succeeds and records
`previous_values` and `new_values` against the canonical audit schema. Authentication,
super-admin RBAC, MFA, reasons and accepted-exposure validation remain enforced.

The admin API now returns specific safe messages for missing columns/tables/RPCs,
permission failures and invalid settings. Server logs contain an operation name,
random diagnostic reference, database error code and HTTP status; no SQL text,
credential, private seed or arbitrary error message is logged. The browser displays
the reference and preserves a failed edit rather than showing false success.

**Saving on the live testing site was not performed and is not claimed as fixed
there.** The change requires review, isolated migration/application and deployment.

## 7. Netlify log review and scheduler constraint

The authenticated testing deploy contains the Next server handler and
`diamond-flip-scheduled`. Only the `testing` branch/deploy logs were requested.
For the 10 November UTC window, five pages containing 402 handler log entries were
inspected, with no relevant Diamond Flip/old_values/42703 diagnostics. The scheduler
log query returned no entries. This does not prove that admin saves were healthy:
the previous API caught the database error without logging it.

Netlify does not automatically schedule branch-deploy or Deploy Preview functions;
only published deploys run their schedule. For isolated branch testing, use the
provider's authenticated Run now control to verify recovery, then arrange a
published isolated worker or another approved isolated scheduler before claiming
an automatic 24-hour staging journey has passed. Do not add a public cron endpoint
or use the production worker with staging credentials. See
[Netlify scheduled-function limitations](https://docs.netlify.com/build/functions/scheduled-functions/).

## 8. Actual validation

| Check | Actual result |
| --- | --- |
| `npm run typecheck` | Passed |
| `npm run test:diamond-flip` | Passed, all three test files |
| `node --experimental-strip-types --test tests/*.test.mjs` | Passed, 52 test files |
| `DIAMOND_FLIP_TEST_TARGET=disposable-local-postgres node scripts/test-diamond-flip-db.mjs` | Passed, 12 scenario groups |
| Production-style application build with testing branch metadata and empty database credentials | Passed |
| Real admin component/CSS in headless Chromium at 320, 375, 390, 414, 768 and 1280 pixels | Passed: no document-wide overflow, fields fit, narrow forms stack, save/error controls usable |
| `git diff --check` | Passed |
| Live staging admin save / authenticated gameplay / real remote schema or tester probe | Not performed against the shared production project |
| Actual 24-hour staging scheduler journey | Not performed |

The PostgreSQL suite now uses the canonical audit column, proves that the earlier
save fails and rolls back, then verifies the repair. It tests testing access with
readiness/arming off and no date, enrolled versus unenrolled users, production
rejection, visibility off, terms/subscription guards, configured fees and financial
reconciliation. Existing fee, 1,000-flip/40-provider stress, concurrent claim and
24-hour withdrawal tests still pass. It uses a minimal dependency fixture, not the
entire live Supabase schema.

The browser harness uses the actual admin React component and CSS with synthetic
API responses; it verifies local UI save/error presentation, not real authenticated
Netlify/PostgREST behavior. External fonts and all network calls were disabled.
Its local screenshot is `/tmp/diamond-flip-browser/mobile-390.png`.

## Files changed for this repair

```text
.env.example
next.config.mjs
package.json
src/lib/diamond-flip/deployment.ts (new)
src/lib/diamond-flip/server.ts
src/lib/diamond-flip/rules.ts
src/app/api/admin/diamond-flip/route.ts
src/app/api/diamond-flip/route.ts
src/app/api/earn-more/route.ts
src/app/api/earn-more/notifications/route.ts
src/components/admin/DiamondFlipManagementPanel.tsx
src/components/admin/DiamondFlipManagementPanel.module.css (new)
src/components/diamond-flip/client.ts
src/components/App.tsx
src/components/EarnMorePage.tsx
src/app/globals.css
supabase/migrations/202611100003_diamond_flip_staging_availability.sql (new)
tests/diamond-flip-deployment.test.mjs (new)
tests/diamond-flip-api.test.mjs
tests/diamond-flip-foundations.test.mjs
tests/sql/diamond_flip_bootstrap.sql
tests/sql/diamond_flip_staging_before_fix.sql (new)
tests/sql/diamond_flip_staging.sql (new)
scripts/test-diamond-flip-db.mjs
docs/diamond-flip/staging.md
docs/diamond-flip/engineering-report.md
docs/diamond-flip/staging-availability-report.md (new)
```

Remaining blockers are deployment approval, isolated Supabase credentials and
migration verification, tester enrollment/eligibility, and an isolated scheduler
plan. No change weakens the production launch checks or alters the existing
financial formulas, fee burns, risk limits or mandatory withdrawal cooldown.
