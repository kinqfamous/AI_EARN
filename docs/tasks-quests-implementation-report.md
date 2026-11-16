# AI EARN Tasks, Quests and Community Tasks — implementation report

Date: 2026-11-13, Africa/Lagos. Local implementation only. No remote migrations, commits, pushes, merges or deployments were performed. Community funding defaults to disabled. Quest 001 defaults to draft.

## A. Executive summary

Implemented a configurable earning campaign system alongside the existing X task. Administrators can build official tasks and numbered quests, configure their requirements, review evidence, manage lifecycle states and inspect claims, progress and audit records. Users can browse campaigns, join, submit lightweight proof, check server-verified progress and claim earned rewards through dedicated detail/history views.

Community campaigns use existing wallet diamonds, exact database quotes, creator reservations, approval before activation, a separate transfer journal, funded participant claims and protected refunds. Existing official reward minting remains separate. The legacy X task retains its original records, final reviews and reward behavior. Predict Number and Diamond Flip implementation and settlement code are unchanged.

Local transaction, security and responsive tests have run. This is **not a production-readiness certification**: staging migration-chain, live authentication/payment integration and the outstanding baseline test failures require review before launch.

## B. Repository audit and reuse

The audit and dependency plan were recorded before implementation in `tasks-quests-implementation-plan.md`.

| Existing system | Integration |
| --- | --- |
| `EarnMorePage.tsx` | Preserve Games rendering, access buttons, game navigation and state. Extend the task section and append Community Tasks. |
| `SocialTaskPage.tsx`, `SocialTasksPanel.tsx`, social task APIs | Retain legacy X submissions and direct audited reward-on-approval. Add lifecycle controls in place; do not copy historical submissions into new entitlements. |
| `ManagementPage.tsx`, `App.tsx` | Reuse the existing `/admin/social-tasks` panel. Add `/admin/community-tasks` and moderator operational review access. |
| `admin/auth.ts`, `server-auth.ts`, request-origin guard | Reuse verified email sessions, primary-admin identity, MFA, maintenance/restriction checks and trusted mutation origins. |
| `diamond_wallets`, `admin_adjust_diamonds` | Existing wallets remain authoritative. New official claims use the existing idempotent support-compensation mint pipeline and adjustment ledger. |
| `crypto_payments`, `payment_intents` | Qualify only approved purchases with authoritative block/review timestamps and eligible plans. Existing subscription activation and stacking constraints are untouched. |
| `referral_relationships`, `auth.users`, `chat_reward_requests` | Verify new attribution, email confirmation, eligible completed conversations, deadlines and abuse restrictions. Lifetime commission accounting is untouched. |
| `user_notifications`, broadcast notifications, admin notification reads/events | Reuse in-app notifications, one Quest-opening broadcast and persistent staff unread markers. |
| Existing supply RPC and game/withdrawal/referral ledgers | Extend reservation reconciliation with the community journal once. Retain existing mint and burn definitions. |
| Existing UI classes/theme and Netlify conventions | Reuse cards, responsive grids, yellow buttons, dark/light variables and Diamond Loader. Add one hourly expiry-status job; enforce deadlines independently in every qualification operation. |

The workspace already contained unrelated roadmap changes, including modifications to `App.tsx` and `globals.css`. Those were preserved. Existing `robots.ts`, `middleware.ts`, Supabase CLI metadata and roadmap work were not changed by this task.

## C. Files created and modified

Modified for this implementation:

- `package.json`
- `src/app/api/admin/navigation-notifications/route.ts`
- `src/app/api/social-tasks/route.ts`
- `src/app/globals.css` — campaign styles appended, existing work retained.
- `src/components/App.tsx` — campaign routing and management links, existing work retained.
- `src/components/EarnMorePage.tsx`
- `src/components/SocialTaskPage.tsx`
- `src/components/admin/AdminNavBadge.tsx`
- `src/components/admin/ManagementPage.tsx`
- `src/components/admin/SocialTasksPanel.tsx`
- `src/hooks/useAdminNavigationNotifications.ts`

Created application files:

- `src/app/api/campaigns/route.ts`
- `src/app/api/admin/campaigns/route.ts`
- `src/lib/campaigns/server.ts`
- `src/lib/campaigns/validation.ts`
- `src/components/campaigns/client.ts`
- `src/components/campaigns/useCampaignClock.ts`
- `src/components/campaigns/CampaignCards.tsx`
- `src/components/campaigns/CampaignPage.tsx`
- `src/components/campaigns/CommunityCreate.tsx`
- `src/components/campaigns/CampaignBuilder.tsx`
- `src/components/campaigns/CampaignAdminPanel.tsx`
- `netlify/functions/campaigns-scheduled.mjs`

Created migrations, verification and documentation:

- `supabase/migrations/202611130001_tasks_quests_community.sql`
- `supabase/migrations/202611130002_campaign_supply_reservations.sql`
- `supabase/migrations/202611130003_campaign_notifications.sql`
- `scripts/test-campaigns-db.mjs`
- `tests/sql/campaigns_bootstrap.sql`
- `tests/campaigns.test.mjs`
- `tests/campaigns-api.test.mjs`
- `tests/campaigns.browser.mjs`
- `docs/tasks-quests-implementation-plan.md`
- `docs/tasks-quests-implementation-report.md`
- `docs/campaigns-evidence/README.md`
- Evidence logs: `build.log`, `typecheck.log`, `lint.log`, `focused-tests.log`, `database-tests.log`, `browser-tests.log`, `regressions.log`, `baseline-notifications.log`, `baseline-prediction.log` in `docs/campaigns-evidence/`.
- Screenshots: `create-320-light.png`, `create-320-dark.png`, `create-390-light.png`, `create-390-dark.png`, `create-768-light.png`, `create-768-dark.png`, `create-1280-light.png`, `create-1280-dark.png`, `admin-320-dark.png`, `admin-1280-dark.png` in that directory.

No new runtime packages or lockfile changes were required. Formatting/browser/PostgreSQL test tools were downloaded into `/tmp`, without installing system services or changing application dependencies.

## D. Database changes

`202611130001` adds:

- `earning_campaigns`: kinds, audience, lifecycle, original opening, deadlines, participant/user/budget caps and issued entitlement total.
- `earning_requirements`: typed verification templates, rewards and proof configuration.
- `earning_versions`: immutable configuration snapshots.
- `earning_windows`: original and subsequent accepting periods; reopening never resets historical eligibility.
- `earning_participations`, `earning_progress`: ownership, reservations and verified progress.
- `earning_submissions`, `earning_reviews`: unique participant/requirement submissions, campaign-wide proof uniqueness, original evidence and immutable review snapshots.
- `earning_entitlements`, `earning_claims`: immutable incremental entitlements and one claim per entitlement, with existing adjustment references for official mints.
- `community_pricing`: immutable pricing versions, packages/proof requirements, minimum rewards, review permissions, fee basis points, approved categories, limits, duration choices and platform wallet identity.
- `community_funding`: locked quote/package/pricing snapshot, fee liability, escrow, paid and refunded totals.
- `community_transfers`: immutable operation keys and balanced creator available/reserved/counterparty deltas.
- `community_refund_requests`: creator cancellation/refund workflow.
- `earning_templates`: configurable Quest 001 draft template.
- `earning_investigations`: payment reversal investigation records without automatic wallet debits.

A non-reusing sequence supplies Quest numbers. Foreign keys restrict deletion of dependencies. Constraints enforce whole positive amounts, nonnegative escrow, balanced transfers, funding identities, caps and valid lifecycle values. Unique keys prevent duplicate funding operations, claims, proof reuse and repeated participant submissions.

Indexes cover public discovery, creator history/rate limits, participant ownership, requirement/user entitlements, review queues, accepting windows, community reservation reconciliation, approved purchase lookup and eligible chat lookup.

All new tables enable RLS and revoke browser privileges. The service role has read access; mutations are available only through explicitly granted service-only RPCs. Private helpers live in a schema with no browser/service schema access. The authenticated server binds the actor from the verified session.

Public server-only RPCs: `earning_command`, `earning_snapshot`, `earning_seed_quest`, `earning_legacy_lifecycle`, `earning_expire`. Internal helpers enforce roles, eligibility, campaign windows, caps, qualification, balanced transfers and audits.

Legacy `social_tasks` receives hidden/archive/deletion metadata and an opening guard. Existing submissions and rewards are not migrated or re-awarded.

`202611130002` updates `get_public_roadmap_supply()` to include `community_transfers.reserved_delta` in its reservation reconciliation. It does **not** add escrow again to locked supply: wallet reservations already contain it. This migration depends on the existing roadmap supply predecessor in the workspace and the existing game accounting functions.

`202611130003` extends existing admin unread categories with `communityTasks`, adds source triggers and Quest-opening/closure notifications, and installs the bounded expiry-status RPC. Existing read markers remain intact.

All migrations are additive and transactional. Forward repair: disable new community funding, close/hide affected listings, retain reviews and claims, reconcile journals and apply a reviewed repair migration. Never down-migrate or delete financial history.

## E. Earn More UI

The final order is:

1. **Games** — existing Predict Number and Diamond Flip cards and behavior.
2. **AI EARN Tasks & Quests** — existing X task plus official task/numbered Quest cards in the same grid.
3. **Community Tasks** — requested description, yellow Create Task button, campaign cards and links to My Created Tasks, My Participations and My Claims.

Dedicated `/earn-more/campaigns/create`, `/earn-more/campaigns/history` and `/earn-more/campaigns/:id` views keep administration forms out of the landing page. Cards include rewards, audience/status, verification, creator and funded slot/completion information where applicable. Local countdown updates perform no network polling and pause while the document is hidden.

## F. Official task builder

The reused Tasks admin panel includes separate task/Quest forms, draft editing, category, description/instructions, destination, audience, proof requirements, rewards, participant/issuance limits, visibility and optional local date/time selection. Admins preview and save drafts, then open them explicitly.

External actions always require manual review. Supported automatic templates read authoritative internal events, never click/checkbox state. New claims create one adjustment through `admin_adjust_diamonds` using the entitlement UUID as its idempotency key. Rejection does not mint.

Published financial configurations are frozen. Hide/unhide, close, archive/restore and Delete are visible. Delete is deliberately soft because every saved campaign has required version/audit history. Confirmation explains that submissions, financial history and completed rewards remain available. The original X task retains its established immediate reward-on-approval behavior; it is not converted into a second claim flow.

## G. Quest builder

Quests use unique sequence numbers and multiple typed requirements with independent progress, proof and rewards. Supported templates are subscription purchase, verified referral milestone, social submission, custom manual and eligible internal chat completion. There is no administrator-supplied JavaScript or SQL evaluation.

Audience enforcement is server-side, including historical paid eligibility for automatic events. Current subscription expiration does not revoke an already-earned entitlement. Opening timestamps and accepting windows persist across close/reopen. Expired campaigns cannot silently start a new period.

Qualification is evaluated on join, explicit verified-progress refresh and relevant submission requests. A refresh after closure can recognize authoritative work completed inside an earlier accepting period. Claims do not require a campaign to remain open, visible or unarchived. Timely manual proof can be reviewed after expiration.

## H. Quest 001

The migration creates a draft using the existing primary admin when available. If none exists at migration time, the admin panel can load the same template after bootstrap, before Quest numbering begins.

Default requirements:

| Requirement | Reward rule |
| --- | --- |
| Subscription | Starter 20, Basic 30, Pro 40, Business 45, Elite 50. Maximum 50 total; only the increase over previously created entitlements becomes a new entitlement. |
| Referrals | Exactly 20 at five qualifying referrals. No reward at one through four; no per-referral or additional milestone bonus. |
| X post | 10 after manual approval of original public evidence tagging `@AiearnChat`, with appropriate disclosure. |
| Maximum | **80 diamonds per participant**, enforced by transactional requirement/user caps. |

Purchases must be approved and verified from payment records, with purchase and approval/review timestamps inside accepting windows after the first opening. Rejected/unverified/pre-launch purchases do not qualify. The existing three-active-paid-plan and same-plan restrictions are unchanged. Incremental entitlement sums include both claimed and outstanding rewards.

Referrals require new accounts after original opening, active direct attribution, verified email, an eligible rewarded successful conversation, deadline/window compliance and existing abuse/restriction checks. Referred users do not need subscriptions. Accounts are counted once. Existing referral commissions remain independent.

A previously approved payment changing status creates investigation records against potentially affected subscription entitlements; it never silently removes wallet diamonds.

## I. Community pricing

Initial configuration: 30% fee, Basic 5 diamonds and Extended 10 diamonds per successful participant. Administrators can version pricing, packages, package evidence fields, minimum rewards, review permissions, participant/funding limits, allowed categories and durations.

Database calculation uses integer basis points:

`budget = quantity × reward`

`total = ceil(budget × 10000 / (10000 - fee_bps))`

`fee = total - budget`

Verified examples: 10 × 5 → pool 50 / payment 72 / fee 22; 10 × 10 → 100 / 143 / 43; 20 × 10 → 200 / 286 / 86. Participant quantity is never rounded up. The UI explains whole-diamond payment rounding and its effect on the effective fee.

The server creates a stored quote with a 15-minute lifetime. Funding requires explicit confirmation. Changed pricing requires a new quote. Funded snapshots are immutable through the application. Default compensated follow/like/repost/comment/quote categories are disabled; enabling them requires an audited admin policy authorization reference.

## J. Community financial accounting

Funding locks the campaign and authoritative wallet and moves the exact creator payment from available to reserved diamonds. It creates one immutable operation, then enters Pending Review. Insufficient funds roll back the entire operation.

Approval recognizes the fee by transferring it into the configured platform wallet. Reward diamonds remain in the creator’s reserved balance, backed by campaign escrow. Duration starts at activation. Rejection before activation transfers the entire payment, including the fee, back to the creator.

Claims authenticate the owner, serialize on the campaign, check escrow, transfer reserved creator diamonds into participant available diamonds, write the immutable journal and record the claim in the same transaction. They never mint or burn.

Slots are reserved for 30 minutes, capped transactionally and retained for pending/approved/paid obligations after proof submission. Expired abandoned reservations may be reused. A creator cannot participate in their own campaign or approve their own participants.

After closure, refunds exclude all unclaimed approved rewards. Pending, disputed, unverifiable or clarification submissions and live unsubmitted reservations block unused-budget release. Exceptional fee refunds debit available treasury funds only, require admin authorization/reason/stable operation ID and cannot exceed the earned fee. Conflicting operation replay is rejected.

Appeals cannot reclaim a slot that has been filled or create an entitlement after its escrow has been refunded. Approval independently verifies remaining escrow backing. Pause/resume retains the original deadline, charges no second fee and is blocked after reward funds have been refunded.

Admin analytics expose transfer records, escrow and conservation checks. Supply tests verify `minted - burned = available + locked`, with community reservations counted once.

## K. Manual review

Proof is limited to public HTTPS URLs, canonical X post links, X usernames, short text and configured confirmations. No upload endpoint, screenshot component, storage bucket or X API dependency was added. A visit or confirmation is not automatic proof.

Review supports approval, rejection with reason, clarification and unverifiable evidence. Original evidence and review snapshots persist. One controlled clarification attempt and an appeal workflow preserve decisions without permitting repeated claims. Reviewers must independently inspect external content; the application cannot establish X follower counts or external engagement from a button click.

## L. RBAC and security

- Users can act only as their verified session identity and claim only their own entitlements.
- Creators see their campaigns/funding and aggregates; they receive no participant wallet balances, emails or private staff/financial records.
- Admins configure official rewards, pricing, opening, deletion and refunds, subject to existing primary-admin identity and MFA checks.
- Authorized moderators can review evidence and pause campaigns; they cannot change prices, mint discretionary rewards, refund fees, alter escrow directly or delete financial records. Admin configuration can disable moderator campaign reviews.
- Service-only RPC grants, RLS/table privilege revocation and database role checks protect direct access. The browser receives no privileged key.
- Every mutable financial action has transaction boundaries, stable identifiers and database-backed ownership/cap/idempotency checks.
- Campaign creation has a per-creator database quote limit. Lists, review queues and detailed records are paginated. Existing 30/60-second visibility-aware notification refreshes are reused; no new API polling loop was added.

## M. Actual test results

Evidence logs and screenshots are in `docs/campaigns-evidence/`.

| Command / verification | Result |
| --- | --- |
| `npm run build` | PASS, optimized Next.js production build. |
| `npm run typecheck` | PASS. |
| `npm run lint` | PASS with the existing `ManagementPage.tsx` Next Image warning. |
| `npm run test:campaigns` | PASS, pricing/input and actual route authorization/MFA/ownership validation suites. |
| `CAMPAIGNS_TEST_TARGET=disposable-local-postgres node scripts/test-campaigns-db.mjs` | PASS, 17 transactional scenario groups, including independent concurrent PostgreSQL connections. |
| `node --experimental-strip-types --test tests/*.test.mjs` | 327 tests: 325 passed, 2 failed; both failures reproduced against original code, below. |
| `tests/campaigns.browser.mjs` with local Playwright fixtures | Light/dark at 320, 390, 768 and 1280px; section order, existing games, guided creation, exact quote, disabled unconfirmed funding, evidence, earned claim after expiry and admin builder; no horizontal overflow. Legacy lifecycle MFA prompt also covered. |
| `git diff --check` | PASS. |

Database scenarios cover all five purchase tiers, pre-launch/unverified exclusions, concurrent upgrade differences, 50/80 caps, referral email/chat/abuse/cutoff rules, five-referral-only rewards, conflicting reviews, ownership, duplicate claims/funding, cross-campaign overspending, closing/deletion, subscription expiration, campaign expiry, rejected-campaign full refund, fees, liability-preserving unused refunds, discretionary refund replay, slot expiration/overbooking, appeals, pricing snapshots/configuration, moderator restrictions, RLS/RPC denial, creator privacy, notifications, reversals, pause/resume and the actual supply RPC.

The disposable cluster listens only on a `/tmp` Unix socket. The test runner rejects arbitrary database targets, verifies cluster location/no network listener, creates a unique test database and drops it in `finally`. Fixtures supply existing dependencies; the existing official mint function and the new SQL migrations are executed, not mocked. Browser/API tests use synthetic accounts and intercept external/financial requests.

Baseline failures retained for separate remediation:

1. `tests/earn-more-notifications.test.mjs`: source-pattern assertion slices from an early landing-effect occurrence and includes a later game-only PATCH. The same failure was reproduced using the original `EarnMorePage.tsx` from HEAD.
2. `tests/prediction-remediation.test.mjs`: existing scheduler sends `{}` where the test expects `{ p_allow_new_participation: false }`. That scheduler was not changed, per the requirement to preserve game behavior.

The initial sandboxed all-test run also could not reach the loopback HTTP fixture. The final run used the local server and permitted loopback access; that HTTP test then passed.

## N. Outstanding issues and verification limits

- No staging or production database migration has been applied. The complete real migration chain and deployed Supabase role grants must be verified in staging; disposable fixtures are not a substitute for that environment.
- Live Supabase MFA/session flows, actual Solana payment verification/webhooks, existing subscription stacking against real records, withdrawals, referral settlement and real X review were not exercised against live services. Relevant repository regressions and local financial scenarios ran.
- The two original regression failures above remain. No unrelated game changes were made to make them pass.
- Existing `admin_adjust_diamonds` refuses staff-wallet adjustments. That existing restriction is preserved; official reward participation by staff requires an explicit product/security decision before launch. Ordinary user claims are covered by the tests.
- Advance expiry reminders are not wired. Countdown, Quest-opening, review/claimable, campaign decision and closure notices are implemented; status closure is hourly and bounded to 100 campaigns per invocation. Deadline rejection is immediate regardless of that job.
- Other future internal event types need a reviewed authoritative adapter. Current automatic templates support approved subscription purchases, verified referrals and eligible internal chat events; arbitrary code/config execution is not supported.
- Package editing uses structured JSON in the admin configuration area. Creator forms remain guided and do not expose this implementation detail.
- Public lists use bounded offset pagination. Production-scale query/load and Netlify cost profiling remain staging work; financial ledgers are not scanned for each public campaign card.
- External evidence remains human verified. Paid engagement categories require real policy authorization before enablement; storing a reference is an audit mechanism, not an independent policy/legal determination.

## O. Staging deployment readiness

Before any staging deployment, review the full diff with the preserved roadmap work and confirm the existing migration inventory. Then, under separate authorization:

1. Back up staging and apply the three new migrations in order. Confirm the roadmap supply predecessor and existing game/accounting dependencies. Do not apply these automatically to production.
2. Confirm legacy X row/submission/reward counts and representative wallet balances are unchanged. Confirm Quest 001 exists once as a draft with the exact 50/20/10 maxima.
3. Validate actual RLS, service-only RPC grants, primary-admin identity, authenticator challenge, moderator configuration and owner-scoped history using real staging roles.
4. Configure an appropriate platform account UUID and treasury controls. Keep community funding disabled until staging transaction/reconciliation checks pass. Review package evidence and refund terms.
5. Exercise approved purchases/referrals, timely post-expiry review, claims, concurrent funding/claim attempts, fee recognition, cancellation/refunds, appeals and supply reconciliation in staging. Do not use production user balances as fixtures.
6. Validate the hourly Netlify function's existing Supabase URL/service-role environment and request timeout. No extra X API or upload credentials are required.
7. Resolve or explicitly accept the two baseline regression failures and the staff-participation restriction; finish production-scale and live integration verification.
8. Only then consider enabling community funding and manually opening Quest 001. Production migration, push, merge and deployment each still require explicit authorization.
