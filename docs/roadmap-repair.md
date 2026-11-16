# Roadmap navigation and live supply repair report

> Later user-approved definition update: [Total Supply includes burned diamonds](roadmap-total-supply.md). That update supersedes the public Total Supply formulas and content-preservation claims recorded below; the database accounting invariant remains unchanged.

Date: 12 November 2026. Existing work on `main` was preserved. No push, merge, deployment, live migration, wallet mutation, mint, burn or game-accounting change was performed.

## 1. Files changed in this repair

Modified:

- `src/app/roadmap/page.tsx` — use the topic reader; preserve the diagram, supply dashboard and official footer outside it.
- `src/app/roadmap/roadmap.module.css` — compact, responsive, theme-aware tabs and hidden-panel/focus styles.
- `src/components/roadmap/SupplyDashboard.tsx` — bounded requests, explicit statuses, Retry, zero-safe formatting, refresh scheduling and cleanup.
- `src/app/api/public/roadmap/supply/route.ts` — use the isolated reporting loader; prevent HTTP caching of unavailable responses.
- `tests/roadmap.test.mjs` — update source-boundary checks for the focused refactor.
- `tests/roadmap-http.test.mjs` — verify the six rendered tabs, five hidden panels, public links and non-cacheable failures.
- `docs/roadmap-implementation.md` — link this current repair report above the original implementation report.

Added:

- `src/components/roadmap/RoadmapTopics.tsx` — accessible topic selection and history integration.
- `src/lib/roadmap/topics.ts` — derive the six topics directly from existing article blocks.
- `src/lib/roadmap/supply-client.ts` — validate public payloads and bound the entire fetch/body-read lifecycle.
- `src/lib/roadmap/supply-source.ts` — testable, server-used reporting fetch with sanitized diagnostics.
- `src/lib/roadmap/supply-server.ts` — explicit server-only boundary and shared snapshot cache.
- `scripts/roadmap/diagnose.mjs` — read-only deployed HTTP/RPC/configuration-comparison diagnostics.
- `scripts/roadmap/browser-diagnose.mjs` — fresh anonymous published-page browser diagnosis; blocks write requests.
- `tests/roadmap-repair.test.mjs` — 20 rendering, partitioning, client/API, diagnostic and synthetic accounting cases.
- `tests/roadmap.browser.mjs` — local-only Chromium navigation, theme, viewport, failure and refresh checks.
- `docs/roadmap-repair.md` — this report.

The content module, financial SQL, Settings navigation, authentication middleware and existing financial functions were not changed in this repair. The pre-existing uncommitted roadmap files remain in the working tree.

## 2. New navigation behavior

Six compact tabs select Overview, Diamond Minting, Diamond Utility, Supply & Economics, Roadmap Stages and Future Vision. Overview is the default. Only the selected article panel is visible and exposed in the accessibility tree. The original blocks remain mounted inside hidden panels, with no duplicated disclosures.

Known URL hashes select the corresponding topic. Selection updates history without a full navigation. Hashchange and popstate restore selection on direct links and Back/Forward. Arrow keys, Home, End, Space and Enter work; focus follows keyboard selection. Tabs expose selected state, panel relationships and roving tab stops. Active panels are keyboard focusable. Desktop uses three columns of tabs; small screens use two. The timeline, flexibility caption, statistics and contact links remain outside the topic reader.

## 3. Content preservation

All original approved article blocks are used exactly once and retain their original order within the six topics. Stage development flexibility is included with Roadmap Stages; sustainability, Looking Ahead and Roadmap Notice are in Future Vision. Every approved economic disclosure remains intact.

`src/lib/roadmap/content.ts` is byte-for-byte unchanged. Its SHA-256 before and after repair is:

```
2c5314de1b5c188bc9ecd1eb4b6db46e2731040077afe0ae7e45d487c5125153
```

The automated partition test compares the flattened topic content with the complete original article. The five-stage diagram and its source data were preserved.

## 4. Confirmed diagnosis and boundaries of evidence

Read-only external HTTP/RPC and fresh anonymous Chromium checks produced:

| Target / check | Observed result |
| --- | --- |
| Testing `/roadmap` | HTTP 200 HTML, no login redirect |
| Testing `/api/public/roadmap/supply` | HTTP 503 JSON, `status: unavailable`, four null values |
| Production `/roadmap` | HTTP 200 HTML, but the browser did not find the supply heading |
| Production `/api/public/roadmap/supply` | HTTP 200 **HTML**, not the required JSON API response |
| Configured Supabase `get_public_diamond_totals` | HTTP 200, authoritative minted/burned fields present |
| Configured Supabase `get_public_roadmap_supply` | HTTP 404, PostgREST code `PGRST202` |
| Testing and production public client project configuration | Both matched the locally configured Supabase project |
| Existing testing/production public minted and burned totals | Both matched the configured project's authoritative RPC at diagnostic time |

**Confirmed blocker:** the configured project's roadmap reporting RPC is unavailable in PostgREST's schema cache. The previous endpoint converted that backend error to generic unavailable, with no distinction between missing configuration, a missing RPC, permission errors or reconciliation failures. The pending local migration defines this function, but it has not been applied by this task. `PGRST202` proves the signature cannot be found through PostgREST; it does not independently distinguish absent SQL from a stale schema cache.

Testing's deployed client project and working existing totals strongly support this as its missing-values blocker. Direct access to Netlify's private context-specific environment configuration was not available; do not interpret the public comparisons as direct inspection of those settings. Production's HTML response shows it is not currently serving the expected JSON reporting endpoint; deployment/version mismatch is an inference, not a verified Netlify control-plane state.

**Permanent-loading complaint:** in a fresh anonymous Chromium session, the published testing page requested the endpoint, received 503, exited loading and displayed its unavailable message. It had no page errors. Production did not request this supply endpoint or show the supply heading. Thus permanent loading was not reproduced during diagnosis and cannot honestly be attributed solely to the missing RPC. The original source had no client deadline; a stalled fetch/body could remain pending indefinitely. The repair bounds that path and explicitly rejects HTML deployment fallbacks and malformed responses.

## 5. API/client changes and unchanged database reporting

The API still calls the same service-only `get_public_roadmap_supply` RPC and returns only the four aggregate values, a timestamp and a status. It does not query individual wallets from the browser or substitute the existing two public totals for a complete reconciliation.

Server diagnostics now distinguish missing configuration, RPC lookup failure, permission failure, upstream timeout/unavailability, malformed response and reconciliation failure. Logs contain only fixed codes and optional HTTP status. They never contain service credentials, backend error text, user rows or database URLs.

A server-only module preserves Next's five-minute shared cache and uses a new cache version. Unavailable HTTP responses now have `Cache-Control: no-store`; verified responses retain browser max-age 60 / shared max-age 300. Server snapshots, including failures, can remain cached for five minutes to bound anonymous aggregation. Retry bypasses browser caching but intentionally does not bypass this server-side financial-query budget.

Client behavior:

- Loading ends on success, HTTP failure, malformed JSON, an HTML catch-all response, network error or a 12-second full-request deadline.
- The deadline covers both fetch and body parsing; unmount aborts pending work.
- Unavailable and reconciliation-failure messages are distinct, with enabled Retry after completion.
- Concurrent refresh requests are coalesced. Automatic refresh runs at most every five minutes while visible, pauses network work while hidden, and refreshes a stale page when visible again.
- Valid whole-diamond zero strings render as `0`. Invalid/missing values render dashes, never substitute zero.
- A successful snapshot displays a last-updated timestamp. Client payload validation repeats the public conservation identity before rendering.

No database migration or financial SQL was changed in this repair. The existing pending `supabase/migrations/202611120001_public_roadmap_supply.sql` remains the reviewable reporting object required to populate the four cards.

## 6. Authoritative financial sources

- **Lifetime minted:** existing `get_public_diamond_totals`, with eligible-chat-event precedence over historical paid ledgers and completed Free request fallbacks; referral commission ledger; positive support-compensation administrative adjustments, including approved social tasks issued through that path.
- **Lifetime burned / Total Burned:** that same existing RPC's verified completed withdrawal burns, Predict Number fee-burn records and Diamond Flip ledger burns. Wallet burned counters are not added again.
- **Total Supply:** authoritative lifetime minted minus lifetime burned.
- **Circulating Supply:** sum of immediately available wallet diamonds, accepted only after reconciliation with outstanding supply.
- **Staked / Locked:** wallet reservations plus Flip equity, segregated Flip claimable profits, Flip cooldown withdrawals, settled unclaimed prediction allocations and unclaimed minted referral commissions.

Provider shares are ownership claims, not extra assets. Accepted pool exposure is already in equity. Accepted wagers/prediction stakes/pending redemptions are already in wallet reservations. Cooldown withdrawals and segregated profits have left equity and are counted in their separate backed buckets. Neither their individual records nor positions are counted again. Unissued chat quota reservations and pending fractional referral accrual are excluded from minted whole-diamond supply.

## 7. Reconciliation method

The pending stable SQL statement provides one coherent database snapshot and checks:

```
totalSupply = lifetimeMinted - lifetimeBurned
circulatingSupply = walletAvailable
stakedLocked = walletReserved + flipEquity + flipClaimable
             + flipWithdrawals + unclaimedPrediction + unclaimedReferral
totalSupply = circulatingSupply + stakedLocked
```

It also compares each wallet's reservations with reservation ledger deltas, including orphan rows via a full join, and requires both deep and aggregate Flip reconciliation. The server validates exact integer strings with BigInt, nonnegative quantities and both public identities. Failures expose no values. No clamping or accounting-source replacement was added.

Synthetic fixtures explicitly cover disjoint outstanding assets, ownership/exposure exclusions, released withdrawal reserves, completed redemption burns, unclaimed winnings, all-zero supply and inconsistent values. These are fixture and source-contract tests, not execution of the pending SQL on a database. Actual global conservation and candidate RPC performance remain unverified until an independently reviewed database rollout. Historical administrative corrections or incomplete legacy issuance may still produce an honest reconciliation failure after the RPC becomes available.

## 8. Public API security verification

The roadmap and reporting GET remain anonymous. Existing auth/CSRF behavior and Settings Quick links were preserved. Local HTTP smoke checks rejected anonymous reads of wallet, profile, admin, game, referral and notification APIs with 401/403. Reporting mutation attempts were rejected by existing origin protection. Unit checks confirm the route exports GET only and uses a public field allowlist.

The pending SQL grants execution only to service_role, revokes public/anon/authenticated execution and uses SECURITY DEFINER with an empty search path. It is a read-only reporting function. Existing RLS and financial mutation functions were not modified. Because the reporting RPC is currently unavailable, its live installation/grants cannot be certified until deployment review.

The actual configured service-role credential was checked against all 17 production client chunks in memory and was absent. No credential was printed. Temporary browser diagnostics used fresh anonymous contexts and blocked mutation requests. No real financial test transactions were performed.

## 9. Mobile, theme and accessibility results

Headless Chromium passed the navigation, history, keyboard, visible-panel, theme and overflow checks at 320, 390, 768 and 1280 pixels, in both light and dark themes with reduced motion enabled. Dark preference is restored through the existing cookie/localStorage theme path; no account Settings request is required. No horizontal page overflow or page errors were observed in these checks. Timeline/footer visibility was verified after switching topics. Desktop/light and mobile/dark screenshots were inspected.

Browser tests confirm one visible tab panel, six accessible tabs, selected/focused states and keyboard operation. This is accessibility-tree/keyboard validation, not testing with a human screen-reader user or every mobile browser.

## 10. Executed commands and results

Passed:

- `npm run typecheck`.
- `npm run lint` — existing `ManagementPage.tsx:260` next/image warning remains.
- `npm run build` — roadmap and reporting endpoint included in production route output.
- `node --experimental-strip-types tests/roadmap.test.mjs` — 12/12.
- `node --experimental-strip-types tests/roadmap-repair.test.mjs` — 20/20, including static component rendering, API adapter and synthetic accounting cases.
- `node --experimental-strip-types tests/roadmap-middleware.test.mjs` — exact public routes, stale private bearer rejection and testing noindex checks.
- `node tests/roadmap-http.test.mjs` — loopback production build: public direct/repeat access, theme cookie, invalid bearer, six rendered tabs/five hidden panels, private API rejection, aggregate-only unavailable response and mutation rejection.
- `node tests/roadmap.browser.mjs` with temporary Playwright/Chromium — 15 scenario groups: eight viewport/theme combinations, five failure/retry/zero/timestamp cases, stalled-request deadline/recovery, hidden-tab pause and active-tab refresh throttling.
- `node --env-file=.env.local scripts/roadmap/diagnose.mjs` — read-only live evidence listed above; current reporting data remains unavailable.
- `node scripts/roadmap/browser-diagnose.mjs` with temporary Playwright/Chromium — live anonymous testing error state and production feature absence described above.
- Each with `node --experimental-strip-types tests/<name>.test.mjs`: `public-diamond-totals`, `diamonds-wallet`, `admin-endpoint-auth`, `account-settings`, `request-origin`, `financial-operation-guard`, `diamond-flip-remediation`, `game-terms-access`, `auth-session`. All nine scripts passed.
- Production client credential-absence scan and `git diff --check`.

Browser tooling was installed under `/tmp`; no project dependency/lockfile or system package was changed. Its initial launch lacked three shared libraries. Those packages were downloaded/extracted into `/tmp` and supplied via `LD_LIBRARY_PATH`, after which the browser checks passed. Reproduction environment:

```
LD_LIBRARY_PATH=/tmp/aiearn-roadmap-browser-libs/extracted/usr/lib/x86_64-linux-gnu
PLAYWRIGHT_BROWSERS_PATH=/tmp/aiearn-roadmap-browser/browsers
ROADMAP_BROWSER_MODULE=/tmp/aiearn-roadmap-browser/node_modules/playwright/index.mjs
```

These three variables were supplied to the browser commands. Screenshots are `/tmp/aiearn-roadmap-mobile-dark.png` and `/tmp/aiearn-roadmap-desktop-light.png`; they show **synthetic test values**, not actual supply.

No local PostgreSQL server is available. The candidate reporting SQL has not been executed, and no production reconciliation is claimed. The unrelated Predict Number scheduler failure previously reproduced on clean HEAD remains outside this repair and was not retested here.

## 11. Outstanding rollout requirements

1. Independently review the pending reporting migration and prerequisites, especially historical mint totals and Flip audit reconciliation functions.
2. Test it in an isolated staging database with synthetic lifecycle fixtures. Determine whether the target SQL object is absent, or present but missing from PostgREST's schema cache, before choosing migration application versus schema-cache reload. Do not blindly rerun an existing CREATE FUNCTION.
3. Separately authorize the necessary target-database schema change; this task did not apply it. Verify service-only grants, global reconciliation and execution time. If historical accounts fail reconciliation, investigate separately rather than adjusting financial data to force a match.
4. Separately authorize publishing this code to testing, then production. Production currently does not expose the expected reporting API. Verify Netlify context-specific server configuration directly during rollout; the public comparison checks do not replace that review.
5. Allow up to five minutes for a cached server failure to expire after database availability changes, or clear the relevant deployment cache during the authorized rollout.
6. Re-run anonymous deployed JSON/API, browser navigation, live reconciliation and private-route checks. Only then report actual live supply restoration.

**Current outcome:** navigation and resilient reporting behavior are implemented and locally verified. Actual live diamond figures remain blocked by the unavailable reporting RPC and the production deployment state. They have not been fabricated or presented as verified.
