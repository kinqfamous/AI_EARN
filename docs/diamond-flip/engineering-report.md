# Diamond Flip engineering report — 10 November 2026

**Current local status: Diamond Flip UI/UX update implemented locally; staging and browser validation remain pending. No remote change made.**

The latest verification report is the “Default auto-reinvestment verification”
section at the end of this document. Earlier deployment proposals
below are historical; the shared three-state launch correction supersedes them.

The approved architecture now uses one Supabase project and one financial ledger.
The `testing` branch is identified from trusted Netlify site/context/branch metadata;
production stays Coming Soon until its armed, approved UTC launch time. See
[staging.md](staging.md) for the active workflow and the section “Shared database
deployment correction” below for this turn's changes and verification. The prior
[staging-availability-report.md](staging-availability-report.md) records the
superseded isolated-staging proposal and is retained as historical evidence.

Updated for configurable trader and profit-claim fees. Both default to 10%.
See [fee-management-update.md](fee-management-update.md) for the fee-specific change report.
Only local files and disposable test databases were changed; no Supabase migrations were applied.

Implemented locally on `codex/diamond-flip`. All existing uncommitted work was
preserved. Nothing was committed, pushed, merged, deployed, or applied to a real
Supabase project. `.env.example` keeps the server participation switch disabled.

## 1. Completed functionality

- Heads/Tails game with a shared code-based gold coin, confirmation, exact fee and
  payout previews, server results, result history, and independent fairness verification.
- Community liquidity shares, deposits, proportional gains/losses, prospective
  reinvestment mode changes, segregated profits, and atomic claims with a disclosed, configurable burned fee.
- Free liquidity withdrawals with persistent server-calculated 24-hour eligibility,
  immediate safe reservation, countdowns, automatic release, history, retry diagnostics
  and notifications. Accepted but unresolved flips block ownership/mode changes.
- Everyone/subscriber audience checks, current versioned terms acceptance, expired
  subscriber access to existing funds, emergency pause and recovery.
- Hidden/testing/Coming Soon/live/paused modes, UTC launch date, arming and readiness
  controls, automatic server-timed activation, and a Coming Soon Games card.
- Activity notifications use one unread availability event, cleared only when that
  Diamond Flip version is opened. Dashboard dot and other activities retain their rules.
- Admin monitoring, audit records, super-admin-only settings with MFA, pool and
  withdrawal diagnostics, and independent scheduled financial recovery.

## 2. Exact file manifest

New files (including foundations created before the pause):

```text
src/app/api/diamond-flip/route.ts
src/app/api/admin/diamond-flip/route.ts
src/components/diamond-flip/GoldCoin.tsx
src/components/diamond-flip/GoldCoin.module.css
src/components/diamond-flip/DiamondFlipPage.tsx
src/components/diamond-flip/DiamondFlip.module.css
src/components/diamond-flip/client.ts
src/components/admin/DiamondFlipManagementPanel.tsx
src/lib/diamond-flip/rules.ts
src/lib/diamond-flip/verify.ts
src/lib/diamond-flip/server.ts
src/lib/diamond-flip/types.ts
supabase/migrations/202611100001_diamond_flip.sql
supabase/migrations/202611100002_diamond_flip_configurable_fees.sql
netlify/functions/diamond-flip-scheduled.mjs
scripts/test-diamond-flip-db.mjs
tests/diamond-flip-foundations.test.mjs
tests/diamond-flip-api.test.mjs
tests/sql/diamond_flip_bootstrap.sql
tests/sql/diamond_flip.sql
tests/sql/diamond_flip_fees.sql
docs/diamond-flip/engineering-report.md
docs/diamond-flip/staging.md
docs/diamond-flip/fee-management-update.md
```

Modified existing files:

```text
.env.example
package.json
src/components/App.tsx
src/components/EarnMorePage.tsx
src/components/admin/ManagementPage.tsx
src/app/api/earn-more/route.ts
src/app/api/earn-more/notifications/route.ts
src/lib/earn-more/notifications.ts
```

Existing edits to those shared files were preserved. Pre-existing admin navigation
notification files and edits to `globals.css` and `AdminNotificationPanel.tsx` are
not Diamond Flip changes. No subscription reward-allocation logic was modified.

## 3. Database changes

`202611100001_diamond_flip.sql` establishes the base system. The additive
`202611100002_diamond_flip_configurable_fees.sql` adds fee ranges, immutable trader
fee snapshots, claim quotes/records, net-claim totals, updated RPCs and terms, and
separate burn-source statistics. The original migrations were not rewritten. The local availability repair is
`202611100003_diamond_flip_staging_availability.sql`; it corrects the canonical
audit column, testing gating, registry access and diagnostics without changing
fee, wallet, share or withdrawal arithmetic.

The final schema includes:

| Object | Purpose |
| --- | --- |
| `diamond_flip_config` | Hidden-by-default launch, audience, terms and risk settings |
| `diamond_flip_pool` | Active equity, total shares, outstanding exposure, claims and withdrawal liabilities |
| `diamond_flip_positions` | User shares, reinvest mode and cumulative deposit/claim/withdrawal accounting |
| `diamond_flip_terms`, `diamond_flip_terms_acceptances` | Immutable versioned terms and authenticated acceptance |
| `diamond_flip_testers` | Explicit staging tester enrollment |
| `diamond_flip_flips` | Single-use commitment, immutable request parameters through RPCs, settlement and recovery metadata |
| `game_private.diamond_flip_seeds` | Unrevealed cryptographic secrets; no application-role read access |
| `diamond_flip_claims` | Server-authoritative gross/rate/burn/net quote and immutable completed claim |
| `diamond_flip_withdrawals` | Reserved amount/shares, exact 24-hour timestamps, completion and retry metadata |
| `diamond_flip_ledger` | Immutable, conserving journal of existing-wallet and pool movements |

It registers the disabled `diamond_flip` Games activity and extends
`get_public_diamond_totals()` with exactly-once Diamond Flip burns while preserving
its prior minted definition. No game transfer enters referral or leaderboard earning ledgers.

Public service-only RPCs: `diamond_flip_accept_terms`, `diamond_flip_prepare`,
`diamond_flip_accept`, `diamond_flip_abandon`, `diamond_flip_finalize`,
`diamond_flip_liquidity`, `diamond_flip_tick`, `diamond_flip_snapshot`,
`diamond_flip_admin`, `diamond_flip_availability`, `diamond_flip_claim_preview`,
and `diamond_flip_claim`. The legacy liquidity action cannot create new fee-free claims.

Private helpers implement launch gating, participation validation, maximum wagers,
reconciliation and withdrawal release. Every new function has explicit EXECUTE
revocation. Application financial RPCs are service-role-only. New public tables
have RLS with no anonymous/authenticated table access; service role has SELECT
but no direct DML. Secrets have no service-role table access. Immutable triggers
protect journal, terms and acceptances. Unique indexes prevent duplicate request
keys, duplicate journal operations and multiple unused commitments per user.
Indexes support bounded user histories and pending processor queues.

## 4–5. Corrected economics and verified conservation

The user subsequently confirmed keeping wagers divisible by 10. Configurable
increments must therefore be multiples of 10. Minimum defaults to 10; this does
not restrict wagers to the single value 10. Deposits can be any positive whole
amount above the configured minimum, initially 1.

Rates use integer basis points (0.01% steps). Trader rates permit 0–99%; profit
claim rates permit 0–100%. Actual fees round down per transaction:
`F = floor(W × trader_fee_bps / 10000)`, `N = W − F`. The fee is snapshotted
at acceptance and burned **once at settlement**. At default 10%, `F = W / 10`
is exact for wagers divisible by 10; the table below describes those defaults.
A win pays `2N` and reduces pool equity by `N`. A loss pays zero and adds `N` to equity.

| Wager | Burn, either result | Winning payout | Pool gain/loss magnitude |
| --- | --- | --- | --- |
| 10 | 1 | 18 | 9 |
| 20 | 2 | 36 | 18 |
| 50 | 5 | 90 | 45 |
| 100 | 10 | 180 | 90 |

All examples were executed against PostgreSQL with synthetic balances. A win on 10
reconciles `10 + 9 = 18 + 1`; a loss reconciles `10 = 9 + 1`.

Acceptance moves W from available to reserved wallet balance and reserves N of
pool exposure. Settlement consumes the wallet reservation, credits the payout,
updates equity and records the burn atomically. Journal rows enforce
`available + reserved + equity + claimable + withdrawal + burned deltas = 0`.
Exposure is a commitment against equity, not an additional asset to double-count.
Wallet `burned_diamonds` tracks the trader's fee; the immutable journal supplies
the global game burn source. No redeemable diamonds are minted.

## 6–7. Ownership, reinvestment and claims

Deposits issue numeric accounting shares at current NAV; initial shares equal the
deposit. Shares are not spendable diamonds. Issuance truncates to 30 decimal places;
redemption rounds required shares upward at that precision. Whole-diamond exits
use deterministic floor valuation; fractional remainders remain in equity and
benefit remaining owners. The last provider redeems the complete integer pool
balance. Fractional unrealized values cannot be spent as whole diamonds.

A 10/5 provider split was verified to become 16/8 after a losing 10 wager, and 4/2
after a winning 10 wager, with no provider wallet credit until an authorized exit.
Those illustrative 15-pool/9-risk scenarios use explicitly configured 100% test
risk; they exceed the default 50% limit. Default-limit tests use sufficient equity.

Auto-reinvest keeps gains in share NAV. Manual mode segregates each provider's
whole-diamond proportional realized gain only after a completed losing-trader
settlement. It redeems the corresponding shares at a common post-profit NAV,
reduces active equity, and increases a separate claimable liability. Fractional
profit attribution stays invested; it is never promised as whole-diamond claimable
income. Later losses cannot consume segregated claims. Mode changes affect only
future settlements and never reinvest old claimables. Claims transfer the actual
gross liability into net wallet credit plus the currently confirmed profit-claim
fee, once. Claim All is retained. The default fee is 10%; the backend quote
shows gross, exact whole-diamond burn and net credit before explicit confirmation.
A changed claim-fee version, balance or expired quote requires a refreshed
confirmation. Old completed retries return their stored result. Profit segregation,
compounding and mode changes do not charge claim fees.

Complete depletion is safe even if an admin explicitly configures 100% risk:
worthless invested shares are reset at settlement, leaving separate claims intact.
Subsequent deposits belong to the new investors, not holders of depleted positions.
There is no guaranteed principal, profit or APY. The fair pool's theoretical game
expectation is zero before other costs under the approved symmetric economics.

## 8. Withdrawals

Requests that cannot be safely reserved are rejected with an explanation and
retry guidance; no unsecured fixed amount or accepted countdown is promised.
When accepted, the operation redeems shares, reduces active equity and adds an
exact matching withdrawal liability. The wallet does not increase at this stage.

Stored lifecycle: `cooldown → completed`. `ready` derives from server time and
`recoverable` from retry metadata; neither claims a completed wallet credit.
`requested_at` uses PostgreSQL's clock. A constraint enforces
`eligible_at = requested_at + interval '24 hours'`, and completion cannot precede
eligibility. Browser countdowns are presentation only and do not authorize release.

A one-minute Netlify processor settles accepted flips and releases eligible
withdrawals in batches of at most 100 each. Failed operations roll back inside
subtransactions, retain their backing, record sanitized retry diagnostics, and
retry later. Initial cooldown, completion and first processing-failure notifications
are recorded transactionally; repeats cannot duplicate notifications or credits.
The completion notification also confirms cooldown eligibility. If the scheduler
is delayed, the UI shows Processing rather than false completion.

Pause, hidden mode, subscription expiry and a disabled new-participation flag do
not stop exits, legitimate claims or accepted settlement. Mode changes remain
available outside participation restrictions once unresolved exposure is cleared.

## 9. Risk and transaction ordering

Potential pool loss is N. Single and combined limits default to 50%. Maximum wager
uses active equity, current outstanding exposure, both risk settings, configured
bounds/increment, wallet balance, and bigint overflow headroom. Reserved claims
and withdrawals are already excluded from equity. The frontend displays the
server's limit; the database authoritatively rejects stale or oversized requests.

Every pool mutation takes the pool row first, then operation/position and wallet
records. Deposits, withdrawals and mode changes are blocked while **any** accepted
flip remains unresolved. Claims do not change active ownership and remain usable.
This deliberately conservative ordering avoids stale-NAV deposits, withdrawal
before loss attribution and mode toggling against accepted outcomes.

## 10. Security and fairness

- User identity comes from verified authentication, never request-body IDs.
- Server controls amounts, outcomes, fees, participation and current terms.
- New participation checks account restrictions, maintenance and current subscriptions.
- Browser mutation origin checks, bounded inputs/history, per-user wager pacing,
  RLS, narrow RPC grants, unique keys and nonnegative balance constraints apply.
- Both fee controls and other admin settings require super-admin RBAC, MFA and audit reason. Moderators cannot
  change launch or risk policy; no application admin outcome or redirection tool exists.
- Readiness checks include terms and pool reconciliation. Launch fails closed.
- Staging override requires captured non-production build identity, an allowlisted
  site/branch, matching isolated Supabase URLs distinct from production, and an
  enrolled tester. It requires accounting/terms health, not public readiness approval.
- A fresh 32-byte database secret is committed before the browser generates its
  client seed. HMAC-SHA256 binds the single-use flip UUID and client seed; one bit
  maps evenly to Heads/Tails. Secret reveal occurs only in completed records.
- Accepted requests cannot be selectively cancelled; only unused commitments may
  be atomically abandoned. Retry keys persist in browser storage per authenticated
  user; accepted history and recovery persist in PostgreSQL across devices.

A database owner can alter database contents; application RBAC is not protection
against a malicious database operator. Protect and back up the private seed table.
A compromised service-role credential remains a platform-wide threat. This work
is not an independent security audit.

## 11. Actual tests and results

| Command / scope | Actual result |
| --- | --- |
| `npm run typecheck` | Passed |
| `npm run test:diamond-flip` | Passed, three test files |
| Direct foundation test execution | Passed, 6 named tests |
| Direct API/scheduler test execution | Passed, 6 named tests |
| `node --experimental-strip-types --test tests/*.test.mjs` | Passed, all 52 test files, no failures/skips |
| `DIAMOND_FLIP_TEST_TARGET=disposable-local-postgres node scripts/test-diamond-flip-db.mjs` | Passed, 12 real PostgreSQL scenario groups |
| `npm run build` with database credentials overridden to empty and new participation disabled | Passed; existing unrelated `<img>` performance warning in ManagementPage |
| `git diff --check` | Passed |
| Full Supabase migration chain, PostgreSQL 17 staging, real Supabase Auth/PostgREST/RLS integration | Not executed |
| Mobile admin component layout/save/error feedback at six viewport widths | Passed with synthetic API responses; authenticated browser journeys still unverified |
| Netlify deployment/scheduled invocation and real 24-hour elapsed wall-clock journey | Not executed |
| Production/real-balance tests | Not executed |

PostgreSQL tests ran on an isolated PostgreSQL 18.6 cluster extracted under `/tmp`,
with a Unix socket and **no network listener**. They use a minimal fixture for
existing application dependencies, then execute the actual base and fee-update migrations. Each
runner invocation creates and removes its own test database. No application
`.env.local` credentials are used. The test-cluster directory is verified before
any schema operation. Synthetic clock advancement exists only in test fixtures.

Database coverage includes all corrected wager examples, exact wallet/pool/burn
conservation, 10/5 ownership, claims after loss/pause/expiry, exactly 24-hour timing,
no early credit, duplicate requests, full/partial/last withdrawals, failed-credit
rollback and recovery, depletion/recapitalization, prospective modes, old-profit
isolation, notification acknowledgement and SQL permission checks.

Real independent-connection tests cover simultaneous wagers (exactly five of six
9-risk requests fit a 50 budget), blocked ownership mutation during accepted
exposure, duplicate settlement, identical and competing withdrawals, withdrawal
against loss settlement/mode/new wagering, concurrent schedulers and an unrelated
wallet credit. PostgreSQL proofs were cross-checked with Node cryptography.
Additional fee tests cover stale fee/balance rejection, 0/100% claim fees, invalid
rates, fee snapshots, variable-rate max wagers, claim-credit failure rollback,
six concurrent claims, and an admin fee change racing with claim acceptance.
The existing withdrawal and Prediction burn components and minted statistics
were verified separately.

A 40-provider mixed-mode run executed 1,000 flips, checking reconciliation after
each settlement and global diamond conservation at the end.

## 12–14. Staging, remaining limits and readiness

See [staging.md](staging.md) for setup, review gates, synthetic enrollment, scheduled
processor checks, and future Coming Soon rollout instructions. Nothing is enabled
by merely applying the migration or deploying code.

At the time of this earlier report, the branch was described as ready for
**isolated staging tests**. That status and the isolated-project assumption are
historical; the shared-state correction below supersedes them. The current shared
database readiness has not been certified for financial participation.
The full existing migration chain, real Supabase authorization integration,
Netlify scheduled execution, browser journeys and operational load at intended
provider counts remain unverified. Per-settlement manual-profit allocation scans
manual-mode positions; the single pool lock intentionally favors correctness
and needs throughput testing before broad launch. The latest 100 withdrawals
are shown in admin monitoring, with lifetime aggregate counts; user histories
are paginated in groups of 50.

## Shared database deployment correction — 10 November 2026

This section supersedes the earlier isolated-staging and tester-enrollment
recommendations in this historical report. The approved workflow deliberately uses
the existing shared Supabase project, wallet balances, one Diamond Flip pool, and one
ledger for the `testing` branch and production. Testing-link wagers, deposits, burns,
claims, shares and withdrawal cooldowns are real records and remain in place at
launch. This implementation performs no data copy or financial reset.

### Files changed for this correction

- `src/lib/diamond-flip/deployment.ts` and `src/lib/diamond-flip/server.ts`:
  replace project-difference/staging-marker/tester allowlists with the fixed Netlify
  site ID, build-captured `branch-deploy` context and exact `testing` branch; unknown
  contexts do not get early access.
- `next.config.mjs`: captures only nonsecret Netlify `CONTEXT` and `BRANCH` metadata.
- `supabase/migrations/202611100004_diamond_flip_shared_database_access.sql`:
  branch-aware game state, no tester enrollment gate, shared public Coming Soon and
  timed launch state, simplified readiness diagnostics. It makes no financial row
  updates.
- Diamond Flip / Earn More APIs and UI: pass the server-derived context, explain
  unknown deployments, show an early-testing real-funds notice, and distinguish
  deployment access from public launch settings.
- `.env.example`, deployment and API tests, the guarded SQL test runner and its
  shared-database fixtures, and `docs/diamond-flip/staging.md` document the reduced
  configuration and test process.

### Security and behavior

Only the trusted Next server derives the `p_testing` database argument. Browser input,
URL, host header, query parameter and client state are ignored. Financial RPCs remain
granted only to `service_role`; authenticated/anonymous PostgREST cannot directly
invoke the wager, deposit, settlement or claim RPCs. RLS and the existing atomic
wallet, pool, risk, idempotency, fairness, fee-burning, terms, subscription,
withdrawal-cooldown and recovery checks remain in force. Public state is computed in
the database using UTC server time, not the countdown: production remains Coming
Soon until armed, readiness-approved, scheduled and prerequisites are healthy.
Accepted settlement, claims and reserved withdrawals do not use that new-entry gate.

### This turn's verification and blockers

- `npm run typecheck`: passed.
- `npm run test:diamond-flip`: 3 test files passed.
- `node --experimental-strip-types --test tests/*.test.mjs`: 52 test files passed.
- A production-mode Next.js build with the testing branch context and all Supabase
  credentials empty: passed. It reported only the existing `<img>` optimization
  warning in `ManagementPage.tsx`.
- The guarded disposable PostgreSQL suite was attempted. It could not run because
  the PostgreSQL server binary/cluster is not available in this environment; the
  test socket `/tmp/diamond-flip-pg/.s.PGSQL.55478` had no running server. No remote
  database was contacted.
- No Netlify settings, Supabase migrations, balances or records were changed. A
  read-only recheck of Netlify scopes was unavailable because network DNS access was
  blocked. Earlier metadata inspection found both deployments use the same Supabase
  URL and key; confirm `DIAMOND_FLIP_ENABLED=true` in Functions scope and the
  existing server/public Supabase scopes before a new deploy.
- Migration `202611100004` and the full reviewed chain must still be applied to the
  shared project before deploying this code. The shared live pool/schema readiness
  has not been queried or certified. Do not allow real participation until that
  review is complete.

## Shared three-state launch correction — 10 November 2026

This section supersedes the branch-aware workflow described immediately above.
Diamond Flip now has one shared Active / Coming Soon / Paused state for the Netlify
testing alias, branch deployments and production. Deployment metadata no longer
grants or denies financial participation. The `DIAMOND_FLIP_ENABLED` Functions
variable remains a server master switch for new wagers and liquidity deposits;
database state and backend safety checks remain authoritative as well.

Migration `202611100005_diamond_flip_three_state_launch.sql` is additive. It maps
legacy `testing` and `live` configuration to `active`, legacy `hidden` to `paused`,
removes duplicate visibility/arming/readiness requirements, and replaces state,
entry guard, activity availability and admin configuration/diagnostics functions.
It does not update wallet, pool, position, flip, claim, withdrawal or ledger records.
Admin changes use the existing pool lock, so new-entry validation is serialized
against state changes. Coming Soon checks the database UTC timestamp on each state
request; no scheduled function is required for the automatic transition. Paused
clears the schedule and continues to block new entries. Accepted settlements,
claims, position controls and withdrawal processing remain available.

The admin panel now exposes three states and a future local date/time input saved in
UTC, warns that Active applies to production, surfaces the participation flag and
database readiness, and stacks form controls on narrow screens. Staging docs now
describe the shared state and `--alias=testing` behavior; old isolated staging
recommendations remain explicitly historical.

### Verification for the shared-state correction

- `npm run typecheck`: passed.
- `npm run test:diamond-flip`: passed (3 test files).
- `node --experimental-strip-types --test tests/*.test.mjs`: passed (52 test files).
- `npm run build`: passed. It reported the existing `<img>` optimization warning in
  `ManagementPage.tsx`.
- `git diff --check`: passed.
- `DIAMOND_FLIP_TEST_TARGET=disposable-local-postgres npm run test:diamond-flip-db`
  was attempted but could not connect to the dedicated local socket; direct `psql`
  returned `Operation not permitted` for `/tmp/diamond-flip-pg/.s.PGSQL.55478`.
  Thus the SQL migration and transactional fixture have not been executed here.
- Admin save API authorization/MFA behavior was tested with the route's mocked RPC.
  No connected Supabase admin save was attempted, so live database save success is
  unverified until migration `202611100005` is applied and diagnostics are checked.
- No push, merge, deployment, remote migration, or shared financial mutation was
  performed.

## Compact gameplay and dedicated liquidity UI — 10 November 2026

Implemented locally in the existing app. No production setting, remote database,
Netlify deployment, wallet, treasury, pool or transaction record was modified.
Nothing was committed, pushed or merged. Existing workspace edits were preserved.

### UI, routes and coin

The main `/earn-more/diamond-flip` view now contains the heading, My Liquidity
button, exactly three global statistics, coin, side selection, wager and fee/payout
quote, action button and compact result. Full terms, histories and liquidity
controls moved out of this view. Status and recovery messages remain available.

`/earn-more/diamond-flip/liquidity` contains community and personal statistics,
deposits, withdrawal requests, server-based cooldowns, reinvestment preferences,
profit-claim previews, histories and Back to Game. The 24-hour countdown still uses
the server's `eligible_at`; the existing worker and solvency checks control release.
Deposits and withdrawals remain free. Existing share, fee, risk, idempotency,
settlement and withdrawal arithmetic was preserved.

The shared coin retains the original gold Heads artwork, gradients, borders,
proportions, shadow and 2.4-second landing animation. Tails uses matching crown
artwork and readable TAILS text. Side selection uses a 560ms CSS rotation and does
not call the financial API. Both faces use backface hiding and the reverse uses
180-degree Y rotation. The shadow filter moved from the rotating element to its
wrapper so it does not flatten the two faces. Reduced-motion disables movement.
Only a completed server-confirmed result starts the result animation. Uncertain
requests remain recoverable with their original identifier and are not presented
as confirmed wins, losses or accepted wagers.

The Earn More Diamond Flip card uses a centered static 38px Heads coin. Its badge
is positioned independently. Existing grid, other activity content and button
alignment are retained; no animation library or dependency was added.

### Terms, statistics and migration

The additive `202611100006_diamond_flip_ui_terms_and_global_stats.sql` inserts
terms version `2026-11-10-v2` and selects it as current. The approved shortened text
is used, with the 10% example explicitly identified as a default-rate illustration.
Historical acceptance records remain intact. Applying this migration requires
users to accept the new version before subsequent risk-bearing participation.

The unchecked terms modal opens before the first wager, deposit or enabling of
auto-reinvestment. Acceptance uses the authenticated API identity, current version
and existing server timestamp/idempotent storage. Acceptance closes the modal and
preserves the user's inputs; it never automatically submits a financial action.
A voluntary terms link remains available. Existing server guards enforce wager
and deposit acceptance; migration 006 additionally guards enabling reinvestment.
Turning reinvestment off and accessing existing funds remain possible.

The existing snapshot RPC now includes the statistics without a separate request:

| Display | Authoritative source |
| --- | --- |
| Available Liquidity | Pool equity minus accepted flip exposure; reserved withdrawals and separately claimable profits are already excluded from equity. |
| Total Diamonds Wagered | Original wager summed once per flip in accepted/completed status. Status transitions do not add another row. |
| Total Diamonds Burned | Finalized ledger `settlement` burns only; excludes pending fees, unrelated burns and profit-claim fees. |
| Personal game fees burned | The user's finalized settlement burns, separate from their existing claim-fee total. |

Older snapshots without the new statistics display a dash rather than fabricated
zeroes. Migration 006 has not been applied to any remote database.

### Files changed for this UI update

| Files | Purpose |
| --- | --- |
| `src/components/diamond-flip/DiamondFlipPage.tsx` | Separate views, terms modal, authoritative statistics, selection/result flow and recoverable messages. |
| `src/components/diamond-flip/DiamondFlip.module.css` | Fluid widths, compact statistics, stacked mobile actions and scrollable terms. |
| `src/components/diamond-flip/GoldCoin.tsx`, `GoldCoin.module.css` | Two faces, selection transition and shadow placement preserving the gold styling. |
| `src/components/App.tsx` | Liquidity route, title and Earn More route exclusion. |
| `src/components/EarnMorePage.tsx`, `src/app/globals.css` | Small centered decorative Diamond Flip coin and badge alignment. |
| `src/lib/diamond-flip/types.ts` | Snapshot statistics fields. |
| `supabase/migrations/202611100006_diamond_flip_ui_terms_and_global_stats.sql` | Versioned terms, reinvestment acceptance guard and authoritative statistics queries. |
| `tests/diamond-flip-ui.test.mjs`, `tests/diamond-flip-coin.test.mjs`, `tests/diamond-flip-api.test.mjs` | Frontend source contracts, coin transforms and mocked authenticated terms API checks. |
| `scripts/test-diamond-flip-db.mjs`, `tests/sql/diamond_flip_shared_database.sql` | Disposable migration sequence and transactional terms/statistics assertions. |
| `package.json` | Include frontend coin/UI tests in the focused command. |
| `docs/diamond-flip/engineering-report.md` | Implementation evidence and limits. |

### Security, performance and local checks

Snapshot requests are deduplicated while in flight, stale paginated responses do
not overwrite newer requests, hidden tabs pause nonessential refreshes, and the
existing conditional 15-second recovery/schedule polling remains. Acceptance and
financial actions share the existing submission lock. Important values refresh
after actions. Timers, visibility listeners and coin observers are cleaned up.
No service keys or new credentials were added to frontend code.

Executed locally:

- `npm run test:diamond-flip`: passed, 5 test files, including API authentication,
  authenticated identity, safe duplicate terms handling, coin and UI contracts.
- `node --experimental-strip-types --test tests/*.test.mjs`: passed, 54 test files,
  including existing wager math, fees, wallet guards, subscription, prediction,
  notification and admin authorization regression checks. These are local/mocked
  checks; they do not certify live balances or execute database transactions.
- `npm run typecheck`: passed.
- `npm run lint`: passed with the existing `ManagementPage.tsx:260` image warning.
- `npm run build`: passed on the final source, including compilation, type/lint
  checks and generation of all 18 static pages. Only the existing image warning
  was reported.
- `git diff --check`: passed.

The guarded disposable PostgreSQL suite was attempted. Sandbox execution first
returned `EPERM`; an approved retry reached `psql` and confirmed the dedicated
`/tmp/diamond-flip-pg/.s.PGSQL.55478` socket is absent. PostgreSQL server, `initdb`
and `pg_ctl` binaries are not installed at the configured location. Therefore
migration 006 and the SQL accounting/concurrency fixtures were not executed.
No fallback to a remote database was attempted.

### Responsive and staging verification limits

Responsive CSS source checks passed: fluid containers, shrinking grid columns,
wrapping labels/values, 16px inputs, stacked narrow-screen liquidity controls and
no overflow-hiding workaround. No browser runtime is available here, so actual
rendered overflow, zoom, animation and layout at 320px, iPhone 13/14/15, Pro Max,
Android, tablet and desktop sizes remain unverified. Safari and Chrome device
behavior is also unverified; source contracts are not visual device tests.

No staging deployment or authenticated staging financial transaction was performed.
The existing repository architecture uses a shared Supabase database, ledger and
Active/Coming Soon/Paused state. This brief describes separate staging, but isolated
wallet/treasury configuration and a safe staging migration target have not been
verified. Applying the new terms migration to that shared project would affect
production users, contrary to this update's production restriction. Staging needs
a confirmed safe database target, migration-chain validation, a deployed build,
and authenticated browser/device checks before it can be reported as tested.
The existing launch schedule and admin settings were not changed.

## Animated card coin and terms before game navigation — 10 November 2026

This targeted update supersedes the static Earn More coin and post-navigation
first-use flow described above. Implemented locally; no deployment or remote
change was performed.

The Diamond Flip listing now reuses `GoldCoin` at 46px, with an eight-second linear,
continuous Y rotation showing its original diamond Heads and crown Tails faces.
Its existing 42px icon slot stays the same size; absolute centering and a compact
shadow keep the coin inside that space without moving the title, description or
bottom-aligned button. Predict Number and the card/grid dimensions were not
redesigned. Backface hiding includes the Safari prefix. Animation pauses offscreen
or in a hidden tab and stops under reduced-motion preferences. It has no financial
API calls or added animation dependency.

Clicking either game's card button now checks that specific game's current terms
and the authenticated user's acceptance through its existing snapshot API. An
accepted current version navigates immediately. Otherwise a modal shows that
game's own text and version, an initially unchecked consent box, Cancel and a
checkbox-gated I Agree & Continue button. Cancel makes no acceptance request and
keeps the user on Earn More. Agreement saves through the existing authenticated
endpoint, then rechecks the current version before navigation. If the version
changed, the new text needs renewed consent. Errors remain visible and do not
navigate. Request locking prevents duplicate concurrent acceptance submissions;
unmounting prevents a late request from navigating away from another page.
The dialog supports keyboard focus containment, Escape, focus restoration and
scrolling on smaller screens.

Accepting never submits a prediction entry, prepares a flip, places a wager or
deposits liquidity. Direct URLs retain the existing participation guards:
Predict Number shows its terms screen and Diamond Flip offers read-only access
until acceptance before a risk-bearing action. Both direct-page checkboxes reset
when the displayed terms version changes. Backend guards and liquidity acceptance
protections were preserved.

No new API, database table or migration was needed. The game identifier is already
represented by separate `prediction_terms_acceptances` and
`diamond_flip_terms_acceptances` records. Their existing authenticated RPCs store
the version and server-generated timestamp, use idempotent insertion, and retain
historical rows. Prediction participation checks its round's terms version;
Diamond Flip checks its current configured version. Financial accounting,
subscriptions, maintenance, availability and launch settings were not changed.
Prior migration 006's remote application status was not rechecked in this task.

Files changed for this update:

- `src/components/EarnMorePage.tsx`: shared access button on both game cards,
  decorative coin motion/size, and reset direct Prediction consent on version change.
- `src/components/GameAccessButton.tsx` and `GameAccessButton.module.css`: responsive
  terms modal, server checks, acceptance and navigation.
- `src/lib/earn-more/game-terms.ts`: reuse the separate existing game endpoints and
  recheck current acceptance after saving.
- `src/components/diamond-flip/GoldCoin.tsx` and `GoldCoin.module.css`: lightweight
  continuous rotation mode, reduced-motion handling and Safari backface property.
- `src/components/diamond-flip/DiamondFlipPage.tsx`: reset direct consent when terms change.
- `src/app/globals.css`: center the slightly larger coin within its original slot;
  no shared card dimensions or Predict Number styling changed.
- `tests/game-terms-access.test.mjs`, `tests/prediction-terms-api.test.mjs`: game-specific
  endpoint/consent/version checks, failures and mocked Prediction API authorization.
- `tests/diamond-flip-api.test.mjs`: mocked direct participation rejection despite
  forged client acceptance flags.
- `tests/diamond-flip-ui.test.mjs`: update the listing coin expectation to animated.
- `package.json`: include the new checks in the focused command.
- `docs/diamond-flip/engineering-report.md`: implementation and verification report.

Executed checks:

- `npm run test:diamond-flip`: passed, 7 test files. Checks include distinct game
  terms, returning-user status, version publication during acceptance, missing
  terms, failed authentication/save, authenticated API identity, no financial
  consent payload, and propagation of mocked backend participation rejections.
- `node --experimental-strip-types --test tests/*.test.mjs`: passed, all 56 local
  test files, including existing financial math and gameplay regression checks.
- `npm run typecheck`: passed. The subsequent build also checked final source types.
- `npm run build`: passed, including lint and generation of all 18 static pages.
  The existing `ManagementPage.tsx:260` image warning remains.
- `git diff --check`: passed.

No browser runtime/tool is installed here, so actual card dimensions, smoothness,
clipping, keyboard behavior and iPhone Safari/Android Chrome/desktop rendering
remain unverified. Source contract tests do not substitute for visual device
checks. API tests use mocked RPCs; no live acceptance row, wallet or financial
transaction was created, and database integration tests were not rerun for this
frontend-only change. Nothing was pushed, merged, migrated or deployed; production
was not modified.

## Default auto-reinvestment verification — 10 November 2026

The existing application already implements the requested default consistently:

- `202611100001_diamond_flip.sql:25`: `auto_reinvest` is non-null with default true.
- The current liquidity RPC also defaults `p_auto` to true for a defaulted first deposit.
- The snapshot uses `coalesce(q.auto_reinvest,true)`: a missing preference returns
  ON, while a saved false remains false.
- `DiamondFlipPage.tsx` initializes the draft checkbox to true, then loads the exact
  saved boolean from the authenticated backend snapshot. It does not replace false
  with a truthy fallback or store the preference in browser storage.
- Mode saves persist the explicit boolean in `diamond_flip_positions`; initial
  deposits also persist the selected mode. The API derives the authenticated owner.

No application change, new migration, preference reset or existing-provider
backfill was necessary. In particular, existing OFF records were not updated.
The existing settlement implementation compounds ON gains and segregates eligible
realized whole-diamond OFF gains. Mode changes do not transfer past claimable
profits or retrospectively segregate past gains.

Added regression coverage in `tests/sql/diamond_flip_reinvestment.sql` and wired it
into `scripts/test-diamond-flip-db.mjs`. It verifies the column/RPC/snapshot defaults,
explicit OFF, repeated reads, ON/OFF switching, idempotent and stale-save retries,
no financial movement on preference saves, prospective segregation/compounding,
unchanged earlier claimable profits, and per-settlement conservation/reconciliation.
The runner also saves OFF and ON in committed transactions and reads each back
through fresh database connections. `tests/diamond-flip-api.test.mjs` now checks
that both booleans reach the existing RPC for the authenticated owner, and a
missing explicit preference on a mode-save request is rejected.

The first database run exposed an older fixture assertion in
`tests/sql/diamond_flip_shared_database.sql`: its historical acceptance expected
`2026-11-10`, but the preceding fee migration actually seeds
`2026-11-10-fees-v2`. The assertion was corrected to the version seeded by the
runner. No production code or terms record changed to satisfy it.

Unlike earlier attempts documented above, PostgreSQL could be started using its
already extracted binaries and shared libraries under `/tmp/diamond-flip-pg`.
The test runner verified the exact disposable data directory and absence of a
network listener before creating its randomly named test database. No remote
credentials or Supabase project were used. This supersedes the earlier local
PostgreSQL availability blocker; staging and browser verification remain separate.

Executed checks:

- `npm run test:diamond-flip`: passed, 7 local test files, including the new explicit
  preference API assertions.
- `DIAMOND_FLIP_TEST_TARGET=disposable-local-postgres npm run test:diamond-flip-db`:
  passed, including the reinvestment fixture and committed preference persistence.
  The suite also tests fees, claims, cooldowns, concurrent settlements/withdrawals,
  40 additional providers and 1,000 flips, with conservation and reconciliation.
- `git diff --check`: passed.

No live browser sign-out/sign-in was performed. Persistence was verified in the
actual local PostgreSQL tables and through independent fresh snapshot connections;
browser authentication behavior remains untested. The test database was dropped
by the harness. No production migration, deployment or financial mutation occurred.
