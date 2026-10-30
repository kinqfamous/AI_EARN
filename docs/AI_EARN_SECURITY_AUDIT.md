# AI EARN security and production readiness audit

**Date:** 2026-10-30  
**Scope:** Read-only review of the working tree, including uncommitted files. No remote database, live Solana transaction, or production deployment was changed.  
**Status:** Initial audit with AE-02, AE-04, AE-05, and AE-06 remediations in the working tree. **Not ready for unrestricted real payments or USDC withdrawals.** Passing local checks establish compilation and selected local logic only.

## A. Executive summary and architecture

AI EARN is a Next.js 14.2.35 / React 18 / TypeScript application. Browser pages share `src/components/App.tsx`; Next.js API routes use a Supabase service key on the server. Supabase Auth supplies bearer sessions. PostgreSQL functions implement subscriptions, rewards, referrals, staff actions, deposits, and withdrawals. Helius calls the deposit webhook; the application independently queries Solana RPC. Gemini streams chat replies. Manual withdrawals are verified against Solana RPC before the database burns reserved diamonds. An older automatic payout worker remains in the repository but is separately gated.

| Area | Main implementation | Current assessment |
| --- | --- | --- |
| Auth and profile | `src/lib/supabase/auth.ts`, profile migration 004/006 | Implemented; live signup and legacy migration compatibility unverified |
| Staff and MFA | `src/lib/admin/auth.ts`, admin routes, migration 007 | Server role checks present; direct endpoint tests absent |
| Chat and history | `/api/chat`, `/api/chat/history`, migrations 011/014/015 | Client sync removed; legacy imports separated; migration 015 not verified on Supabase |
| Diamond rewards | migrations 001/011/013/016, `/api/diamonds` | Atomic quota and paid ledger present; Free referral event fix pending staging verification |
| Subscriptions | migrations 001/009/017, `/api/plans`, `/api/payments` | Catalog now reads Supabase; cap migration prepared, not applied |
| Referrals | migration 002, `/api/referrals`, `netlify/functions/settle-referrals.mjs` | Hourly Netlify scheduler code with bounded RPC retries; production deploy not verified |
| Deposits | migration 009, Helius webhook, RPC verifier | Finality and mint/destination checks; manual approval amount gap |
| Withdrawals | migration 003/012, user/admin APIs | Atomic reservation and manual verification; treasury source proof gap; enforcement guard fixed locally |
| Notifications/leaderboard/settings | routes and `App.tsx` | Partial; some settings controls are placeholders |

The repository has no CI workflow or deployed integration-test harness visible in the inspected tree. Live Supabase migration state, RLS behavior, deployed environment values, Helius webhook settings, transaction finality behavior, and treasury liquidity are **NOT VERIFIED**.

## B. Vulnerability and defect register

All statuses below are **Open, code-confirmed** except AE-02, AE-04, AE-05, and AE-06, which are **fixed locally**. AE-02 and AE-04 have direct-handler tests; AE-05 has local commission arithmetic tests; AE-06 has catalog/entitlement tests and a live configuration preflight. Database migration behavior remains unverified until applied and tested in staging. “Scenario” describes what could happen; it is not a claim that exploitation occurred.

| ID / severity | Location and affected path | Evidence, scenario, and impact | Recommended correction and verification |
| --- | --- | --- | --- |
| AE-01 **Critical** | `supabase/migrations/202610300009_sol_usdc_payment_intents.sql:125-150`, `:154-169`; `/api/admin/payments`, `/api/payments/[paymentIntentId]/claim` | `associate_manual_usdc_payment` can attach a valid but underpaid receipt to a plan request; `review_usdc_payment` checks only that an intent exists, then inserts an active subscription. Staff error or abuse can activate a higher-priced plan for an insufficient payment. | Make review compare verified receipt amount to the intent quote and require a distinct, audited exception procedure for underpayment. Test a $0.01 receipt against each paid plan, including direct API calls and duplicate review. |
| AE-02 **High — fixed locally** | `src/app/api/payments/create-intent/route.ts`, `src/app/api/payments/[paymentIntentId]/claim/route.ts`, `src/app/api/withdrawals/route.ts`, `src/lib/admin/auth.ts` | These user financial routes previously authenticated without checking account restrictions or maintenance. They now call a shared server guard before financial mutations. Webhook and staff reconciliation, plus owner read-only status, remain accessible. | Direct-handler test covers suspended, blocked, maintenance, and active states across all three POST routes. Live deployed behavior remains **NOT VERIFIED**. |
| AE-03 **High** | `src/lib/withdrawals/solana.ts:92-127`; `/api/admin/withdrawals` | Manual payout verification checks finalized USDC increase at the destination, but does not require the configured treasury source or payout authority. A staff member could accidentally record an unrelated transfer as this payout, burning reserved diamonds without proving treasury payment. | Verify source token account and authority against the configured payout wallet, then finalize through an atomic attempt record. Test same-amount transfers from another sender. |
| AE-04 **High — fixed locally** | `src/app/api/chat/history/route.ts`, `src/app/api/chat/route.ts`, `supabase/migrations/202610300015_separate_legacy_chat_history.sql` | Previously, browser `mode=sync` could merge arbitrary assistant text into authoritative history. The route now rejects sync writes; the chat server writes verified records. A separate, one-time legacy import has a 50-conversation/300-message/750-KB account cap and is labeled unverified. Migration 015 revokes direct message deletion and locks stored content/provenance. | Direct-handler test passes for rejected forgery, one-time legacy import, cap, and source-scoped deletion. **SQL trigger behavior is NOT VERIFIED** until migration 015 is applied and tested in staging. |
| AE-05 **High — fixed locally** | `supabase/migrations/202610300011_authoritative_chat_diamond_minting.sql`; `supabase/migrations/202610300016_free_chat_referral_earnings.sql` | Previously, Free chat credited the wallet without a canonical earning event. Migration 016 adds an AFTER UPDATE trigger for a positive Free reward completing; it calls the existing referral recorder in the same transaction. The paid path already records its event. A unique chat request ID prevents duplicate events. | Pure Free and stacked paid settlement arithmetic tests added. Trigger execution, rollback, one-event-per-request, and settlement must be tested on staging. Historical Free rewards are not backfilled. |
| AE-06 **High — fixed locally; migration awaiting review** | `supabase/migrations/202610300017_subscription_reward_cap_defaults.sql`; `src/app/api/plans/route.ts`; `src/lib/plans/catalog.ts`; membership UI | Live preflight returned all six prior seed caps; all `updated_at` values were identical. No matching plan-cap event was found in `admin_audit_logs`, and the app has no plan-edit action. The frontend catalog now reads Supabase. Migration 017 changes only the six cap fields and aborts if a value is neither the prior seed nor approved default. | Local tests cover all six mapped caps and per-plan reward calculation. Migration 017 has **not been applied**. Test effective SQL enforcement and catalog route against staging after approval. It does not edit wallet or subscription rows or historical earnings. Existing paid subscriptions already above a newly lowered cap would earn no more until expiration; balances and their recorded earnings remain intact. A count of affected active subscriptions was not queried. |
| AE-07 **Medium — fixed locally; deployment pending** | `netlify/functions/settle-referrals.mjs`; `src/lib/referrals/settlement-worker.mjs`; `supabase/migrations/202610300002_referrals.sql:268-340` | A Netlify Scheduled Function now invokes the existing service-role-only settlement RPC hourly. It settles the previous completed UTC date, retries transient failures up to three times per run, and logs a result for monitoring. Repeated hourly calls are safe because the SQL function skips completed referrer/date settlements. Netlify deployment and live schedule status remain **NOT VERIFIED**. | Unit tests cover UTC date selection, authenticated RPC, retry behavior, and failure handling. Publish with server-side Supabase environment variables, then verify the Netlify Scheduled badge, next invocation, and successful job log. Verify one ledger credit per referrer/date in staging. |
| AE-08 **Medium — remediated in code; migration pending deployment** | `src/app/api/chat/route.ts`; `supabase/migrations/202610300018_chat_request_single_flight.sql` | The route now requires an explicit reservation claim before calling Gemini. The reservation RPC serializes requests per account, rejects a live duplicate as in progress, preserves completed requests, and reclaims stale reservations after two minutes. | Regression test `npm run test:chat-idempotency` passes with two concurrent identical requests and one mocked provider call. Apply migration 018 to the linked Supabase project before deploying the updated route. |
| AE-09 **Medium — remediated in code; migration pending deployment** | `src/components/App.tsx`; `src/app/api/profile/settings/route.ts`; `supabase/migrations/202610300019_account_settings.sql` | Password changes now call Supabase Auth. Wallet address and notification preferences are stored in a private account-scoped table and reloaded from the server. Product/reward notification opt-out hides in-app notifications. Email update preference is stored, and the UI says delivery is not active yet. | `npm run test:account-settings` verifies save/reload across requests and rejects invalid wallet addresses. Apply migration 019 before deploying the new API/UI; browser settings reload uses the authenticated account so settings follow the user across devices. |
| AE-10 **Medium — remediated in code; migration pending deployment** | `src/components/App.tsx`; `src/lib/admin/auth.ts`; `supabase/migrations/202610300020_versioned_terms_acceptance.sql` | Signup requires current terms and the Auth database trigger rejects missing or stale acceptance metadata, then records an immutable row. Existing and signed-in users are not prompted to check terms; acceptance is checked only during signup. | `npm run test:terms-acceptance` verifies mandatory signup metadata and confirms there is no login or account-time terms gate. Apply migration 020 before deployment so signup enforcement and acceptance persistence work in Supabase. Trigger behavior remains unverified against staging Supabase. |
| AE-11 **Medium — remediation prepared; live verification pending** | `supabase/migrations/202610300006_profile_trigger_legacy_id.sql`; `supabase/migrations/202610300021_canonical_profile_signup_trigger.sql` | Migration 006 writes `auth.users.id` to both `profiles.id` and `profiles.user_id` when the legacy column exists. New migration 021 inventories non-internal `auth.users` triggers and removes only functions that write to `public.profiles` or invoke the canonical profile writer, then recreates exactly one canonical profile trigger. Referral and terms triggers are preserved. The earlier logs showed an expected referral trigger plus the profile trigger, but did not prove the live set was clean. | `npm run test:profile-trigger-cleanup` passes. Migration 021 has not been applied, and the linked staging trigger inventory, real signup, and wallet-credit flow remain unverified. Apply on staging, inspect migration notices and trigger inventory, then test signup and a reward wallet credit before production. |
| AE-12 **Low — documentation updated; live deployment unverified** | `docs/backend-integration.md`; `docs/gemini-chat.md`; `docs/admin-management.md`; related beta guides | Documentation now describes the server-backed Supabase/Gemini chat, persistent history, plan rewards, verified payment-intent flow, manual payout mode, and deployment gates. It distinguishes code in this repository from features confirmed active on a deployed domain. | Content reviewed against current routes, migrations, and `.env.example`. Production schema, webhook, scheduled function, and switches remain unverified and must be checked in their respective dashboards before public launch. |

**Additional review limits and follow-up:** Local regression coverage now checks that the admin payment-review endpoint rejects anonymous and ordinary users and still enforces MFA for a moderator; API mutations reject mismatched, opaque, and malformed `Origin` headers (with the Helius server webhook exempt); transient webhook persistence failures return retryable `503`; and the Solana receipt verifier covers lookup-table accounts, failed or unfinalized transactions, malformed amounts, wrong mint/destination, and signature mismatch. These are local handler/unit tests using mocked services, not staging evidence. Actual RLS/grant execution, database transaction races and idempotency, delivery/retry behavior from Helius, endpoint privilege behavior against deployed Supabase, and live Solana RPC edge cases remain **NOT VERIFIED** because no staging exercise was run. The client still stores Supabase access and refresh tokens in browser storage (`src/lib/supabase/auth.ts`); the Origin guard and response headers do not remove that token-exposure risk. No XSS exploit was established, and moving auth to `HttpOnly` cookies remains separate work before claiming that risk is fixed.

## C. Hard-coded configuration register

| Value | Location | Current use / correct source / conflict |
| --- | --- | --- |
| Six plan prices, quotas, reward rates, caps | `public.membership_plans`; migrations 001/009/017; `/api/plans` | **Database business setting.** Frontend now uses the server-provided table values. Migration 017 sets approved initial cap defaults but is not applied. Review future changes as explicit plan configuration updates. |
| Referral 10%, acquisition caps 5/20/50 | `supabase/migrations/202610300002_referrals.sql:210-215,255-261`; `src/components/App.tsx:375` | **Database business setting** if admins must change it. Currently embedded in SQL and UI; no versioned dynamic rate found. |
| 30-day subscription duration | migrations 001/009 | **Database business rule.** Snapshot duration at activation if it becomes configurable. |
| 100 diamonds/USDC, minimum 100, daily 10,000, 10% fee | `supabase/migrations/202610300003_withdrawals.sql:18-29` | **Database business settings.** Existing withdrawal settings and admin update RPC supply effective values; verify UI and API against live row. |
| Mainnet USDC mint and 6 decimals | `src/lib/payments/verification.ts:2-3`, withdrawal Solana module | **Security constants**, tightly controlled. Keep fixed for mainnet native USDC. |
| RPC URLs, keys, receiving wallet, webhook secret, admin email, feature switches | `.env.example`, payment/withdrawal config | **Environment settings/secrets.** Confirm deployment values without publishing them. |
| Gemini model, max context/output, 30-second timeout | `src/app/api/chat/route.ts:9-12,175-180` | Model is **environment setting**; limits are operational constants that need measured usage budgets. |
| 30-day history, 100 conversations, 5000 messages | `src/app/api/chat/history/route.ts:20-28` | **Product/retention constants**. Retention is opportunistic on history GET, not a scheduled deletion. |
| Colors, labels, layout sizes | `src/app/globals.css`, components | **Presentation constants**; no business configuration required. |

## D. Feature completion matrix

“Working” means code path exists and local checks passed. It does **not** mean live integration was tested.

| Feature | Implemented | Working / tested | Secure assessment and missing work |
| --- | --- | --- | --- |
| Email registration, verification, login, reset, logout | Yes | Local code review only | Live Auth/signup trigger tests needed; versioned terms missing |
| Admin bootstrap, moderator assignment/removal, MFA | Yes | Pure RBAC tests pass | Direct route and stale-session tests needed |
| Chat, quota, diamond awards | Yes | Stream/parser and referral arithmetic tests pass | Duplicate in-flight provider request; migration 016 needs staging verification |
| 30-day account chat history | Yes | Direct-handler test passes | Legacy import separated; migration 015 and retention behavior still need staging verification |
| Subscription stacking | Yes | Pure entitlement tests pass; six plan rows map to the UI and reward calculation | Migration 017 not applied; database enforcement and catalog route need staging verification |
| Referrals | Partial | Pure calculations and scheduler worker tests pass | Netlify deployment not verified; Free chat trigger needs staging verification |
| Deposit and automatic activation | Yes, gated | Pure receipt tests pass | Underpayment manual-review gap; live webhook/RPC not tested |
| Manual withdrawal | Yes, gated | Pure math/verifier tests pass | Treasury-source proof, restriction enforcement, staging reconciliation needed |
| Auto withdrawal worker | Present, separately gated | Not tested live | Keep disabled while manual mode is intended |
| Notifications, leaderboard | Yes | Leaderboard masking tests pass | Live access/privacy checks needed |
| Settings, Terms, Privacy | Partial | Build only | Some settings buttons are placeholders; acceptance not persisted; standalone Privacy Policy route not found |
| Maintenance | Partial | Code review only | Only chat enforces it among sampled user mutation routes |

## E. Database security review

- **RLS:** Financial, staff, referral, chat, and payment tables enable RLS in their migrations. Sensitive writes generally revoke `anon` and `authenticated` grants and use service-role RPCs. This is a favorable design, but actual remote grants/policies were not queried.
- **Functions:** Most privileged functions revoke public execution and require service role. Some older functions use `search_path=public` or `public,pg_temp`; audit every installed function on staging before trusting the current remote schema.
- **Constraints:** Unique active plan per user/tier, three-plan trigger, payment signature PK, chat request PK, withdrawal idempotency key, and payout-signature uniqueness are present. The manual payment review function lacks price and active-plan checks (AE-01).
- **Wallet integrity:** Withdrawal reserve/burn/refund use locked wallet rows and ledgers. Migration 016 links future positive Free chat credits to canonical referral earning events; remote execution is unverified. Signup does not visibly create `diamond_wallets`; reward paths lazily create it.
- **Migration safety:** 001 seeds/upserts initial cap values, 009 writes price values, 012 enables withdrawal settings, 004/006 address legacy profile tables, and 017 conditionally reconciles approved initial caps. Migration 017 changes no subscription, reward, or wallet rows and is not applied. Apply only after reviewing the live preflight and impact assessment. The supplied history showed earlier migration failures.

## F. Financial security review

| Workflow | Verified in code | Remaining risk |
| --- | --- | --- |
| Chat rewards | Atomic reservation, completion, idempotent request ID, paid contribution ledger; Free referral event fix in migration 016 | Migration 016 unverified on staging; repeat provider calls with a reserved ID |
| Subscription activation | Exact quote auto-match, unique signature, active tier index | Manual approval can activate an underpaid receipt; actual concurrent DB behavior untested |
| Deposit verification | Server RPC finality, official mint, configured token account, positive exact base-unit delta | Live network, webhook delivery, refund/recovery workflow unverified |
| Withdrawal reservation | Server-side wallet validation and SQL row lock, quote snapshots, daily limit | Restricted accounts can submit; live concurrency not tested |
| Manual payout | Finalized signature, USDC destination and amount, unique signature | Treasury source/authority not proved (AE-03) |
| Reconciliation | Attempt/status tables and held/uncertain paths exist | Operator procedure and failure drills not tested; do not release uncertain reservations automatically |

## G. Missing and incomplete functionality

Required before live operation: close AE-01 and AE-03, verify AE-02 and AE-04/05/06 remediations after deployment, reconcile plan economics, apply/verify migrations in staging, prove webhook and manual payout end to end without real funds, schedule referral settlement if promised, establish an operational reconciliation procedure, and replace misleading settings controls. Optional improvements include dedicated retention scheduling, CI security gates, and user-facing privacy controls beyond the present 30-day chat history.

## H. Prioritized remediation plan

- **P0:** Fix AE-01. Until verified, disable manual approval of underpaid/unmatched receipts. Keep live payouts disabled until AE-03 is fixed and tested.
- **P1:** Fix AE-03; verify AE-02 after deployment, review/apply/test migrations 015/016/017 for AE-04/05/06, verify remote grants and concurrent DB behavior in staging.
- **P2:** Verify the scheduled referral settlement after Netlify deployment, prevent duplicate Gemini calls, persist terms acceptance, implement or accurately disable placeholder settings, test maintenance/reconciliation.
- **P3:** Reconcile old docs, add routine retention cleanup and CI coverage.

Safe code-only changes can be reviewed in small batches. Database schema changes, changing financial rules or existing records, and enabling live payment/payout switches require a separate reviewed rollout.

## I. Verification results and limitations

| Command/check | Result | Scope |
| --- | --- | --- |
| `npm run typecheck` | PASS | TypeScript only |
| `npm run lint` | PASS, no warnings/errors | Static lint only |
| `npm run build` | PASS, Next.js 14.2.35 | Production compile; loads local env without printing secrets |
| `npm run test:payments` | PASS, 7 tests | Pure verification/matching logic |
| `npm run test:subscriptions` | PASS, 11 tests | Plan catalog mapping, six approved caps, entitlement/reward calculations |
| `npm run test:referrals` | PASS, 8 tests | Pure referral logic, including Free and stacked paid settlement arithmetic |
| `npm run test:referral-settlement` | PASS, 5 tests | Scheduled worker UTC date selection, RPC credentials, retries, and failure behavior |
| `npm run test:chat` | PASS, 3 tests | Stream parser |
| `npm run test:chat-client` | PASS, output truncated in capture | Client parser; test count not recorded |
| `npm run test:admin-rbac` | PASS, 8 tests | Pure permissions logic |
| `npm run test:financial-guards` | PASS, 1 direct-handler regression test | Fake Supabase responses; all three financial POST routes in suspended, blocked, maintenance, and active states |
| `npm run test:admin-endpoint-auth` | PASS, 1 direct-handler regression test | Fake Supabase responses; payment review rejects unauthenticated/non-staff users and requires MFA for moderators |
| `npm run test:request-origin` | PASS, 3 cases | Same-origin, cross-origin, opaque, malformed, insecure production, and local development Origin cases |
| `npm run test:helius-retry` | PASS, 1 direct-handler regression test | Mocked persistence failure returns 503, then a retry succeeds; does not exercise Helius delivery or database deduplication |
| `npm run test:chat-history` | PASS, 1 direct-handler regression test | Fake Supabase responses; forged sync denied, legacy import isolated/one-time/capped, labeled reads and scoped deletion |
| `npm run test:leaderboard` | PASS, 2 tests | Masking logic |
| `npm run test:redemption` | PASS, 10 tests | Pure math/verifier logic |
| `npm audit --offline --omit=dev --json` | No cached production advisories reported | Offline cache is not a current vulnerability scan |
| Live Auth, Supabase SQL/RLS, Helius delivery, database concurrency, Solana payout, deployed endpoint tests | **NOT VERIFIED** | Local mocks do not substitute for staging; no staging exercise was run |

The initial audit changed only this report. AE-02, AE-04, AE-05, and AE-06 were then remediated in the working tree. Migrations 015, 016, and 017 are written but **not applied** to a live database. A Netlify Scheduled Function for AE-07 is implemented but not deployed or live-verified. The AE-06 follow-up passed `npm run test:subscriptions` (11 tests), `npm run test:referrals` (8 tests), `npm run typecheck`, `npm run lint`, `npm run build`, and `git diff --check`. The AE-07 follow-up passed `npm run test:referral-settlement` (5 tests). A read-only live query found all six prior seed caps and no matching admin audit event. No remote database schema, financial records, deployment settings, or real funds were changed.
