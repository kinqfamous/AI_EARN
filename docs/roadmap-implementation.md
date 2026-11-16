# AI EARN Phase 1 roadmap implementation report

> Later user-approved definition update: [Total Supply includes burned diamonds](roadmap-total-supply.md). That update supersedes the public Total Supply formulas and content-preservation claims recorded below; the database accounting invariant remains unchanged.

> Current update (12 November 2026): see [Roadmap navigation and supply repair report](roadmap-repair.md) for the six-topic reader, confirmed live RPC/deployment findings, completed browser tests and outstanding rollout requirements. The original implementation record below predates that repair.

## A. Summary

Implemented `/roadmap` as a server-rendered public ecosystem document. It contains the complete approved article, the five-stage summary after the article, four supply cards, official email/X contacts, and a production canonical URL. Added Roadmap immediately after Referrals in Settings Quick links. No push, merge, deployment, live migration or financial mutation was performed. Work began on a clean `main` branch.

## B. Files changed

Modified:

- `src/components/App.tsx`: exact public-route boundary outside account hooks; matching Settings button with map icon.
- `src/app/globals.css`: make Settings Quick links available at every viewport using their existing buttons.
- `src/middleware.ts`: exact GET/HEAD public reporting allowlist for stale bearer checks; branch roadmap noindex header. Existing mutation-origin protection remains active.
- `src/app/robots.ts`: explicitly allow the roadmap in production; disallow indexing on non-production Netlify contexts.

Added:

- `src/app/roadmap/page.tsx`: article rendering, metadata, timeline, contacts and public layout.
- `src/app/roadmap/roadmap.module.css`: scoped responsive layout and theme-variable styling.
- `src/components/roadmap/RoadmapTheme.tsx`: finish existing theme initialization without mounting account APIs.
- `src/components/roadmap/SupplyDashboard.tsx`: public supply cards, accessible loading/failure messages and manual refresh.
- `src/lib/roadmap/content.ts`: typed approved article blocks and reusable milestone data.
- `src/lib/roadmap/supply.ts`: exact integer validation, reconciliation assertions and public field allowlist.
- `src/app/api/public/roadmap/supply/route.ts`: cached public GET reporting endpoint.
- `supabase/migrations/202611120001_public_roadmap_supply.sql`: new service-only, read-only reporting function; not applied.
- `tests/roadmap.test.mjs`: 12 synthetic/contract checks.
- `tests/roadmap-middleware.test.mjs`: public host/path, expired bearer and branch-indexing middleware checks.
- `tests/roadmap-http.test.mjs`: loopback production-build HTTP smoke checks.
- `docs/roadmap-implementation.md`: this report and accounting map.

## C. Public routing

The existing root layout mounts `App` before page children. `App` now checks the exact `/roadmap` path and returns null there, preventing account hooks, session initialization, maintenance gates, terms gates and private shell navigation from mounting. Next renders the roadmap route's server content independently. Every other path still mounts the existing account component.

GET/HEAD `/api/public/roadmap/supply` bypasses only the optional stale-bearer middleware check. It does not call authentication helpers. The client sends neither bearer credentials nor cookies. No broader `/api/public/*` exemption was introduced. Existing mutation-origin checks remain active for all mutations.

Local HTTP requests confirmed full server-rendered content, no redirect, repeat navigation, a dark-theme cookie, and an invalid/expired bearer header. Middleware checks used both production and testing hostnames with a future fresh-login cutoff. These are local host simulations, not claims about deployed URLs or a real authenticated browser session.

## D. Settings integration

Roadmap uses the existing Button component and `goto('/roadmap')`, directly below Referrals and above X. No subscription condition was introduced. Admin/moderator conditions remain as before. No bottom-navigation item was added. Existing Quick links now render on desktop as well as mobile, with the same button styling.

## E. Article implementation

All nine approved numbered sections, introduction, five detailed stages, Roadmap Notice, administrative-adjustment disclosure and flexibility/sustainability language are present in their approved order. Source-only instruction text was excluded from the published article. There are no prohibited distribution references, financial percentages or prices in the document. Existing balances are not described as subject to reduction by future issuance changes.

## F. Timeline diagram

Five connected stages follow the complete written article. Desktop uses a five-column horizontal ordered list with icons and connectors. At 760px and below it becomes a single-column vertical timeline with left-aligned markers. It uses no animation library or new animation. Numbers and text retain meaning without color or motion.

## G. Supply accounting and accounting map

### Authoritative issuance

The new snapshot reuses `get_public_diamond_totals()` as defined in `202611110006_historical_diamond_mint_totals.sql`:

1. `eligible_chat_earning_events.eligible_diamonds`.
2. Historical `chat_reward_ledger.diamonds` only where no matching eligible event exists.
3. Completed historical Free `chat_reward_requests.reward_diamonds` only where neither an eligible event nor paid ledger record exists.
4. `referral_reward_ledger.diamonds` for `REFERRAL_COMMISSION`.
5. Positive `admin_reward_adjustments.diamond_delta` for `support_compensation`. Approved social tasks issue through this existing adjustment path and must not be counted again from social-task submissions.

Chat source precedence avoids counting the same reward event and historical ledger/request representation twice.

### Authoritative burns

The same existing public totals function adds:

- `withdrawal_wallet_ledger.burned_delta` for withdrawal burns linked to completed withdrawals with completion timestamp and verified payout signature.
- `prediction_fee_burns.amount`.
- `diamond_flip_ledger.burned_delta`.

Do not add wallet `burned_diamonds` or prediction ledger fee burns again: those represent the same operations.

### Disjoint outstanding diamond buckets

| Bucket | Source | Classification / exclusions |
| --- | --- | --- |
| Immediately spendable wallets | `diamond_wallets.available_diamonds` | Circulating |
| Wallet reservations | `diamond_wallets.reserved_diamonds` | Locked; already includes accepted Flip wagers, committed Predict Number stakes and pending USDC redemptions |
| Flip risk-bearing pool | `diamond_flip_pool.equity` | Locked; shares are ownership claims, exposure is a subset of equity |
| Flip segregated profits | `diamond_flip_pool.claimable` | Locked; position claimable sums validate backing, not extra supply |
| Flip cooldown withdrawals | `diamond_flip_pool.withdrawals` | Locked; already removed from equity, individual withdrawal records validate backing |
| Settled unclaimed prediction winnings | `prediction_allocations.amount WHERE claimed_at IS NULL` | Locked; removed from wallet reservations at settlement, credited to available on claim |
| Unclaimed minted referral commissions | `referral_reward_ledger.diamonds WHERE event_type='REFERRAL_COMMISSION' AND claimed_at IS NULL` | Locked; credited to wallet on claim |

No additional marketplace account exists in the reviewed schema. No speculative marketplace bucket was added. Chat quota reservations have not minted diamonds. Pending fractional referral accrual is not a whole-diamond commission until recorded in the authoritative commission ledger. Prediction no-winner refunds credit available wallets during settlement and are not added as separate obligations.

The accounting identity is:

```
totalSupply = lifetimeMinted - lifetimeBurned
stakedLocked = walletReserved + flipEquity + flipClaimable
             + flipWithdrawals + unclaimedPrediction + unclaimedReferral
circulatingSupply = walletAvailable
walletAvailable + stakedLocked = totalSupply
```

The backend independently compares available accounts with issuance minus burns. It also compares each user's wallet reservations against the sum of withdrawal, prediction and Flip reservation ledgers, using a full join so orphan obligations cannot disappear. Both original-record and aggregate Flip reconciliation functions must succeed. All required supply values must be nonnegative. One stable SQL statement provides a coherent database snapshot.

The API repeats the supply identities using BigInt, validates integer strings and timestamp, and removes internal fields including lifetime minted. No clamping is used. A mismatch returns `unreconciled` and null values; failed/missing infrastructure returns `unavailable` and null values. The UI shows dashes and a status message, never replacement zeros.

The server caches successful and unavailable results for five minutes in Next's data cache. HTTP caching uses browser max-age 60 seconds and shared max-age 300 seconds. Refresh is manual with no polling. Cache misses perform aggregate ledger reads; the HTTP database call has a ten-second abort and the reporting function declares an eight-second statement timeout. Cache-region/cold-start behavior and database execution time require deployment observation; this is not a constant-time global summary table.

### Known accounting limits

Existing public issuance intentionally excludes `missing_reward`, `calculation_correction`, negative adjustments and `fraud_reversal` from the positive compensation mint category. Such historical corrections, legacy wallet imports or missing accounting events can make the new conservation identity fail. Their live existence and amounts have not been verified. No issuance definition, balance, correction or historical record was rewritten to conceal a discrepancy. A failed identity requires accounting review before figures can be published.

## H. Security

The reporting function is stable, SECURITY DEFINER, uses an empty search path and grants execution only to service_role. Public/anon/authenticated execute privileges are revoked. The server uses existing server-only Supabase configuration. Browser responses contain only status, as-of timestamp and the four aggregate strings. No account identifiers, usernames, histories or raw database errors are returned. Diagnostics contain only a fixed status. The route exports GET only; existing origin checks can reject mutations before Next returns its unsupported-method response.

Anonymous HTTP checks rejected access to wallet, profile settings, admin overview, game accounts, referrals and notifications with 401/403. Existing financial/auth tests were also run. These checks do not constitute a comprehensive application security audit.

## I. UI/UX and SEO

The page reuses existing gold/yellow accents, typography and CSS theme variables. RootLayout restores existing localStorage/cookie theme preferences; the established guest fallback remains light. It never loads authenticated Settings APIs for theme selection. The reading column is 760px, with wider timeline/statistics sections. Cards use four columns on desktop, two on mobile and one below 350px. Links/controls have focus indicators, the article has semantic headings, and supply status uses live announcements. The independent document has no fixed bottom navigation to overlap its text.

Production canonical: `https://aiearn.chat/roadmap`. Non-production Netlify CONTEXT values produce page noindex metadata, an X-Robots-Tag on the roadmap, and robots disallow. No unverified structured data was added. Real mobile, contrast, screen-reader, hydration and visual checks remain unverified without browser tooling.

## J. Executed validation

- `npm run typecheck`: passed after fixing an initial icon import collision with JavaScript Map.
- `npm run lint`: passed with the existing `ManagementPage.tsx:260` next/image warning.
- `npm run build`: passed; both `/roadmap` and `/api/public/roadmap/supply` are in the production route output.
- `node --experimental-strip-types tests/roadmap.test.mjs`: 12/12 passed.
- `node --experimental-strip-types tests/roadmap-middleware.test.mjs`: passed production/testing host allowlists, expired private bearer rejection and branch noindex checks.
- `node tests/roadmap-http.test.mjs` against the loopback production server: passed public direct/repeat reads, dark-cookie rendering, invalid bearer access, six private API rejections, aggregate-only unavailable response and mutation rejection. Current supply response was HTTP 503 `unavailable`.
- Each of the following was executed with `node --experimental-strip-types tests/<name>.test.mjs`: `public-diamond-totals`, `diamonds-wallet`, `admin-endpoint-auth`, `account-settings`, `request-origin`, `financial-operation-guard`, `diamond-flip-remediation`, `game-terms-access`, `auth-session`. All nine scripts passed.
- `node --experimental-strip-types tests/prediction-remediation.test.mjs`: three cases passed, one failed. The scheduler sends `{}` where the disabled-participation case expects `{ p_allow_new_participation: false }`. Reproduced the same failure from a clean HEAD archive in `/tmp`; scheduler and test were not changed.
- `git diff --check`: passed.

An initial HTTP mutation expectation of 405 was corrected to accept the existing origin guard's 403 rejection as well. The origin protection was preserved. Browser packages, browser binaries and connected browser tools are unavailable. PostgreSQL client utilities exist but no local server responds and server initialization binaries are absent. The SQL function has not been executed or validated against a full database. Synthetic tests cover response conservation and source contracts, not actual SQL transaction/concurrency behavior.

## K. Remaining issues

- Live statistics are currently unavailable; no reconciled live values have been verified.
- New SQL needs independent database review and execution in an isolated staging database, including supply/category reconciliation against real schema and synthetic financial lifecycle fixtures.
- Historical adjustments may reveal accounting discrepancies, as described above.
- The existing unrelated scheduler test failure remains.
- Authenticated/incognito browser interaction, settings-button click behavior, visual mobile/light/dark checks and production/testing deployments have not been exercised in a browser.
- Production and testing URLs cannot serve the local change until separately authorized deployment.

## L. Deployment requirements

1. Independently review the new reporting migration and confirm the prerequisite historical mint totals and Flip audit remediation migrations are present in the target database.
2. Execute staging reconciliation tests before approving application of `202611120001_public_roadmap_supply.sql`. No migration was applied by this task.
3. Keep the existing server-only Supabase URL/service role configuration; no new frontend credentials or dependencies are required.
4. Ensure Netlify supplies its normal CONTEXT value (`production`, `branch-deploy` or `deploy-preview`) so indexing behavior is correct.
5. Measure cold-cache aggregate execution time and verify shared-cache behavior. If aggregation exceeds the reporting budget, design an independently reviewed accounting summary; do not bypass reconciliation.
6. After separately authorized deployment, validate anonymous/direct/refresh and authenticated access on both production and testing URLs, private API protection, live supply reconciliation and real mobile/desktop themes.

No deployment, migration application or data correction is authorized by this report itself.
