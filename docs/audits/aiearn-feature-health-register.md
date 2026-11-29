# AI EARN feature health and bug register

**27 November 2026 · Status applies to the verification described**

| Feature | Condition | Evidence and remaining verification |
| --- | --- | --- |
| Homepage, brand, navigation and onboarding CTAs | Partially verified | Production public homepage visible. Local production build and layout source checked. Full device, accessibility and authenticated navigation remain open. |
| Email sign-up, username/email sign-in, confirmation, password reset, Turnstile | Partially verified | Local Auth and CAPTCHA tests passed. Verify real email delivery, links, throttling and recovery on isolated hosted Auth. |
| Google login, onboarding and account linking | Partially verified | Local Google handler/redirect tests passed. Check effective client scopes, callbacks and same-email linking in provider configuration. |
| MFA, session refresh, team roles, user enforcement, maintenance | Partially verified | Local bearer, role, MFA and restrictions checks passed. Staff transitions, revocation and frontend/DB consistency need isolated hosted tests. |
| Dashboard, wallet and activity analytics | Partially verified | Wallet and analytics tests passed. Dashboard display-cache test failed. Current dashboard providers and responsiveness are unverified. |
| Chat and Full Chat | Partially verified | Local provider fixture, idempotency, reward, day rollover and history authorship contract tests passed. Live Gemini stream, retries and quota recovery unavailable. |
| Chat history and legacy import | Partially verified | Source separates authoritative and one-time legacy history and filters display by age. See privacy findings for retention questions. |
| Deposit invoice, Helius and manual review | Functional defects identified | Receipt/finality and Helius retry fixtures passed. FIN-001 and FIN-003 remain in source. |
| Withdrawals and treasury payouts | Requires remediation | Local conversion/guard tests and financial fixtures provide partial coverage. Manual payout source proof remains open. |
| Free, Starter, Basic, Pro, Business, Elite and plan offers | Partially verified | Entitlement, reward and plan-allocation checks passed. Hosted stacked purchases, discounts and expiry need live configuration and isolated finance tests. |
| Referrals and referral settlement | Partially verified | Unit and worker fixture tests passed. Migration contract test failed. Check scheduled settlement and ledger reconciliation on isolated integrated DB. |
| Prompt Library, category, Try Prompt and trending | Partially verified | Local generation/access tests and source review. Live schedule, output moderation/semantic quality and public indexing remain open. |
| Careers landing and registration | Partially verified | Public production landing visible. 360/1280 px synthetic draft and registration checks passed. Hosted settings and active metrics unverified. |
| Careers private profile, PDFs, CV generation/edit/export | Partially verified | Browser fixture and local SQL covered representative PDF/profile paths. Genuine vendor processing, signed URL scope and deletion remain open. |
| Available Jobs, saves and application tracking | Working with known limitations | API fixtures and SQL verify profile independence, no Diamonds or provider calls during browse and recovery after initially empty selection. Actual inventory/provider yield remains open. |
| Personalized Job Discovery and inventory refresh | Partially verified | Jooble/Himalayas fixtures, normalization, fees and SQL settlement checks passed. Geographic-match precision and real eligible inventory need live quota-approved smoke checks. |
| Diamond Flip and its liquidity/history/recovery surfaces | Partially verified | Local game, terms and API checks passed. Netlify/lock/provider latency attribution requires end-to-end traces. |
| Diamond Spin, free-spin promotions and history | Partially verified | Local accounting/terms/config coverage. Hosted promotions, outcome fairness and recovery unverified. |
| Predict Number, winner/claim/history | Partially verified | Fairness, claim-all and notification tests passed locally. Full Supabase recovery and live round scheduling unverified. |
| Game Night and other promotional surfaces | Not verified | Related offer and game UI reviewed via source inventory. Availability, details and full user journeys need hosted confirmation. |
| Universal Stake, claims and unstake | Partially verified | Isolated finance tests and source coverage. Hosted pool solvency, concurrent game exposure and withdrawal approval unverified. |
| Community Tasks, social tasks, Quests and manual rewards | Partially verified | Mocked API and local source coverage. Review owner/moderator workflows and real reward reconciliation on isolated data. |
| Leaderboard, public stats, Treasury and payout consent | Partially verified | Local masking/totals tests passed. Public amounts are observations without ledger reconciliation. The retired `/treasury` route returned 404 on both hosts, consistent with commit `0495dc1`. |
| Notifications, email consent, campaigns, feedback and support | Partially verified | Local fixture tests cover consent/scheduling/notifications. Live provider delivery, replay, state counts and browser completion remain open. |
| Settings, privacy, terms and account deletion | Working with known limitations | Acceptance and account settings tests passed. Closure currently records a reviewed burn with incomplete permanent deletion. |
| Admin Overview, Operations Center, users, team and enforcement | Partially verified | Source reports are read endpoints and local staff fixture checks passed. Effective read-only catalog grants, broad lookup cost and responsive UI remain open. |
| Admin memberships, economics, payments, payouts and promotions | Requires remediation | Staff gate tests passed. Financial control findings remain. Promotion error-sanitization checks passed locally. |
| Admin Careers, games, Stake, prompts, tasks, rewards, Knowledge and fraud | Partially verified | Handler fixtures and source checks. Fraud SQL had a partial execution, and hosted access/persistence need confirmation. |
| Roadmap, Privacy, Terms, sitemap and robots | Functional defects identified | Roadmap HTTP contract fails locally. Production and testing Privacy/Terms returned HTTP 200. Testing had no noindex on sampled pages and served a production-referencing robots/sitemap policy. Full redirects and indexing state remain unverified. |

## Bug records

### UX-001 · Campaigns layout check fails after mobile coverage

Run the synthetic Campaigns browser suite on the local build. The first eight cases at 320, 375, 390 and 430 px pass in both themes, including landing order, creation and no horizontal overflow. The wider layout run fails the assertion that the heading and action start within 12 px vertically. Verify the expected alignment and browser styles at the target viewport before changing page styling or updating the test.

### Remaining browser verification

Careers passed registration/draft testing at 360 and 1280 px. Fraud review, dismissal and outage UI passed for two staff roles at 390 and 1280 px. Knowledge timed out on the admin heading. Stake/Spin reached the expected total-liquidity assertion and timed out. Prompt Library's landing assertion requires the feature enabled in the local build. These failures leave the corresponding flows partially verified. Hosted behavior requires an isolated deployment and actual configuration.

### SEO-001 · Testing pages eligible for indexing

Read the testing homepage, Careers, Roadmap, Privacy, Terms and Prompt Library anonymously. Each returned 200 without a robots noindex meta directive or `X-Robots-Tag`. Its robots response did not disallow all and pointed to the production sitemap. Repository handling depends on Netlify context and covers only selected paths in middleware. Check current context propagation and apply approved alias-wide indexing directives. Use a deployment identity and page-header check to verify rollout. [Testing](https://testing--aiearnchat.netlify.app/)

### FIN-003 / BUG-001 · Manual review loses decision metadata

Inspect the normal owner resubmission in `src/app/api/payments/[paymentIntentId]/manual-review/route.ts`. Writing another review submission for an existing intent invokes PostgREST merge on `payment_intent_id`, sets status to pending, and assigns null reviewer/time/notes. The earlier intent read validates ownership and does not check current submission status. This is a code-confirmed persistence behavior. Confirm the allowed state transitions in an isolated synthetic fixture, then restore reviewer history using an append-only attempt or conditional update under the same transaction. Keep review metadata distinct from a seller's new evidence.

### BUG-002 · Empty list can persist due to supply

Public Careers showed zero available vacancies and zero free job views in the anonymous page observation. Local SQL exercises inventory insertion after an empty selection and verifies recovery with the working-tree migration. It does not create vacancies where all inventory is expired, providers are unavailable or coverage is ineligible. Confirm candidate freshness and provider quota/eligibility before changing allocation rules. Inspect two consecutive authorized refresh windows on isolated data, compare accepted and filtered counts, and review staff scheduling. [Production Careers](https://aiearn.chat/careers)

### REL-001 · Roadmap and local baseline failures

Use the production build locally and run `node tests/roadmap-http.test.mjs`. It reaches a 200 HTML response for `/roadmap` and fails at the expected `Roadmap Notice` string. Review desired copy and assertions before changing either. The baseline also fails `dashboard-display-cache.test.mjs`, `homepage-seo.test.mjs`, `referral-claims-migration.test.mjs`, `roadmap.test.mjs` and `treasury-security-api.test.mjs`. The first four fail assertions. Treasury's test alias loader cannot resolve `@/lib/fraud/automatic`. These are baseline release-test defects. Their existence alone does not establish five application defects.

### REL-002 · Fraud fixture run stops midway

Run `test:fraud-db` with the installed PGlite library path. Prior migrations and baseline chat/subscription/deposit/referral/tasks/gaming/withdrawal fixtures run until a `tuple concurrently deleted` error. The runner does not complete its comparisons after fraud installation. Re-run with native PostgreSQL and migrate in independent transactions to diagnose fixture versus actual migration behavior before releasing.
