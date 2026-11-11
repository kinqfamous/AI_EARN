# AI EARN — Diamond Flip independent pre-launch audit

Audit date: 11 November 2026, Africa/Lagos. Scope: the current working tree, including uncommitted Diamond Flip files. Repository HEAD: `0efce12ae3d84cefb787fba118532c0661bad287`. HEAD alone does not identify the audited implementation: much of this feature is untracked. Findings refer to the source present during this audit, not an attested deployed revision.

This was a non-destructive source audit with local helper tests and independent synthetic simulations. No application fixes, migrations, production RPCs, wagers, payouts, settings changes, commits, or deployments were performed. Existing engineering reports were not used as proof. The report and accompanying evidence are new audit artifacts.

## A. Executive Summary

**Overall assessment: public launch should remain blocked.** The reviewed accounting design has substantial safeguards, but the fairness verification does not anchor the original commitment, fee rounding permits repeated claim-fee avoidance, and stale administration forms can reverse an emergency pause.

| Severity | Findings |
|---|---:|
| Critical | 0 demonstrated |
| High | 3 |
| Medium | 6 |
| Low | 2 |
| Total | 11 |

Zero demonstrated Critical findings is not evidence that none exist. Actual PostgreSQL execution, concurrent transactions, deployed grants, shared deployment configuration, and production financial reconciliation were **NOT VERIFIED**. The disposable database harness failed before connecting; no database scenario ran. The npm vulnerability database was unreachable.

The existing targeted tests pass, but most cover helpers, mocked API dependencies, or source-text contracts. They do not establish database financial safety. Separate direct invocations executed 34 Diamond Flip/terms tests and 41 supporting tests successfully, plus one non-TAP statistics contract script. Five additional adversarial helper groups reproduced the relevant limitations. Eight independent mathematical model groups completed; these models are not execution of PostgreSQL settlement code.

## B. Architecture Review

### Source inventory and final definitions

Migration suffixes below abbreviate `supabase/migrations/20261110000N_*.sql` as M1–M6. References are to the actual numbered files, and line numbers identify the reviewed working-tree source.

| Layer | Files / responsibilities |
|---|---|
| Routing | `src/components/App.tsx:439`: `/earn-more/diamond-flip` and `/earn-more/diamond-flip/liquidity`; admin route selected in `src/components/admin/ManagementPage.tsx:282` |
| Discovery / entry | `src/components/EarnMorePage.tsx:232`, `src/components/GameAccessButton.tsx:12`, `src/lib/earn-more/game-terms.ts:1`; game card, versioned terms, navigation |
| Game and liquidity UI | `src/components/diamond-flip/DiamondFlipPage.tsx:20`; confirmations, persisted pending requests, result recovery, liquidity preference, claims, withdrawals, history |
| Presentation | `src/components/diamond-flip/GoldCoin.tsx:8`, `GoldCoin.module.css`, `DiamondFlip.module.css`; animation is presentation only |
| Client helpers | `src/components/diamond-flip/client.ts:2`, `src/lib/diamond-flip/rules.ts:1`, `verify.ts:16`, `types.ts`; bearer requests, integer previews, timestamps, proof verification |
| Admin UI | `src/components/admin/DiamondFlipManagementPanel.tsx:11`, associated CSS; fees, launch, audience, limits, MFA, diagnostics and monitoring |
| Player API | `src/app/api/diamond-flip/route.ts:7`: GET snapshot/history or exact flip recovery; POST terms, prepare, flip, abandon, claim-preview, claim, deposit, withdraw, mode, view |
| Admin API | `src/app/api/admin/diamond-flip/route.ts:5`: GET report/diagnostics; PATCH configuration |
| Availability integrations | `src/app/api/earn-more/route.ts:18`, `notifications/route.ts:16`, `src/lib/earn-more/notifications.ts`; shared availability and badges |
| Server bridge | `src/lib/diamond-flip/server.ts:1`, `deployment.ts:2`; feature flag, service RPCs, sanitized failures and diagnostics |
| Authentication | `src/lib/public-api.ts:25`, `src/lib/withdrawals/server.ts:44`, `src/lib/supabase/server-auth.ts`, `src/lib/admin/auth.ts`; Supabase user validation, staff role and MFA |
| Request boundary | `src/middleware.ts`, `src/lib/security/request-origin.ts:57`; exact origin/host checks, correlation IDs, security headers |
| Recovery schedule | `netlify/functions/diamond-flip-scheduled.mjs:1`; every minute calls `diamond_flip_tick`, independent of game feature flag |
| Schema | M1 base accounting; M2 configurable fees/claims; M3 availability/audit compatibility; M4 shared database access; M5 final three-state availability/admin; M6 final liquidity/snapshot/terms |
| Global statistics | Final replacement in `supabase/migrations/202611110006_historical_diamond_mint_totals.sql:4`; retains game burns and historical non-game mint sources |

Final public RPC surface:

| RPC | Authoritative purpose / final definition |
|---|---|
| `diamond_flip_accept_terms(uuid,text)` | Current-version acceptance, M1:115 |
| `diamond_flip_prepare(uuid,boolean,boolean)` | Single prepared commitment per user, M1:129 |
| `diamond_flip_accept(uuid,uuid,bigint,text,text,boolean,boolean,integer)` | Reserve wallet wager, snapshot fee/terms, atomically reserve risk, M2:130 |
| `diamond_flip_abandon(uuid,uuid)` | Expire only unaccepted commitment, M1:177 |
| `diamond_flip_finalize(uuid)` | Deterministic result, wallet payout, burn, pool P/L and manual profit segregation, M2:158 |
| `diamond_flip_liquidity(uuid,uuid,text,bigint,boolean,boolean,boolean)` | Deposit, reserve withdrawal or save preference; legacy direct claim rejected, M6:38 |
| `diamond_flip_claim_preview(uuid)` | Claim All quote, five-minute expiry, M2:59 |
| `diamond_flip_claim(uuid,uuid)` | Atomic gross deduction/net credit/burn/completion, M2:77 |
| `diamond_flip_snapshot(uuid,boolean,integer)` | Locked financial snapshot and bounded history pages, M6:86 |
| `diamond_flip_availability(uuid,uuid,boolean)` | Shared effective state and view record, M5:42 |
| `diamond_flip_admin(uuid,jsonb,text)` | Super-admin config and financial report, M5:56 |
| `diamond_flip_diagnostics(uuid)` | Schema/privilege/reconciliation diagnostics, M5:97 |
| `diamond_flip_tick()` | Retry accepted flips and eligible withdrawals, M1:288 |
| `get_public_diamond_totals()` | Cross-product minted/burned totals, final historical-totals migration |

Private functions: `diamond_flip_reconciled`, `diamond_flip_state`, `diamond_flip_entry_guard`, `diamond_flip_max_wager`, `diamond_flip_release`, `diamond_flip_fee`, `diamond_flip_claim_result`, `diamond_flip_fee_snapshot_guard`, and `diamond_flip_claim_guard`. Helpers are not browser-callable under the migration grants.

Tables: `diamond_flip_config`, singleton `diamond_flip_pool`, `diamond_flip_positions`, `diamond_flip_terms`, `diamond_flip_terms_acceptances`, legacy `diamond_flip_testers`, `diamond_flip_flips`, `diamond_flip_withdrawals`, `diamond_flip_ledger`, `diamond_flip_claims`; private `game_private.diamond_flip_seeds`. Dependencies include `diamond_wallets`, `auth.users`, `user_subscriptions`, `admin_staff_roles`, `admin_platform_settings`, `admin_audit_logs`, `user_notifications`, `earn_activities`, `earn_more_activity_views`, and the existing statistics/referral/chat/withdrawal/prediction ledgers.

Relevant triggers: immutable ledger, terms and acceptance triggers in M1:395–397 use `prediction_immutable`; immutable accepted fee snapshot in M2:37; immutable claim quote/completed claim in M2:107. No wallet-update trigger was found that creates chat earnings or referral commissions from game transfers. The source does not make the entire flip row immutable: the dedicated financial trigger protects wager/fee/rate/net, not the commitment, choice, client seed or all lifecycle columns.

### Financial flow and trust boundaries

```mermaid
flowchart LR
  Browser[Untrusted browser: choice, amount, client seed, request ID]
  API[Next API: bearer identity, origin, validation]
  Admin[Admin API: staff RBAC, AAL2, reason]
  RPC[Service-only SECURITY DEFINER RPCs]
  Wallet[Wallet available and reserved]
  Pool[Pool equity, exposure, claims, withdrawal reserves]
  Ledger[Immutable game ledger and fee burns]
  Seeds[Private server seeds]
  Tick[Netlify minute scheduler]
  Browser --> API --> RPC
  Admin --> RPC
  Tick --> RPC
  RPC --> Wallet
  RPC --> Pool
  RPC --> Ledger
  Seeds --> RPC
```

The browser does not submit authoritative payout, outcome, owner, claim amount or claim fee. The API derives user IDs from Supabase authentication. The server service credential is the database trust boundary: public functions accept explicit user IDs because only the server should execute them. MFA is enforced in the admin HTTP handler; the service-role SQL RPC checks the supplied actor's staff role, not that actor's session AAL. Do not describe the database alone as providing end-to-end MFA.

Gameplay has no direct Solana transaction or external randomness dependency. Solana/USDC redemption gives diamonds financial value but its external collateral and payout solvency were not established by this game audit. Runtime dependencies are Next/React, Supabase Auth/PostgREST/PostgreSQL/pgcrypto, browser Web Crypto, and Netlify scheduling. Notifications are in the same SQL transaction as withdrawal reservation/release; a notification write failure therefore also rolls back the financial operation.

The actual wager lifecycle is `prepared → accepted → completed`, with `prepared → expired` on abandon/expiry. There is no separately persisted requested, refunded, cancelled-accepted or failed financial state. Acceptance durably moves wallet available to reserved and reserves pool exposure in one RPC. Finalization is a second RPC. Its failure leaves the accepted row and money reservation recoverable; scheduler failures update `attempts` and sanitized `last_error` in that same tick transaction. GET by owned flip ID can finalize an existing accepted flip. Refresh recovery also uses a per-user session-storage payload and authenticated history. Deleting local storage cannot undo acceptance.

Claims have an uncompleted quote followed by `completed_at`; expired unaccepted quotes may be deleted/replaced because they hold no funds. Withdrawals have `cooldown → completed`; ready/recoverable are derived UI statuses, not separate financial states. Release occurs through the scheduler, with no player release/cancel endpoint. Administrative monitoring exposes totals and the latest 100 withdrawals, but does not provide a full accepted-flip detail/recovery console.

## C. Financial Integrity Findings

### Independent conservation model

Use:

`S = Σ(wallet.available + wallet.reserved) + pool.equity + pool.claimable + pool.withdrawals`.

For a closed fixture, `S + cumulative legitimate burns` must be constant. Provider shares represent ownership of equity and must not be added again. Accepted exposure is a reservation within equity, not another asset. Pending winning obligations are funded by the player's reserved net wager plus the reserved pool exposure. Adding a gross payout liability to assets would double-count backing.

| Operation | Changes and independent check |
|---|---|
| Deposit `d` | Available `−d`, equity `+d`; sum zero |
| Wager acceptance `w` | Available `−w`, reserved `+w`; exposure rises by `n=w−f`; sum zero |
| Trader loss | Reserved `−w`, equity `+n`, burn `+f`; `−w+n+f=0` |
| Trader win | Reserved `−w`, available `+2n`, equity `−n`, burn `+f`; `−w+2n−n+f=0` |
| Manual profit segregation `g` | Equity `−g`, claimable `+g`; shares redeemed at post-gain NAV; sum zero |
| Claim `g` | Claimable `−g`, available `+(g−f)`, burn `+f`; sum zero |
| Withdrawal request `d` | Equity `−d`, withdrawal reserve `+d`; shares redeemed; sum zero |
| Withdrawal completion `d` | Withdrawal reserve `−d`, available `+d`; sum zero |
| Mode change / prepare / terms / abandon | No diamond transfer |

At 10%: losing 10 changes wallet by −10, equity by +9 and burn by +1. Winning 10 changes wallet by +8 net, equity by −9 and burn by +1. Fee is burned at settlement, not at acceptance, and is recorded once in the settlement ledger and wallet burn counter. Global totals read the game ledger rather than adding the wallet counter a second time.

No unauthorized mint, double payment or ordinary unbacked payout was demonstrated in the inspected SQL. This is a static conclusion, **not verified database execution**. Table checks prevent negative buckets and require each ledger row to sum to zero; they do not independently prove that each wallet update matches that ledger row.

Input and snapshot review: the HTTP route requires digit-string wagers/amounts of at most 13 characters, valid UUIDs, two supported choices and 64 lowercase hex client-seed characters. SQL checks configured minimum/maximum/increment, wallet funds, eligibility and terms; configured wagers are bounded by 10^12 and increment multiples of 10. Zero/negative/fractional/nonnumeric wager values cannot reach a valid acceptance through the reviewed route. SQL bigint argument conversion and table constraints provide additional rejection boundaries. The maximum-wager calculation uses numeric arithmetic for risk/headroom checks; fee multiplication also uses numeric, not floating point. These rejection paths were partly covered by helper/mocked API tests; full database boundary and overflow coverage is blocked. Other products crediting the same wallet after acceptance can change headroom before settlement, so extreme near-bigint cross-product cases still need failure/recovery tests.

`diamond_flip_reconciled()` (M1:80–89) matches positions/pool shares, claimable liabilities, withdrawal totals, exposure and cumulative pool ledger deltas. It does **not** reconcile wallet movements against the game ledger or attribute shared reserved wallet balances to all external products. Consequently `financialReady=true` is narrower than complete financial conservation. A required release check is a cross-product wallet/reserve/ledger reconciliation on a production-shaped isolated restore.

**DF-02** is the material fee-integrity finding. **DF-08** concerns the displayed burn total. The final historical global totals RPC includes both settlement and claim burns once and excludes game transfers from minting. That final migration removes the separate trader/claim breakdown keys introduced in M2; the combined total remains present. Compatibility of any external consumer of those removed optional keys was not verified.

## D. Security Findings

Source-enforced protections:

- Player API derives identity and filters exact flip recovery by owner; body-supplied owners/results/payouts are ignored.
- `requireUser` validates bearer tokens through Supabase Auth. Missing/invalid authentication fails closed. Actual revoked-session behavior was not exercised against a real Auth server.
- M1:384–408 and M2:51–53,329–335 enable RLS and revoke browser table/RPC access. Service role has read access to game tables and execution of public RPCs, not ordinary direct writes; the private seed table is revoked. Actual deployed role inheritance, ownership and grants are **NOT VERIFIED**.
- `SECURITY DEFINER` routines set explicit search paths headed by `pg_catalog`; parameters are typed, SQL is not assembled from gameplay strings. Dynamic DDL is confined to migration privilege setup.
- Browser mutations require allowed exact origins when browser metadata is supplied. Missing Origin alone is not an authentication bypass: these routes require explicit bearer authorization and do not rely on ambient cookies.
- Admin PATCH requires super-admin, validated session, AAL2 and an eight-character reason. SQL records previous/new values. Moderator and regular-user denial paths have mocked tests.
- Known application errors are allowlisted; unexpected failures return sanitized diagnostic IDs. Scheduler-stored errors contain SQLSTATE rather than raw secret material.

**DF-01**, **DF-03**, **DF-05**, **DF-06** and **DF-09** are the security/availability issues. No source credential exposure was demonstrated. A narrow scan of application/migration/function/script/public source found no private-key blocks, AWS access-key pattern or Stripe live-secret pattern. This is not a complete secret scan; environment values and existing deployment bundles were not dumped. `server-only` protects the service bridge in source, but browser bundle contents were not independently rebuilt/inspected.

`npm ls --depth=0` succeeded. Manifest dependency maps match the lockfile root; lockfile version is 3. Installed Next is 14.2.35, React 18.3.1. The [official December 2025 Next.js advisory](https://nextjs.org/blog/security-update-2025-12-11) lists 14.2.35 as the fix for its covered 14.x DoS issue; this does not certify the dependency tree against later advisories. `npm audit` could not reach the registry (`EAI_AGAIN`), so current dependency vulnerability status is **NOT VERIFIED**. No upgrades were made.

## E. Liquidity and Solvency Findings

The authoritative model separates risk-bearing equity, segregated claims, and already reserved withdrawals. Deposits, withdrawals and mode changes are rejected whenever accepted exposure is nonzero (M6:56), freezing ownership while outstanding outcomes resolve. Claims can proceed because their backing is outside equity. All game financial operations first lock the singleton pool.

Acceptance uses actual rounded net wager against:

`min(floor(E × single_bps/10000), floor(E × combined_bps/10000) − X, E − X)`.

Both default bps values are 5000. The binary-search maximum wager is server-calculated and acceptance rechecks it while holding the pool lock (M2:110–155). Frontend stale limits cannot authorize an oversized bet. Admin risk changes reject limits incompatible with accepted exposure.

Conditional solvency proof for correctly executed transitions:

- Starting with `E >= X`, a win changes both by `−n`, preserving `E−X`.
- A loss adds `n` to equity, releases `n` of exposure, and segregates total manual profit `P <= n`; margin increases by `2n−P`.
- Claims use claimable backing; reserved withdrawals have already left equity.
- Withdrawal reservation requires no accepted exposure and removes equity/shares atomically.

This is a proof of the intended transition equations under their assumptions. Actual constraints, full migration interaction, numeric rounding and concurrent commits still need executable PostgreSQL validation.

Shares are issued at current NAV with downward rounding; partial redemptions round required shares upward. A withdrawal of the floored full position redeems all that provider's shares; residual fractional value may benefit remaining providers. The last provider must withdraw the exact remaining equity. No free-share or historical-profit capture was found statically. Exact 30-decimal rounding behavior across extreme NAV values was **NOT VERIFIED** in PostgreSQL.

The requested A=10/B=5 ownership example allocates a gain of 9 as 6/3 mathematically. A 10-diamond wager against a 15-diamond pool is rejected at the approved default single risk limit: net risk 9 exceeds 7.5. The repository's SQL example deliberately raises risk to permit that demonstration. This is an expected risk rejection, not an ownership defect.

Auto-Reinvest defaults ON. ON gains stay in equity without an immediate fee. OFF segregates the whole-diamond portion of each positive settlement, not merely cumulative gains above the provider's historical high-water mark; fractional attribution stays invested. Already segregated profits remain outside future loss allocation. Saving a mode changes future allocation and does not retroactively move old profits. Source freezes preference changes during accepted exposure. **DF-07** affects cross-session UI preference correctness.

Withdrawals reserve an amount immediately and set `eligible_at=requested_at+interval '24 hours'` from one server timestamp. Completion checks time, backing and completed status; it has a unique release ledger key. There is no supported cancellation or user-facing partial profit claim. Withdrawal reservation accepts partial equity amounts. Claims and withdrawals omit new-participation subscription/pause gates, preserving entitlements by design. **DF-04** can break the withdrawal UI; **DF-06** can delay backend processing. No deployed cooldown-boundary, scheduler-race or underfunded-recovery test ran.

## F. Game Fairness Findings

Source randomness is `pgcrypto.gen_random_bytes(32)`. Preparation returns SHA-256 of secret bytes, and the browser creates a 32-byte random client seed only later. The derived bit is:

`HMAC-SHA256(server_seed, UTF8('diamond-flip:v1:' + flip_uuid + ':' + client_seed))[0] & 1`.

Zero maps to heads, one to tails. UUID identifies a single-use commitment in place of a separate numeric nonce. Finalization reveals the seed only after all financial mutations within that transaction succeed. Completed retries return without a second settlement. Prepared expiration/abandon cannot cancel an accepted wager. No `Math.random()` financial result generation or outcome-selection API was found. Coin animation reads server result and never authorizes payment.

The HMAC protocol can provide unbiased outcomes assuming a secure secret and an honestly fixed commitment; a sample balance does not establish either assumption. [Node's crypto documentation](https://nodejs.org/api/crypto.html) was used for independent SHA/HMAC checking. Existing tests independently verify 32 seed messages against the production verifier. The additional helper test supplies two different valid commitments for the same round/client seed; both self-consistent proofs pass because the verifier has no original-commitment parameter.

**DF-01**: the UI discards the original preparation commitment when persisting the pending request and later verifies only the commitment supplied with the result. Therefore the displayed success message proves internal consistency of the returned proof, not that the operator honored the commitment received before betting. No ordinary user's ability to read private seeds or choose another user's outcome was demonstrated. Operator-controlled suppression of accepted outcomes also has no independent external transparency log; the SQL row/error counter provides an internal operational trail only.

## G. Concurrency Findings

Within Diamond Flip, the consistent lock order is pool → operation/position → wallet. It serializes acceptance, settlement, claims, withdrawals, preference changes, admin config and scheduler work. Snapshot uses `FOR SHARE`, preventing concurrent game mutation until that transaction finishes. PostgreSQL documents these row-lock conflicts in [Explicit Locking](https://www.postgresql.org/docs/current/explicit-locking.html). Multiple separate RPC calls are separate transactions: acceptance can commit while immediate finalization fails, which is why recovery exists.

Idempotency evidence in source:

| Operation | Guard |
|---|---|
| Accept | Existing accepted/completed flip plus immutable request comparison |
| Settle | Locked row; completed check; unique settlement ledger key |
| Liquidity | Per-user operation key with request-body conflict check |
| Claim | Server quote ID; completed result returned before checking new config |
| Release | Locked withdrawal status plus unique release ledger key |
| Terms | Unique user/version acceptance with conflict-ignore |

These are strong static safeguards, not results of executed database races. The local database harness includes duplicate settlements, simultaneous accepts/claims/withdrawals, scheduler overlap and wallet-update races, but it did not run here. It also uses a minimal dependency fixture rather than the complete Supabase migration chain.

**DF-03** is a logical lost-update race despite SQL serialization. **DF-05/06/09** concern liveness under load or failure. Cross-product lock-order deadlocks and correctness of shared reserved balances require a restored integration environment. PostgreSQL rollback should prevent partial effects on an error, but failure injection on this actual database implementation remains **NOT VERIFIED**.

## H. Admin and Launch Findings

The final M5 definition replaces all earlier testing/live/armed state semantics. Effective Active is shared across branch/production; Coming Soon becomes effectively Active when the database statement time reaches `launch_at`; Paused takes precedence. This is evaluated on requests and does not depend on a scheduler changing the stored state. The admin read may present an effective Active state while the stored row still says Coming Soon.

The database blocks new wagers/deposits while paused/coming soon; old code calling the final RPC cannot bypass that with `p_testing=true`. The application must also pass its deployment `DIAMOND_FLIP_ENABLED` flag. Claims, accepted settlement and reserved release intentionally do not require that flag. Dates are `timestamptz`; admin UI converts the selected local time to ISO before submission. Past Coming Soon launches are rejected by admin SQL.

Important deployment caveats:

- M5 maps legacy `testing` to shared `active` and discards the old readiness/armed gates. Running that migration can open participation on every enabled deployment. This is documented behavior, not an undisclosed separate bypass; migration rollout still requires an explicit operational check.
- Final activation gates check reconciliation and current terms, not the complete schema/grant diagnostics. `readiness_approved` is no longer a safety interlock. Diagnostics are informative, not launch attestation.
- Local deployment diagnostics compare server/browser settings within one process. They do not prove that two different Netlify deployments use the same project or deployed function version.
- Actual Supabase migration history, branch/production environment scopes, scheduler enablement, old deploy inventory, and deployed frontend versions were not accessed. No Netlify/Supabase settings were changed.

Admin fee ranges and input validation: trader 0–9900 bps, claim 0–10000; integer numeric JSON only for fee updates, deterministic floor arithmetic, database limits for wagers/risk. Accepted wager fee fields are immutable; claim quotes carry a fee version so changing a fee A→B→A invalidates an old unfinished quote. Completed claims return their original receipt. Admin audit writes use the corrected `previous_values` column in final definitions. **DF-03** remains a launch blocker even with RBAC, MFA and audit logs.

## I. UI and Bug Findings

**DF-04:** withdrawal rendering calls a strict timestamp parser synchronously. The helper rejects standard offset-bearing and microsecond timestamps; final SQL passes `timestamptz` values directly into JSON. Pending withdrawal rows can therefore cause the whole liquidity view to throw. The parser failure was reproduced with the actual helper; the deployed payload/browser crash was not exercised.

**DF-07:** `auto` initializes once per mount and never follows later authoritative preference changes. Another tab can change the saved setting while the first tab keeps showing its old checkbox. Deposits submit that stale preference and SQL overwrites the existing preference. No conservation violation follows, but future profit/loss exposure can differ from the user's saved intent.

**DF-08:** the game card's “Total Diamonds Burned” excludes claim fees. Whole-platform combined statistics do include them.

**DF-10:** Tails uses a crown rather than the requested inverted diamond. **DF-11:** internal game/confirmation/MFA dialogs lack the focus containment/restoration/Escape behavior implemented separately in `GameAccessButton`.

Static positives: responsive min-width/grid rules, scrollable history tables, disabled in-flight buttons, per-user session storage request IDs, explicit financial confirmations, versioned unchecked terms consent, backend result display, hidden-tab polling suppression, IntersectionObserver animation pausing and reduced-motion CSS. Browser animation smoothness, real small-screen layout, mirrored text rendering, keyboard behavior, screen-reader operation and actual route navigation were **NOT VERIFIED** visually. Static regex tests are not screenshot or interaction tests.

Active idle pages do not continuously refresh all balances: the 15-second refresh is conditional on Coming Soon/pending flips/incomplete withdrawals, with visibility and explicit refresh also available. External wallet/pool changes can remain stale until those triggers occur; the backend revalidation prevents stale previews from authorizing overspending.

## J. Economic Sustainability Findings

For gross wager `w`, fee `f`, net `n=w−f`, and fair probability 1/2:

- Trader expected net wallet change: `(−w + 2n)/2 + (−w)/2 = −f`.
- Pool expected settlement gain: `(+n)/2 + (−n)/2 = 0`.
- The fee is burned; it is not provider revenue. A claim fee further reduces provider realized proceeds without adding pool yield.

At the default 10-diamond wager the trader expects to lose 1 diamond and the pool has zero arithmetic expected game P/L before costs. Volatility and repeated proportional exposure remain material. At the default risk settings, winning streaks eventually constrain additional wagers; risk limits reduce exposure but do not guarantee principal recovery.

Implemented reinvestment policy: deposit free, withdrawal free, mode save free, ON compounding has no immediate fee, manual segregated profit claim has the configured fee. Reinvested gains can later leave through free equity withdrawal. That is an **economic policy asymmetry**, not automatically unauthorized theft or a code exploit. Administrator policy approval is required before changing it.

OFF removes each positive settlement's whole-diamond gain, including recovery gains after previous losses. It is not high-water-mark performance accounting. Small fractional allocations may remain exposed indefinitely with many small providers. These behaviors should be disclosed as part of the actual policy.

**DF-02** is distinct: repeated small manual claims avoid even the intended manual-claim fee. Fractional trader fee settings also give splitting advantages; default 10% with wager increments of 10 does not have that trader-fee rounding gap. No guarantee/fixed APY/risk-free return claim was found in the reviewed game terms and liquidity page. Source disclaimers do not establish the business's legal eligibility or suitability; jurisdictional authorization was not assessed.

Referrals and leaderboard: game SQL updates wallets and the game ledger, not `eligible_chat_earning_events`, `chat_reward_ledger` or referral commission events. Final `leaderboard_earning_events` in `202611080002_prediction_leaderboard_outcomes.sql` includes chat/referral/admin/prediction sources, not Diamond Flip transfers. This supports separation in source; deployed triggers and a full financial integration run remain unverified.

## K. Test Results

### Executed checks

All individual TAP counts below came from directly executing each file with `node --experimental-strip-types`; the initial `npm run test:diamond-flip` additionally reported seven passing file-level subtests. Those are the same files, not seven extra independent financial tests.

| Test group | Executed / passed | Failed | Skipped | Blocked / qualification |
|---|---:|---:|---:|---|
| Diamond Flip foundations | 6 / 6 | 0 | 0 | Integer helpers and synthetic HMAC, not SQL |
| Diamond Flip API | 11 / 11 | 0 | 0 | Real route source; auth/RPC/database responses mocked |
| Deployment | 2 / 2 | 0 | 0 | Environment/source contracts, not Netlify inspection |
| Coin | 2 / 2 | 0 | 0 | Source assertions, no visual browser |
| Diamond Flip UI | 4 / 4 | 0 | 0 | Regex contracts, no rendered interactions |
| Game terms access | 7 / 7 | 0 | 0 | Local contracts/helpers |
| Prediction terms API | 2 / 2 | 0 | 0 | Adjacent terms regression, mocks |
| Request origins | 8 / 8 | 0 | 0 | Local request cases |
| Admin RBAC | 8 / 8 | 0 | 0 | Helpers/contracts |
| Admin endpoint auth | 1 / 1 | 0 | 0 | Source contract |
| Wallet | 2 / 2 | 0 | 0 | Local regression |
| Referrals | 8 / 8 | 0 | 0 | Local regression |
| Leaderboard privacy | 2 / 2 | 0 | 0 | Local regression |
| Subscription entitlements | 12 / 12 | 0 | 0 | Local regression |
| Public diamond totals | 1 script / passed | 0 | 0 | Non-TAP accounting/source contract |
| TypeScript | 1 command / passed | 0 | 0 | `npm run typecheck`, exit 0 |
| ESLint | 1 command / passed | 0 | 0 | One existing `img` warning at ManagementPage.tsx:260 |
| Manifest/lock consistency | passed | 0 | 0 | Root dependency maps match; `npm ls --depth=0` succeeds |
| Independent adversarial helpers | 5 / 5 | 0 | 0 | Expected defect behavior asserted, not remediation tests |
| Independent financial models | 8 / 8 | 0 final | 0 | Mathematical oracle only, not database implementation |
| Disposable PostgreSQL harness | 0 scenarios | 0 financial assertions executed | 0 | Entire group blocked before connection: child `psql` EPERM; required socket absent; no initdb/pg_ctl server binaries |
| npm vulnerability audit | 0 usable advisory results | N/A | 0 | Registry DNS `EAI_AGAIN`; wrapper exit code is not a successful audit |
| Full migration chain / real RLS / race / rollback injection | 0 | N/A | 0 | No isolated PostgreSQL/Supabase environment available |
| Browser/mobile/accessibility interaction | 0 | N/A | 0 | No browser session exercised |
| Production/branch config and ledger reconciliation | 0 | N/A | 0 | No attested deployed state obtained |

The fixture scripts were inspected before attempting the database command. They hardcode a dedicated local socket and validate data directory/listener before creating a random temporary database. No production URL or secret was used. The harness fails before `CREATE DATABASE` in this environment.

### Additional adversarial evidence

The independent helper script imports the real `rules.ts` and `verify.ts` and checks:

1. Wagers 10, 20, 50, 100, 110, 500, 1000 at seven rates, both outcomes: 98 conservation cases match an independent integer oracle.
2. Twelve gross-9 claims at 1000 bps burn 0 versus 10 on a gross-108 claim.
3. Three valid offset/microsecond ISO timestamps produce `RangeError` in `countdownSeconds` although `Date.parse` accepts them.
4. Two different internally consistent commitments for the same synthetic round/client seed both pass `verifyFlip`; original commitment continuity must be checked elsewhere and currently is not.
5. At 333 bps, ten wagers of 10 burn 0 whereas one wager of 100 burns 3.

Independent model results below include periodic claims, mode changes, fee changes and a final partial reserve/release. Consequently these are end-state totals after those operations, not simply starting equity plus wagers. Rational share values are an ideal ownership oracle; they do not replicate PostgreSQL rounding.

| Synthetic scenario | Flips | Ending equity | Claimable | Wallet sum | Burns | Conservation |
|---|---:|---:|---:|---:|---:|---|
| 100 trader wins | 100 | 499610 | 0 | 21500170 | 220 | pass |
| 100 trader losses | 100 | 500220 | 29 | 21499503 | 248 | pass |
| 10,000 seeded random outcomes | 10000 | 490083 | 10 | 21486220 | 23687 | pass |
| Four providers, mixed modes | 200 | 874642 | 6 | 54124897 | 455 | pass |
| Small pool, reject next unsafe wager | 1 | 5 | 0 | 20000035 | 0 | pass |
| Large pool | 100 | 749999999852 | 17 | 2250029999896 | 235 | pass |

Every modeled accepted/reserved/settled/claim/mode/withdrawal transition checks conservation, nonnegative buckets, ownership-share total and equity covering exposure. Final reserved wager, exposure and withdrawal reserve are zero in these six scenarios. Provider-equity floor totals may be below equity by rounding dust: 874640 versus 874642 for four providers, and 749999999851 versus 749999999852 for the large pool.

The other two model groups verify fair NAV entry before/after gains/losses at three valuations, and the exact A=6/B=3 gain split. The first model attempt correctly rejected an underfunded synthetic large-pool fixture; the test fixture's starting wallet funding was corrected and the complete model rerun passed. No production code was changed to make a test pass.

Evidence sources are retained alongside this report under `audit-evidence/`. They contain synthetic data and command output only. They are explicitly not a database audit transcript.

### Mandatory unverified matrix

The following require execution on a disposable production-shaped restore: all concurrent real RPC combinations; settlement/claim/notification error rollback; exact 24-hour database boundary; direct anon/authenticated SELECT/INSERT/UPDATE/DELETE/RPC attempts; role ownership/search-path behavior; near-bigint overflow across external wallet credits; PostgreSQL share rounding under extreme NAV; accepted wager recovery across deployment interruptions; poison-job recovery; 100-consecutive-result/10,000-random-result runs through actual SQL; real terms acceptance through branch Auth/PostgREST; subscription expiry during accepted settlement/claim/withdrawal; global mint/burn/referral/leaderboard reconciliation with all migrations. These are blocked verifications, not skipped passing tests.

## L. Vulnerability Table

Status means: **Confirmed** = demonstrated source behavior and/or local helper result; **Potential** = source-supported failure scenario whose full impact was not reproduced. Neither status asserts exploitation in production.

| ID | Severity | Title | Affected source | Status |
|---|---|---|---|---|
| DF-01 | High | Fairness check loses the pre-wager commitment | DiamondFlipPage.tsx:82,88,95,126; verify.ts:16 | Confirmed |
| DF-02 | High | Repeated small claims avoid configured fee | M2:25–29,59–95 | Confirmed |
| DF-03 | High | Stale admin save can reverse emergency pause | DiamondFlipManagementPanel.tsx:18; M5:63–77 | Confirmed |
| DF-04 | Medium | Withdrawal timestamp formats can crash liquidity rendering | rules.ts:51–66; DiamondFlipPage.tsx:142; M6:116 | Confirmed helper failure; deployed payload not verified |
| DF-05 | Medium | Unmetered global-lock work and growing full-history scans | M1:80–89,129–145; M6:91–119; player API | Confirmed source gap; load impact not measured |
| DF-06 | Medium | Poison recovery rows can starve later work | M1:294–307 | Potential |
| DF-07 | Medium | Stale preference can overwrite another session's saved mode | DiamondFlipPage.tsx:43,100–105; M6:64 | Confirmed |
| DF-08 | Medium | Game “Total Diamonds Burned” excludes claim burns | M6:109–112; DiamondFlipPage.tsx:154 | Confirmed |
| DF-09 | Medium | Normal upstream requests lack explicit deadlines | admin/auth.ts:20; supabase/server-auth.ts; client.ts:4 | Confirmed source gap; outage impact not measured |
| DF-10 | Low | Tails artwork differs from specified inverted diamond | GoldCoin.tsx:27 | Confirmed |
| DF-11 | Low | Internal financial dialogs lack keyboard focus handling | DiamondFlipPage.tsx:128–129; admin panel:41 | Confirmed source gap; browser not exercised |

### DF-01 — Pre-wager commitment is not anchored

1. **Root cause:** `prepared.commitment` is received but omitted from `PendingFlip` and session storage; settlement clears preparation. The history Verify action trusts `f.commitment` from the same later response as the revealed seed.
2. **Impact:** an operator-controlled result stream can replace seed and commitment together without the standard UI detecting departure from the original commitment. The “Fairness verified” message overstates what was checked.
3. **Conditions:** malicious/compromised privileged operator or response path. This is not a demonstrated ordinary-user seed leak or admin UI outcome selector.
4. **Safe evidence:** synthetic helper proofs with distinct commitments pass for one round/client seed; source has no comparison with the earlier saved commitment. No live seed or API was touched.
5. **Remediation:** persist the original commitment and protocol version with the pending round before sending its random client seed; verify reveal against that original value on result, recovery and later audit. Add immutable protocol-field guards and a durable acceptance receipt/transparency mechanism sufficient to detect selective suppression.
6. **Regression required:** replace only a returned proof's seed/commitment with another internally valid proof; the original receipt comparison must reject it after refresh and recovery. Also test fixed commitment/choice/client seed after acceptance and auditable unsettled accepted rows.
7. **Status:** Confirmed verification gap; actual operator manipulation not observed.

### DF-02 — Split claims avoid fees

1. **Root cause:** fee is `floor(gross × bps/10000)` independently for every claim, with no per-user fractional remainder or cumulative charged-fee accounting. Claim All does not prevent splitting over time or accounts.
2. **Impact:** a provider receiving gross 9 repeatedly can claim each amount with zero fee; twelve claims burn zero rather than the ten diamonds charged on gross 108. This violates the requested resistance to splitting. Configured fractional trader rates have the analogous gap; default 10% trader wagers do not.
3. **Conditions:** legitimate small claimable allocations and repeated claims; neither elevated privilege nor forged balances is needed. This burns less than intended; it does not create unbacked diamonds or steal another provider's capital.
4. **Safe evidence:** actual `diamondFee` helper confirms 12×fee(9,1000)=0 and fee(108,1000)=10; final SQL uses the same floor operation. Full SQL sequence remains unverified.
5. **Remediation:** agree a rounding policy, then carry fee remainders/cumulative assessment per provider and rate regime or use sufficient internal precision. Avoid silently changing to a punitive minimum fee without policy approval.
6. **Regression required:** split and aggregate equal gross earnings across many valid Claim All cycles, settings changes, retries and concurrent claims; cumulative fees must follow the approved policy without duplicate burns.
7. **Status:** Confirmed arithmetic and source behavior; deployed execution not verified. Auto-Reinvest's separately documented free-withdrawal policy is not counted as this exploit.

### DF-03 — Stale admin form overwrites pause

1. **Root cause:** the form submits all config fields, including `state`, on every save; SQL merges that payload without an expected revision. A row lock serializes writes but cannot detect stale operator intent.
2. **Impact:** a fee-only edit from a previously opened Active form can save Active after another session has issued an emergency pause, reopening financially risky participation. Audit logs record both changes but do not prevent the reversal.
3. **Conditions:** two authorized admin sessions/tabs, with the saving session satisfying MFA. No regular-user admin bypass was found.
4. **Safe evidence:** panel line 18 always includes `state`; M5:67–75 writes it unconditionally. Source-only state sequence: read Active; save Paused elsewhere; submit old form's fee edit plus Active → final Active. No real settings were changed.
5. **Remediation:** enforce compare-and-swap on a config revision; send changed fields, and require explicit current-revision action to clear emergency pause. Consider a separate pause latch if it must override scheduling/config edits.
6. **Regression required:** concurrent authorized pause and stale fee/risk/schedule updates must reject the stale write and preserve pause until explicit resumption.
7. **Status:** Confirmed source behavior; live concurrency not executed.

### DF-04 — Timestamp parser mismatch

1. **Root cause:** parser accepts only `Z` and at most three fractional digits. SQL JSON embeds `timestamptz` directly rather than normalizing to that contract. [PostgreSQL JSON conversion](https://www.postgresql.org/docs/18/functions-json.html) converts nonnumeric scalar values to JSON strings; no application normalization appears between snapshot and UI.
2. **Impact:** a pending withdrawal with an offset/microsecond timestamp causes a synchronous render exception, obstructing liquidity, claims and withdrawal controls until recovery/navigation. Backend entitlement remains intact.
3. **Conditions:** noncompleted withdrawal and an affected valid timestamp representation, such as `2026-11-12T12:00:00.123456+00:00`.
4. **Safe evidence:** three valid timestamp examples reproduced the RangeError using the real helper. Actual live PostgREST output and browser were unavailable.
5. **Remediation:** normalize the API date contract or accept valid explicitly zoned ISO timestamps, keeping strict rejection of ambiguous local times. Rendering should tolerate invalid data safely.
6. **Regression required:** render cooldown/ready/recoverable rows using actual PostgreSQL-generated timestamp JSON, including exact boundary, offsets and microseconds.
7. **Status:** Confirmed parser failure and source incompatibility; live manifestation not verified.

### DF-05 — Cost and lock amplification

1. **Root cause:** reconciliation repeatedly scans all positions and cumulative ledger totals; snapshot adds global aggregates while holding a pool share lock. Prepare/abandon/mode/preview requests have no explicit per-user/IP source rate limiter; the two-second wager throttle applies only to acceptance.
2. **Impact:** growing history and repeated authenticated nonfinancial requests can raise database/function cost and delay all financial writers. Repeated prepare/abandon also creates retained flip/seed rows. Manual allocation touches every qualifying provider during a losing settlement.
3. **Conditions:** increasing ledger/provider count or sustained requests; platform edge protections, if any, were not inspected.
4. **Safe evidence:** M1:80–89 global sums; M6:91 holds `FOR SHARE` before aggregates; M1:129/177 prepare-abandon paths; no production load test performed.
5. **Remediation:** measure query plans at realistic sizes; use audited incremental totals, cached public aggregates, bounded preparatory-request creation and appropriate abuse budgets. Keep status recovery usable under throttling.
6. **Regression required:** history/provider growth and adversarial prepare/preview/read traffic, asserting bounded lock latency, budget enforcement and successful legitimate recovery.
7. **Status:** Confirmed source exposure; quantitative DoS severity remains unmeasured.

### DF-06 — Recovery starvation

1. **Root cause:** each tick selects the oldest 100 accepted flips and oldest 100 eligible withdrawals; failed records stay at the front with attempts incremented and no backoff/next-attempt/quarantine selection.
2. **Impact:** 100 persistently failing rows in either queue can indefinitely defer later rows in that queue. A single permanently unsettled flip also prevents all new liquidity/mode changes because exposure stays nonzero. The admin panel has counters but no dedicated repair workflow.
3. **Conditions:** persistent failure such as missing backing/dependency inconsistency or repeated failing notification writes. This was not demonstrated as an ordinary user's financial exploit.
4. **Safe evidence:** M1:294–307 fixed oldest-first limits and retry metadata. Synthetic queue of 100 failures plus a healthy 101st item is the required isolated reproduction, not executed against SQL here.
5. **Remediation:** implement fair retry scheduling/backoff, alerting and auditable repair procedures that preserve liabilities; never “recover” by forgetting funds or choosing a new outcome.
6. **Regression required:** persistent poison jobs must not starve healthy later jobs; resume after failure repair without duplicate payout/burn/release, including while paused.
7. **Status:** Potential operational fund-trapping scenario, supported by source; no live stuck funds observed.

### DF-07 — Cross-session reinvestment preference is stale

1. **Root cause:** `setAuto` runs only on the first loaded snapshot. Subsequent refreshes update authoritative `data.position.autoReinvest` but leave the checkbox's local `auto` unchanged. Every deposit submits `auto`, and M6:64 rewrites it.
2. **Impact:** a later deposit can reset the preference another session saved; future gains may remain risk-bearing when the user intended segregation or vice versa. The checkbox and authoritative statistics can disagree.
3. **Conditions:** multiple sessions or an external preference update after initial mount, followed by deposit/save from the stale session.
4. **Safe evidence:** initialization guard at page:43 and unconditional SQL assignment at M6:64. Browser interaction not executed.
5. **Remediation:** synchronize local preference when no unsaved edit exists; separate deposit amount from preference mutation or require an expected preference revision.
6. **Regression required:** two-session OFF/ON saves, polling refresh, deposit and recovery must preserve explicit current intent and accurately display conflicts.
7. **Status:** Confirmed source behavior; no unsupported value transfer found.

### DF-08 — Incomplete displayed burn total

1. **Root cause:** `globalStats.totalDiamondsBurned` sums only `event_type='settlement'`; UI labels it Total Diamonds Burned. Profit claims are `profit_claim` events.
2. **Impact:** game statistics understate burns and disagree with the authoritative whole-platform game total after claims. This is a display/accounting-reporting defect, not duplicate mint or burn.
3. **Conditions:** at least one nonzero profit-claim fee.
4. **Safe evidence:** M6:112 predicate versus M2:94–95 claim ledger source and page:154 label. A fixture with settlement burn 1 and claim burn 10 has displayed total 1 versus actual game burns 11.
5. **Remediation:** include all game burn sources in a total or label the figure explicitly as wager fees burned, preserving the separately correct platform source.
6. **Regression required:** mixed wager/claim burns appear consistently across player/admin/global statistics, once each.
7. **Status:** Confirmed source query/label mismatch.

### DF-09 — Missing request deadlines

1. **Root cause:** normal service bridge, Auth fetch and browser flip fetch lack explicit AbortSignals/deadlines. Only the scheduler has a 25-second application timeout.
2. **Impact:** an unavailable upstream can keep UI busy or consume function time until infrastructure limits intervene; timed-out mutations have ambiguous acknowledgement and require recovery.
3. **Conditions:** hung or degraded Supabase/network. Existing idempotency prevents this fact alone from proving double payment.
4. **Safe evidence:** `admin/auth.ts:20–24`, Auth `/auth/v1/user` fetch and `client.ts:4` omit signal. Upstream outage was not injected live.
5. **Remediation:** bound Auth/read/write calls and expose recoverable timeout states; never assume cancelling an HTTP request rolls back a committed RPC. Preserve request IDs and explicit recovery.
6. **Regression required:** before-commit/after-commit timeout injection must exit busy state and recover the same wager/claim/withdrawal without duplicate effects.
7. **Status:** Confirmed source gap; exact platform timeout behavior not verified.

### DF-10 — Tails icon mismatch

1. **Root cause:** Tails SVG depicts a crown; requested design uses the intentionally inverted diamond.
2. **Impact:** specification inconsistency; no financial effect.
3. **Conditions:** any Tails view.
4. **Safe evidence:** `GoldCoin.tsx:27`, plus crown choice label at page:159.
5. **Remediation:** replace artwork only after approving the visual correction; retain readable labels/backface orientation.
6. **Regression required:** visual checks for both upright/inverted diamond faces and reduced-motion result parity.
7. **Status:** Confirmed; no visual edits made.

### DF-11 — Dialog keyboard behavior incomplete

1. **Root cause:** internal terms/confirmation/MFA markup has dialog roles but no focus trap, initial focus, restore-to-trigger or Escape handling. The reusable entry dialog separately implements these behaviors.
2. **Impact:** keyboard users can move focus behind a financial confirmation, making review/cancellation less reliable.
3. **Conditions:** keyboard/assistive-technology interaction.
4. **Safe evidence:** page:128–129 and admin panel:41 compared with `GameAccessButton.tsx:24–39`.
5. **Remediation:** reuse an accessible dialog primitive with proper focus lifecycle and safe busy-state behavior.
6. **Regression required:** keyboard-only open/Tab/Shift-Tab/Escape/close/restore and screen-reader labels across terms, wager, deposit, withdrawal, claim and MFA.
7. **Status:** Confirmed source gap; assistive-technology/browser testing not performed.

## M. Remediation Priorities

### Must fix before launch

1. DF-01: anchor original commitments and verify continuity through recovery; define an auditable accepted-outcome recovery trail.
2. DF-02: resolve the split-fee requirement through an approved rounding policy and enforce it atomically.
3. DF-03: prevent stale configuration from overriding emergency pause.
4. DF-04: correct timestamp contract/render failure before permitting withdrawal usage.
5. Execute the full production-shaped isolated PostgreSQL suite, role/grant checks, rollback injection and concurrent operations. Include the latest totals migration; the current Diamond Flip harness stops at M6 and stubs existing dependencies.
6. Independently reconcile wallets, all reserved obligations, pool buckets, immutable ledger and burns; confirm referral/leaderboard separation on the full chain.
7. Attest exact production/testing deploy revisions, shared Supabase project, feature flags, service-only scope, migration versions and recovery schedule. Re-run a successful current dependency audit and rendered mobile/accessibility checks.

### Should fix before launch

Address DF-05/06/07/08/09; introduce recovery alerts, fair retry progress and an auditable operator repair procedure. Test notification failure within financial transactions. Set measurable lock/query/request budgets using realistic history/provider counts. Make pending accepted flip IDs/errors directly inspectable to administrators rather than relying only on counts.

Resolve the Auto-Reinvest versus claim-fee policy explicitly, and disclose prospective gain segregation and fractional dust behavior. This requires policy approval; this audit did not choose or change it.

### Can improve after launch

DF-10 visual conformity and DF-11 dialog polish should follow an agreed accessibility baseline; if keyboard accessibility is a launch requirement, move DF-11 into pre-launch work. Broader exportable receipts/monitoring and compact historical aggregate maintenance are useful after the mandatory guarantees are proven.

## N. Final Launch Decision

**FAIL — DO NOT LAUNCH**

Three High findings remain in the reviewed source: original commitment continuity is not checked, repeated small claims avoid intended fees, and stale admin saves can clear an emergency pause. Additionally, withdrawal timestamp rendering fails on valid timestamp formats. These are concrete reasons to block launch even before considering the missing verification.

The financial equations and locking design are promising, but actual database conservation, concurrency, rollback, authorization and deployed configuration were not proven in this environment. Passing mocked/source tests and independent arithmetic simulations cannot close those gaps. Reassess after remediation and the mandatory isolated integration/deployment checks; no code or real financial state was repaired by this audit.
