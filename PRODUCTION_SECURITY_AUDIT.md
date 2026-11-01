# AI EARN production security and release audit

Audit date: 2026-11-01. Scope: the current workspace, four reachable Git revisions, the generated client bundle, package advisories, and read-only checks of `aiearn.chat`. No real payments, withdrawals, destructive production requests, or production migrations were performed.

## A. Executive summary

**Decision: NO-GO — Production Blocked.** The repository lacked RLS on the authoritative membership economics table; a forward migration now closes that gap but has not been applied to a database. The installed Next.js release is flagged critical by the production dependency advisory audit. A direct-call referral claim restriction is prepared as a migration, but its deployed behavior is unverified. The manual payout verification weakness found in this audit was deliberately restored to its prior implementation at the user's request and remains unresolved. Authentication, financial concurrency, and cross-user RLS tests still require an isolated database and test accounts.

Compilation and unit tests pass. Those results do not establish production authorization, settlement, or infrastructure safety.

### Application inventory

- 38 Next.js API route files, including 14 under `/api/admin`; the user UI is rendered by `/` and `/[...slug]` and covers dashboard, chat, deposit, withdrawal, rewards, referrals, leaderboard, membership, settings, and authentication flows. Staff navigation covers overview, users, team, subscriptions, rewards, payments, notifications, withdrawals, and maintenance.
- 32 forward Supabase migrations define 47 public tables, views, triggers, and 99 function definitions across revisions. Server actions and Supabase Edge Functions were not found in the repository. The callable API/RPC and SQL migration files are the authority for financial operations.
- One Netlify scheduled function, `netlify/functions/settle-referrals.mjs`, is configured hourly. `scripts/withdrawal-worker.mjs` is a separate process whose production schedule and execution are not represented in repository configuration. The Helius webhook is `/api/webhooks/helius`.
- External dependencies: Supabase Auth/PostgREST, Gemini, Cloudflare Turnstile, Solana RPC/USDC, Helius, and Netlify. The repository contains no Netlify project settings, DNS zone, production secret values, backup policy, or monitoring configuration.
- Auth entry points: direct Supabase signup, password login, PKCE callback, recovery, MFA, refresh, logout; server API bearer verification uses Supabase `/auth/v1/user`. Public key and Turnstile site key are browser visible by design. Private service, AI, Helius, Turnstile, and payout credentials are server variables.

## B. Vulnerability findings

### F1 — Critical: membership economics table lacked RLS

- **Affected:** `supabase/migrations/202610300001_stack_subscription_rewards.sql`, `public.membership_plans`.
- **Root cause and evidence:** It was the sole public table created by the 32 migrations without `ENABLE ROW LEVEL SECURITY` (47 tables scanned). No migration explicitly revoked `anon` or `authenticated` table privileges. Supabase installations may grant default public-schema privileges to these roles; the deployed grants were not inspected.
- **Impact:** If those roles held write grants, a client could alter prices and reward allowances used by invoice creation and reward computation. This is a release blocker even though the live privilege state is unverified.
- **Fix:** `202611010007_lock_membership_plan_writes.sql` enables RLS, revokes all ordinary client privileges, and grants the service role the table access needed by audited server paths. The public catalog remains served by `/api/plans`.
- **Verification:** Static coverage regression passes. The migration and direct PostgREST denied-write checks must be run in isolated staging before release.

### F2 — Critical advisory: installed Next.js version

- **Affected:** `package-lock.json` installs Next.js 14.2.35.
- **Root cause and evidence:** `npm audit --omit=dev --json` reported one critical, five high, and six moderate vulnerable package entries. The Next.js entry includes [Server Component denial of service](https://github.com/advisories/GHSA-q4gf-8mx6-v5v3) and other advisories. Advisory applicability varies by hosting and feature use; the audit alone does not prove each exploit is reachable here.
- **Impact:** The version is outside current fixed ranges reported by the registry. Availability and other security risks require a reviewed framework upgrade.
- **Fix:** Not changed during this audit because the advisory-suggested Next.js 16 update also changes framework and React compatibility. Upgrade in an isolated branch, retest Netlify integration, auth, middleware, all API routes, and production build. Review the Solana and Zod advisory chains at the same time. Do not use an unreviewed automatic major-version fix.
- **Verification:** Package advisory audit reproduced. Upgrade and applicability review remain open.

### F3 — High: referral claim bypassed account restrictions

- **Affected:** `claim_referral_rewards()` and `/api/referrals/claim`.
- **Root cause and evidence:** The authenticated RPC used `auth.uid()` and row locking but did not call `admin_user_is_restricted`; a direct Supabase RPC call bypassed API-only controls and credited the spendable diamond wallet.
- **Impact:** A suspended or blocked account could claim and receive referral diamonds.
- **Fix:** `202611010006_restrict_referral_claims.sql` checks restriction and maintenance status before claiming; the API now returns the existing financial-operation block response. The atomic row locks and wallet credit remain intact.
- **Verification:** Static regression passes. Staging calls with a suspended account, a normal account, and concurrent claims are still required.

### F4 — High: manual payout verification did not bind the treasury source

- **Affected:** `src/lib/withdrawals/solana.ts`, `/api/admin/withdrawals`.
- **Root cause and evidence:** The previous check accepted a finalized USDC transfer with the exact destination and amount without verifying the configured payout wallet's token account or transfer authority.
- **Impact:** An unrelated transfer could be recorded as an AI EARN payout by an authorized reviewer, causing reserved diamonds to burn and a false completion record.
- **Status:** Unresolved by explicit rollback request. The code now matches the pre-audit verification logic at Git revision `d3d890ad722d82c1c886df7c2c5ee9baeee9ebfa`.
- **Restored behavior:** It verifies a finalized successful transaction, the destination wallet's native-USDC ATA, the exact destination balance increase, and a `transferChecked` instruction with the expected destination, mint, amount, and decimals. It does not validate the sender token account or transfer authority, and does not require a configured payout wallet.
- **Impact:** An unrelated matching USDC transfer can be recorded as the withdrawal payout by an authorized Super Admin, burning reserved diamonds and completing the withdrawal falsely.
- **Verification:** The restored function body was compared with the function from the named Git revision. This confirms the requested rollback, not payout security. Do not treat withdrawals as security-audited or production-safe on this basis. No funds were sent.

### F5 — Medium: stale financial value in plan response and Rewards UI

- **Affected:** `/api/plans` and the Rewards button in `src/components/App.tsx`.
- **Root cause and evidence:** The plan endpoint substituted `100` diamonds per USDC when the settings query failed. Rewards also hardcoded a 100-diamond button threshold while Admin may change the minimum.
- **Impact:** Users could see an invented conversion rate or an incorrect withdrawal eligibility prompt.
- **Fix:** The plan endpoint returns `null` if the authoritative rate is unavailable. The Rewards button opens the withdrawal screen, which displays current server terms and enforces the real minimum.
- **Verification:** Typecheck, unit suite, and build pass. Browser confirmation remains open.

### F6 — Medium: raw database errors could disclose input in logs and error references

- **Affected:** `/api/chat` error handling.
- **Root cause and evidence:** PostgREST error message, details, and hint were logged, and a sanitized fragment of the message appeared in the user-facing error reference. Database errors can contain client input.
- **Impact:** Chat content or account data could enter operational logs or error UI.
- **Fix:** Logs now include status and database code only; user references contain a constrained code.
- **Verification:** Typecheck and chat tests pass. Production log retention and access controls remain unverified.

### F7 — Medium: manual deposit attribution needs stronger operator evidence

- **Affected:** `associate_manual_usdc_payment()` and payment review workflow.
- **Root cause and evidence:** An unmatched finalized transfer can be associated with a user's own intent using its public signature; a signature proves the transfer, not who funded it. Staff approval is still required for activation.
- **Impact:** A claimant may submit someone else's unmatched transfer for manual review. An operator could misattribute it if relying on the signature alone.
- **Recommendation:** Require independent payer evidence and document a two-person review for ambiguous transfers, or add a signed source-wallet challenge to the review process. Preserve the automatic exact-amount path.
- **Verification:** Source review only; isolated adversarial review workflow test is pending.

## C. Secret exposure report

The audit scanned 177 nonignored workspace files, four reachable Git revisions, and 17 generated static assets with patterns for service-role JWTs, secret Supabase keys, Google keys, private-key blocks, and common private credential assignments. No high-confidence private credential was found in those sources. One JWT found in a client bundle decoded to the Supabase `anon` role, which is an intended public credential. Configured private environment values were compared in memory with the generated client assets; none matched. Actual values were not printed.

This does not establish that older unreachable Git objects, CI artifacts, deployment logs, or public source maps are clean. Production environment variable scopes and secret rotation history remain unverified. If a private key is found in a public deployment or Git history later, rotate it; removing the text from source is insufficient.

## D. Database security report

After the new migration, all 47 public tables created by repository migrations have an RLS enable statement. A static scan found no `SECURITY DEFINER` function declaration without an explicit `search_path` among the 99 function definitions scanned. The scan does not replace a live `pg_class`, `pg_policies`, `information_schema.role_table_grants`, and `pg_proc.proacl` inspection.

The financial tables generally use owner-scoped read policies or service-role-only RPCs. `membership_plans` was the exception and is addressed by migration 007. Referral claim now checks restriction inside its authenticated RPC. Live RLS grants, storage buckets, direct RPC execution grants, and cross-user read/write attempts with two staging accounts remain unverified.

## E. Financial integrity report

- **Payments:** Source checks require finalized transactions, official native USDC mint, configured token account, exact token balance increase, and unique signature. SQL uses exact-amount invoice matching, idempotency keys, and review for ambiguous transfers. The deployed RPC versions and webhook retry queue have not been verified against a staging chain feed.
- **Subscriptions:** The baseline migration matches approved Free, Starter, Basic, Pro, Business, and Elite price/reward/chat values. A read-only production `/api/plans` response on audit day also matched all six approved rows. Production plan versions, active subscription counts, and historical snapshots were not inspected. SQL constrains paid terms to 30 days, independent expiries, and at most three active tiers.
- **Diamonds and referrals:** Chat reservation, completion, ledger uniqueness, fractional referral settlement, and claim row locks were reviewed and unit tests pass. The production wallet-versus-ledger reconciliation query was not run. The 10% referral rate and acquisition caps are fixed policy in migrations/code, not an Admin-configurable setting; avoid presenting them as dynamic without a versioned policy design.
- **Withdrawals:** SQL reserves balance atomically, snapshots conversion/fee/processing notice, and finalizes burns after payout verification. Manual payout verification has the documented unresolved source validation gap after the requested rollback. Staging concurrency and on-chain settlement checks remain necessary. No withdrawal PIN work was introduced.

## F. Functionality report

Passed locally: TypeScript (`npm run typecheck`), lint command (`npm run lint`, with two existing warnings), 24 automated test files (`node --test tests/*.test.mjs`), and `npm run build`. New tests cover payout source validation, claim restriction migration presence, and public-table RLS coverage. Existing tests cover auth guards, Turnstile request wiring, chat idempotency, payment verification, webhook retry, withdrawal math, referrals, plans, and ledger logic. Most are mocked or source-level tests.

Not verified end to end: signup, password reset, login redirects, session refresh across browsers, Turnstile server acceptance, every mobile UI control, cross-user database isolation, payment invoice-to-chain settlement, live subscription activation, concurrent withdrawals, referral claim races against a real database, Admin MFA and role changes, production email delivery, and user-visible About/FAQ after deployment. These require an isolated staging environment and test accounts. No successful live financial test is claimed.

## G. Infrastructure report

Read-only checks on 2026-11-01 showed `http://aiearn.chat` redirected to HTTPS, `https://www.aiearn.chat` redirected to the apex, TLS succeeded, and Netlify served the apex with HSTS and `nosniff`. `/api/plans` returned the approved catalog. `/api/public/platform-info` returned HTML rather than JSON, showing that the current deployment does not serve this workspace's new API route. The apex HEAD response was HTTP 307 without a `Location` header in the observed response; investigate with Netlify routing logs and a browser trace before release.

Not verified: Netlify environment scopes and branch isolation, Supabase Auth Site URL and redirect allowlist, Turnstile production hostname and secret, Helius webhook secret and delivery, DNS ownership, certificate renewal, worker scheduling, referral settlement executions, Supabase backups/recovery, logs and alerts, connection limits, production migration status, and incident response. There is no `netlify.toml` or CI workflow in this repository to confirm those settings.

## H. Changes made in this audit

- Code: `src/lib/withdrawals/solana.ts`, `src/app/api/admin/withdrawals/route.ts`, `src/app/api/referrals/claim/route.ts`, `src/app/api/plans/route.ts`, `src/app/api/chat/route.ts`, `src/components/App.tsx`.
- Forward migrations prepared only: `202611010006_restrict_referral_claims.sql`, `202611010007_lock_membership_plan_writes.sql`.
- Tests: `tests/referral-claims-migration.test.mjs`, `tests/database-rls-coverage.test.mjs`.
- Report: `PRODUCTION_SECURITY_AUDIT.md`.

The workspace contained unrelated pre-existing modifications and pending migrations before this audit. No existing user records were changed. Migration 005 for public support email was prepared in the earlier Settings implementation and also needs staging review.

### Requested withdrawal verification rollback

The payout verification function was restored to the exact body at Git revision `d3d890ad722d82c1c886df7c2c5ee9baeee9ebfa`. The route call and response text were restored to their pre-audit forms. Unrelated destination ATA support, audit reason handling, support email settings, liquidity reporting, permission checks, and migration error responses in the route and Solana module were preserved. The regression test requiring treasury source and authority validation was removed because it tested the intentionally reverted behavior. This rollback intentionally restores the unrelated matching transfer weakness described in F4.

## I. Remaining risks and prioritized remediation

1. **Release blocker:** apply and verify migrations 005–007 in isolated staging, including direct denied writes to `membership_plans`, restricted referral claim denial, and normal claim success. Review all prior pending migrations in order before production approval.
2. **Release blocker:** move off the advisory-flagged Next.js 14 release in a reviewed upgrade; rerun the complete application and Netlify tests. Review Zod and Solana dependency advisories for reachable use and compatible fixes.
3. **Release blocker:** verify live database privileges, RLS, RPC grants, storage policies, and cross-user isolation with two staging users; reconcile production wallet and financial ledgers before launch.
4. **Release blocker:** prove production Turnstile, Auth redirects, Helius delivery, settlement schedule, payout reconciliation, backup restoration, and alerts with nonfinancial staging exercises.
5. **High security priority:** restore treasury-bound manual payout source and authority validation before allowing manual completion; the current implementation accepts a matching transfer from an unrelated sender. The rollback is documented at the user's request and is not a security fix.
6. **Medium:** add a tested Content Security Policy. The current middleware sets frame, referrer, permissions, HSTS, and MIME headers but no CSP; Turnstile, Supabase, Next.js scripts, and Gemini must be accounted for without breaking login.

## J. Production release checklist

- [ ] Review and apply pending migrations in staging, then test RLS and financial RPCs under `anon`, ordinary user, moderator, Super Admin, and service role.
- [ ] Complete a compatible Next.js/dependency upgrade and rerun advisory audit, TypeScript, lint, all tests, and Netlify production build.
- [ ] Exercise signup, CAPTCHA, login, callback, recovery, refresh, logout, and restricted-account behavior with test accounts.
- [ ] Reconcile wallet balances and ledgers; test concurrent chat rewards, claims, subscriptions, withdrawals, refunds, and payout finalization in isolated staging.
- [ ] Verify production Auth URL allowlist, Turnstile hostname, Helius webhook secret/retries, job schedules, monitoring, backups, and restoration.
- [ ] Check deployed API content types and version, especially `/api/public/platform-info`, and investigate the apex 307 response.
- [ ] Approve production migration and deployment separately after staging evidence is reviewed; run post-deploy smoke checks without real funds.

**Final decision: NO-GO — Production Blocked.**
