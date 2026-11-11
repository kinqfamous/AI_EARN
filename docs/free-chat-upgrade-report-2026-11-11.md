# Free Chat limit upgrade prompt — implementation report

Date: 11 November 2026. Status: implemented locally for administrator review. No deployment performed.

## A. Summary

Added a reusable, responsive Free-only subscription prompt to Home Chat and Full Chat. It distinguishes daily reward-chat exhaustion from rolling 30-day Free reward-cap exhaustion, uses the active backend policy values, and opens the existing subscription comparison section without initiating a purchase.

The prompt appears only for a restored authenticated session with successfully refreshed, account-matched entitlement evidence and no active paid subscription. Loading, failed, missing, incomplete, expired or previous-account entitlement evidence cannot trigger it. It is rendered as transient UI rather than appended to conversation records.

## B. Files and functions changed

| File | Feature changes |
| --- | --- |
| `src/components/FreeChatUpgradePrompt.tsx` | New `FreeChatUpgradePrompt` with `home` and `full` variants, daily/rolling copy, actual usage, existing yellow button classes, diamond/arrow icons and client navigation callback. |
| `src/lib/subscriptions/free-chat-upgrade.ts` | New presentation selector `getFreeChatUpgrade`, typed load evidence, and `entitlementValidUntil` for expiring UI evidence at server deadlines. This module does not calculate rewards, allocate buckets or authorize financial operations. |
| `src/components/App.tsx` | `App` tracks authenticated identity and entitlement request status; `refreshDiamondBalance` scopes/coalesces requests per identity, rejects previous-account results, and queues a fresh follow-up when an entitlement-change event occurs during an existing request. `Dashboard` inserts the Home variant below the existing message preview. `Chat` replaces the old unrestricted upgrade notice with the shared Free-only variant. `Deposit` emits the existing wallet refresh event when payment status becomes approved. Existing deadline/focus/visibility refreshes also invalidate promotional evidence and account for subscription expiry. |
| `src/hooks/useDailyChat.ts` | Optional `onEligibilityChanged` callback requests an authoritative refresh after daily-limit, rolling-cap, reward-capacity or day-change rejection. Chat request, allocation and persistence behavior are unchanged. |
| `src/app/globals.css` | Compact bordered card, yellow accent, Home maximum width of 560px, Full maximum width of 680px, 44px minimum action target, mobile wrapping and existing light/dark color variables. |
| `package.json` | Adds `npm run test:free-chat-upgrade`. No dependency or lockfile changes. |
| `tests/free-chat-upgrade.test.mjs` | Focused presentation, subscription exclusion, legacy/current contract, freshness, policy-transition and actual component-render tests. |
| `tests/free-chat-upgrade.browser.mjs` | Rendered-browser integration, lifecycle, responsive theme, navigation, persistence and scrolling tests. All services and application APIs are mocked; only loopback frontend origins are allowed. |
| `docs/free-chat-upgrade-evidence-2026-11-11/` | Test/build evidence and eight card screenshots. |

**APIs and database:** no changes to `/api/diamonds`, `/api/chat`, RPCs, SQL migrations or RLS. Existing authentication remediation edits from the preceding task remain in the workspace; this report describes only the upgrade-prompt feature.

## C. Authoritative eligibility logic

The existing flow is `App.refreshDiamondBalance` → authenticated, uncached `GET /api/diamonds` → `get_authoritative_chat_entitlements`. The server response already contains enough information to distinguish the requested conditions, so no read-only API extension was necessary.

The UI requires all three Free-only signals from the response: `activeSubscriptionCount === 0`, an empty `activeSubscriptions` array, and `isFreeFallback === true`. It also requires a current authenticated user ID matching the successful entitlement snapshot. It does not decide that a paid subscription has expired from the browser clock: expiry schedules a backend refresh, and only the refreshed active-subscription response can make the account eligible for the Free-only prompt.

For the active allocation policy, `remainingRewardSlots` must be exactly zero. `freeRollingCapReached === true` selects the rolling-cap message, even if the daily allowance is also exhausted. Otherwise the daily message requires an explicit false rolling-cap flag and authoritative `dailyChats >= freeDailyChatLimit`. The Home/Full usage text is the backend counter and backend limit, without hardcoded 7/10 values or clamping.

For the supported pre-activation response, the existing RPC returns a Free `eligibleDiamondsPerChat` rate computed by the backend from the remaining rolling capacity. Zero identifies rolling-cap exhaustion; a positive rate together with `dailyChats >= dailyChatLimit` identifies daily exhaustion. The frontend interprets these fields without reconstructing bucket allocation or calculating rewards. Missing or ambiguous evidence remains hidden.

Snapshot evidence expires at the earliest existing server deadline: UTC reward midnight, upcoming policy activation, next Free eligibility, reservation expiry, or active subscription expiry. A valid server timestamp is required for usable evidence. Refresh starts, hidden tabs and errors clear the promotion immediately; successful authoritative responses restore it when appropriate. The existing single deadline timer and refresh events are reused. No entitlement polling loop or extra RPC was added. Concurrent refresh events coalesce into a pending follow-up rather than losing a change that occurred while an older request was in flight.

## D. Home Chat

The compact card sits below the latest-message preview, preserving the existing latest-two-message behavior. Daily exhaustion displays **Daily Free Limit Reached**, the requested description, real usage such as **Free reward chats: 7 / 7**, and **View Subscription Plans**. The footer “Or wait until your Free reward chats reset.” appears only for confirmed daily exhaustion.

Rolling exhaustion displays **Free Reward Limit Reached** and the requested rolling 30-day explanation. It does not promise rewards at midnight, display the daily-reset footer, or invent the next eligibility time. Existing nonpromotional platform notices are preserved.

## E. Full Chat

The inline variant sits at the bottom of the conversation with **You've Reached Your Free Chat Limit** and **Explore Paid Plans**, or the rolling-cap variant when appropriate. It is one declaratively rendered component. Rerenders, refreshes and rejected attempts cannot append additional promotional messages or store one in chat history.

Existing conversation messages and scroll effects are preserved. Entitlement changes do not trigger a new scroll effect, so a reader who has scrolled to earlier messages stays there. The previous generic daily upgrade CTA, which could also show to exhausted paid subscribers, is removed. A nonpromotional capacity notice remains available when appropriate; it makes no midnight reward promise.

## F. Subscription navigation and synchronization

Both action buttons call the existing `goto('/premium')` navigation function, backed by Next.js `router.push`. `/premium` is the existing membership comparison section. Neither button calls payment APIs, creates a new route, reloads the document or starts a purchase.

Synchronization uses existing paths: initial load/navigation, confirmed chat completion, quota rejection, window focus, visibility return, `diamond-wallet-changed`, approved payment status, and the server deadline timer. Policy transitions display whatever limit the refreshed backend returns. There is no frontend activation or rescheduling of a policy. Changes made externally on another device are reflected on the next existing refresh event; no subscription polling service was added.

## G. Executed tests and results

- **17 focused tests passed**, executed directly with `node --experimental-strip-types tests/free-chat-upgrade.test.mjs`; the new `npm run test:free-chat-upgrade` command also passed.
- **11 regression files passed**: reward display, Free reward policy, subscription allocation, wallet, chat history authorship, chat auth failure, chat behavior, chat client, CAPTCHA, auth flow and auth session.
- **38 Chromium browser scenarios passed** against the final optimized production build; the same suite also passed in development. Final results are saved in `browser.log`. All authentication, entitlement, chat, payment and remote services are mocked. No live user accounts, balances, purchases or AI generation were touched.
- `npm run typecheck` passed.
- `npm run lint` passed with the pre-existing image optimization warning at `src/components/admin/ManagementPage.tsx:260`.
- `npm run build` passed, including type/lint checks and static page generation.
- `git diff --check` passed. A scoped diff confirmed the original reward calculations, reward-policy configuration, plan definitions, chat/diamonds API implementations and SQL migrations remain unchanged.

| Requested coverage | Actual exercised behavior |
| --- | --- |
| Free user with available chats | Hidden in unit and both rendered chat surfaces. |
| Exhausted daily Free chats | Visible with backend usage/limit on Home and Full Chat. |
| Rolling cap | Correct rolling text; daily footer/midnight promise absent. |
| Starter, Basic, Pro, Business, Elite | Each tier excluded in both surfaces with its Free bucket exhausted. |
| Three paid subscriptions | Excluded in both surfaces. |
| Logged out | No prompt and no wallet entitlement request. |
| Entitlements loading | No prompt while the request is held. |
| Entitlement request fails or returns null | Old promotion removed; no misleading fallback card. |
| Last eligible reply completes | Mocked successful stream triggers authoritative refresh; one card appears and existing input remains disabled at exhaustion. |
| Eligibility resets | Refreshed available capacity removes the card. |
| User upgrades | Paid authoritative response removes the card; navigation remains authenticated and client-side. |
| Subscription expires | Server expiry deadline triggers revalidation; Free eligibility is displayed only after backend response. |
| Scheduled halving | Simulated server deadline/response changes usage display from 10/10 to 7/7; no real policy is modified. |
| Existing subscription section | Both CTAs open `/premium`; document marker survives, and no payment POST occurs. |
| No duplicate cards/history entries | Repeated refreshes retain one card; persisted message JSON contains no promotional content. |
| Mobile/desktop, light/dark | Both surfaces tested at 360px touch and 1280px desktop in each theme; no horizontal overflow, valid theme colors and minimum 44px action height. Mobile actions successfully tapped. |
| UTC midnight/tab return/page reload | Server-relative reset timer, hidden-tab invalidation, authoritative paid-status refresh and reload revalidation exercised. |
| In-flight entitlement race | A change during a held response queues a fresh follow-up and installs the updated result. |
| Quota rejection | Backend rejection triggers refreshed eligibility without changing rejection semantics. |
| Scroll/history preservation | A 40-message Full Chat retains all messages and scroll position when the card appears. |

One initial browser assertion ran before the final entitlement refresh had finished, while the card was correctly hidden during loading. The harness was corrected to wait for the authoritative render before asserting uniqueness; the suite then passed. Tests do not claim real Supabase, SMTP, payment or device-browser integration.

Evidence: [focused tests](free-chat-upgrade-evidence-2026-11-11/unit.log), [regressions](free-chat-upgrade-evidence-2026-11-11/regression.log), [browser results](free-chat-upgrade-evidence-2026-11-11/browser.log), [typecheck](free-chat-upgrade-evidence-2026-11-11/typecheck.log), [lint](free-chat-upgrade-evidence-2026-11-11/lint.log), [production build](free-chat-upgrade-evidence-2026-11-11/build.log). Screenshots are under `free-chat-upgrade-evidence-2026-11-11/screenshots/`.

To reproduce browser checks, run the app on loopback port 3107 (or supply `AUTH_TEST_ORIGIN`) and run `node tests/free-chat-upgrade.browser.mjs` with an installed Playwright module via `AUTH_BROWSER_MODULE` and browser binaries via `PLAYWRIGHT_BROWSERS_PATH`. The existing isolated tooling in `/tmp` was reused; no application test dependency was added. `UPGRADE_SCREENSHOT_DIR` optionally saves card screenshots. The browser suite blocks remote services and mocks app APIs, and must not be used as proof of live billing or reward integration.

## H. Financial safety

No changes to reward amounts, bucket allocation, subscription prices, plan economics, referral calculations, wallet balances, withdrawals, minting/burning, RLS or server chat eligibility enforcement. No scheduled policy, halving date or activation state was modified. In particular, the Free Plan Halving configuration of **7 chats, 7 diamonds and a 210-diamond rolling cap** remains unchanged.

The frontend still respects the existing exhausted-chat submission block. Backend enforcement remains authoritative, and presentation state never becomes financial authorization. The only payment-related change is a frontend notification to reuse the existing read-only wallet/entitlement refresh after an approved status.

## I. Deployment readiness

Ready for staging and administrator review; the final production build and all 38 optimized-build browser scenarios passed. Review the Home/Full screenshots and perform a staging smoke test with an isolated Free account and an active paid account, including an approved subscription refresh and real mobile browsers. These live acceptance checks were not performed against existing user accounts.

No new migration, RLS change, dashboard configuration, environment variable or dependency is required for this feature when the existing authoritative entitlement API is functioning. If that API fails or lacks the necessary current contract fields, the prompt stays hidden.

**No automatic deployment. Production deployment requires administrator approval.**
