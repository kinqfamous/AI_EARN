# Earn More loading optimization

Audit date: 2026-11-16. Local changes only; no push, merge, deployment, or remote migration application. Existing uncommitted campaign, treasury, and other work was preserved.

## Root cause and API findings

`EarnMorePage` originally returned its activity loader until both `/api/earn-more` and `/api/social-tasks` completed. Only then did it mount the official and community `CampaignCards`. Those two requests were concurrent with each other, but sequential behind the slower parent request. Each card component used an independent fetch effect without in-flight deduplication, a return-navigation cache, or a client deadline. A successful empty official list also had no explicit empty message. Parent errors could replace the entire landing page.

The optimization mounts listing components immediately, allowing all four independent reads to start together. Games rendering, access buttons, routes, polling cadence, and financial behavior were preserved. Social-task errors and campaign errors now remain in their respective sections.

The existing server GET verifies the authenticated session, checks institutional identity isolation, then calls the service-only `earning_snapshot` RPC. This authentication ordering is intentional and was preserved. The snapshot limits pages to 25 campaigns and performs related reads for requirements, participation, progress, submissions, entitlements, funding and reservation counts. Source inspection found existing discovery, creator, participation-owner, entitlement-owner and requirement indexes. No evidence justified changing SQL or indexes in this UI optimization. Actual authenticated query plans and query latency were not measured.

## Changes

| File | Change in this task |
| --- | --- |
| `src/components/EarnMorePage.tsx` | Remove the parent mounting gate; add social-task skeleton and local Retry; bound the landing social read; keep content visible on section failure. |
| `src/components/campaigns/CampaignCards.tsx` | Use shared listing hook; render skeletons, explicit empty states and Retry; mask cached status, rewards, availability, audience and progress while revalidating or failed. |
| `src/components/campaigns/useCampaignListing.ts` | Session- and page-scoped cache integration, race protection, manual retry and visibility-driven revalidation. |
| `src/components/campaigns/listing-cache.ts` | Bounded memory-only snapshot cache with shared in-flight promises and failure cleanup. |
| `src/components/campaigns/TaskSkeleton.tsx` | Accessible neutral card placeholders with no fabricated campaign content. |
| `src/components/campaigns/client.ts` | 15-second GET deadline; bind listing fetches to the token associated with their cache key. Mutation behavior unchanged. |
| `src/app/globals.css` | Theme-aware skeletons, reduced-motion support, matching minimum card heights, and single-column task cards at widths up to 420px. Games selectors unchanged. |
| `tests/helpers/campaign-browser.mjs` | Extract existing loopback fixtures for reuse. |
| `tests/campaigns.browser.mjs` | Import the extracted fixtures; existing assertions retained. |
| `tests/earn-more-loading.browser.mjs` | Loading, concurrent reads, deduplication, cached return, stale-value masking, errors, malformed responses, timeout, Retry, visibility and viewport checks. |
| `tests/earn-more-listing-cache.test.mjs` | Cache deduplication, isolation, replacement, expiration, bounded retention and error recovery. |
| `docs/earn-more-loading-evidence/` | Controlled timing JSON and loading/loaded screenshots. |

## Measured before and after

The measurements use local Chromium against the development server, with a controlled 1,200 ms social response delay and 600 ms campaign response delay. The baseline reproduces the original parent mounting gate and direct listing fetch effects. These are browser end-to-end observations, measured from the first landing API request; they are not deployed latency improvements or database benchmarks. Development rendering/screenshot/test overhead is included.

| Metric | Before, 1280px light | After, 1280px light |
| --- | ---: | ---: |
| Campaign GETs per initial mount in development Strict Mode | 4 | 2 |
| Campaign request start | 1,209 ms | 1 ms |
| Quest link visible | 2,304 ms | 911 ms |
| Saved cards visible after return navigation | No listing cache | 53 ms |

Across all eight viewport/theme combinations, improved campaign starts were 1–3 ms, quest links appeared at 869–911 ms, and saved return cards appeared at 48–59 ms. Each initial mount made exactly two campaign GETs, one per section. A section Retry issued exactly one additional GET. Visibility-triggered revalidation issued one GET per stale section; another fresh visibility event issued none.

A normal production mount originally needed two campaign GETs and still needs two; the request-count reduction above is specifically the development Strict Mode duplication. Revalidation deliberately keeps two reads on a return visit so saved availability is never treated as current. The improvement is earlier concurrency, request sharing and immediate saved content, rather than skipping required revalidation.

At 320px and 390px, skeleton and loaded community fixture cards both measured 252px high. At 768px and 1280px, both measured 304px. No horizontal overflow occurred in light or dark mode. Long real descriptions or different numbers of results may still grow the page; content is not truncated or fabricated to force an artificial fixed height.

Raw observations: [before](earn-more-loading-evidence/before.json), [after](earn-more-loading-evidence/after.json). Screenshots in that directory show loading and loaded pages at each tested width/theme.

## Cache and retry behavior

Snapshots are retained in JavaScript memory for five minutes, and older inactive entries are trimmed when additional pages are loaded (an eight-entry target; active requests remain deduplicated). Keys include the session access token, official/community kind and page. Data is not written to local storage or shared between sessions. Reloading the browser clears it. Returning within the same session renders saved titles/descriptions immediately and always revalidates; there is no blank campaign skeleton when a saved snapshot exists.

Saved listings show a refresh/unverified notice. Availability, reward values, eligibility/audience, reservation counts, earned reward counts and deadlines are hidden until a successful response. Links remain navigation into freshly fetched task details; participation and all financial actions continue using existing server checks. A successful empty response replaces old cards rather than retaining them.

A failed or malformed response, or the 15-second read deadline, releases the in-flight request and clears loading. A compact section error exposes Retry. Retry requests only the affected listing, disables itself during loading, and reuses any active matching request. Existing saved content remains explicitly unverified after a failure.

There is no new campaign polling. A hidden mount waits until visible; returning to a visible tab revalidates snapshots at least 60 seconds old. Visibility events while hidden do not fetch. Existing local campaign clocks skip updates while hidden. Existing game refresh behavior was retained.

## Live environment and migration compatibility

Read-only checks found matching local and linked migration histories through `202611130005`. Required campaign migrations `202611130001`–`202611130003`, platform wallet migration `202611130004`, and treasury identity migration `202611130005` are recorded remotely. The configured local Supabase project matches the linked project. Its PostgREST schema exposes the service-role `earning_snapshot` RPC with `p_actor`, `p_scope`, `p_id`, `p_page`, `p_kind`, and `p_filter`, and includes `platform_wallet_is_treasury`. This confirms the inspected database's listing API contract is compatible with the current source.

Anonymous Netlify requests returned HTTP 401, as expected for protected APIs: official listing 2.646 seconds including headers/body; community listing 0.692 seconds. These are individual observations including network/cold-start effects, not database benchmarks. Anonymous browser inspection of `/earn-more` returned the page in 1.228 seconds to headers, then saw `/api/earn-more` return 401 in 378 ms and `/api/social-tasks` return 401 in 523 ms. No campaign request was mounted in that unauthenticated browser session. These findings do not establish an authenticated campaign API failure.

Netlify's actual Supabase environment configuration and authenticated user experience still require staging verification. No real account session, MFA, user records, or financial action was used in this audit.

## Validation and remaining limits

- Typecheck: passed.
- Lint: passed, with the existing `ManagementPage.tsx:261` `<img>` warning.
- Production build: passed on the final source; see `earn-more-loading-evidence/build.log`.
- Campaign validation/API tests: passed.
- Social-task tests: passed.
- Treasury security API tests: passed.
- Listing cache tests: passed.
- Existing campaign browser suite: passed at 320, 390, 768 and 1280px in light/dark mode, including creation/quote confirmation, detail participation/claim fixtures, admin views and MFA challenge fixtures. All requests were loopback fixtures; no real financial actions occurred.
- New loading browser suite: covers the same widths/themes, request overlap and counts, saved navigation, stale masking, Retry, hidden/visible behavior, cold 503, malformed JSON shape and an actual client timeout.
- Existing `earn-more-notifications.test.mjs`: 3 assertions/tests pass and one fails on its previously documented brittle source slice. It predates this work; notification/game behavior was not changed to satisfy that assertion.
- Disposable database suite: unable to run; the expected PostgreSQL server/socket is unavailable, and `initdb`/`pg_ctl` binaries are absent. No SQL changed in this task. Migration-history/schema checks were read-only against the linked project.

Remaining release checks: authenticated signed-session Netlify timing and Supabase query plans if latency persists; verify Netlify points at the inspected linked database; run the database suite in its supported disposable environment; resolve the pre-existing notification-test failure. Production rollout remains a separate user-controlled action.

## Reproduce

```sh
npm run typecheck
npm run lint
npm run build
npm run test:campaigns
npm run test:social-tasks
npm run test:treasury-security
node --experimental-strip-types --test tests/earn-more-listing-cache.test.mjs
# Start the app on loopback port 3107 in another terminal, then:
CAMPAIGNS_BROWSER_MODULE=/path/to/playwright/index.mjs npm run test:campaigns-browser
CAMPAIGNS_BROWSER_MODULE=/path/to/playwright/index.mjs node tests/earn-more-loading.browser.mjs
```

The environment used Playwright installed under `/tmp/earn-more-browser` and downloaded missing Chromium shared libraries extracted under `/tmp/earn-browser-libs`, without adding repository dependencies or changing system packages.
