# AI EARN comprehensive platform audit

**27 November 2026 · Baseline `main` at `b3fe0ea4f5f248acde050ab3f4f3b7b9bab156cc` plus the existing working-tree changes**

## Executive assessment

**Production readiness is unverified. Hold expansion of financial operations and authenticated hosted testing until the payment review controls and testing data boundary are verified.** The source still permits manual approval without an exact invoice-amount check and manual payout confirmation without binding the transfer to the approved treasury source. Production and testing publicly advertise the same browser Supabase project. Historic evidence also identified shared server credentials. Current function-side configuration, effective migration state and financial records were unavailable for independent comparison.

There are **29 findings**, comprising **0 critical, 4 high, 19 medium and 6 low**. Three low-severity security findings were corrected locally. Two handler changes were verified with synthetic upstream responses and one SQL grant change was verified in an isolated catalog. Financial, functional and performance changes require approval. The four high findings include a confirmed shared browser project and framework advisories whose hosted reachability remains unverified.

## Scope and architecture

Next.js App Router runs server-rendered public pages, a shared client application shell and 92 API route files. Netlify hosts the build and declares nine scheduled handlers. Supabase handles Auth, PostgREST, Storage and SQL accounting. Three repository Edge Functions handle mail delivery, mail events and subscription expiry. Gemini handles chat, Prompt Library and Careers. Solana native USDC is verified through Helius or configured RPC. Jooble and Himalayas supply Careers inventory. Resend and Cloudflare Turnstile handle email and anti-abuse functions. An IndexNow plugin submits published URLs during deployment.

| Surface | Review and evidence |
| --- | --- |
| Auth and access | Email/Google session code, CAPTCHA, bearer verification, staff role/MFA, terms gates, account restrictions, origin checks, feature flags and representative handler tests. Effective hosted Google scopes, Auth rate limits, token revocation, role grants and Storage policies remain open. |
| API and OWASP | Reviewed selected validation, redirects, origin/caching headers, HTML rendering, private document boundaries, third-party requests, administrative actions and abuse controls. Database privileges and cross-user behavior need authorized isolated environment verification. |
| Data and financial flows | 112 migration files and 422 lines matching `SECURITY DEFINER` in 99 migration files. Counts include replacements and comments. All 112 baseline migrations and the audit’s additive migration replayed with synthetic Supabase Auth and Storage schemas. Hosted schema drift remains unverified. See the financial source inventory and test results. |
| Consumer and admin journeys | Chat, rewards, membership, wallet, Careers, prompts, referrals, games, Stake, campaigns, billing, admin and public site coverage are mapped in the feature health register. |
| Infrastructure and costs | Source-level endpoint, polling, provider and schedule inventory with a five-scenario capacity model. Production usage dashboards, query statistics and billing were inaccessible. |
| Privacy and supply chain | Browser auth storage, private CV use, deletion implementation, policy visibility, env boundaries, build plugin and lockfile. No live privacy compliance conclusion. |

The initial status contained 22 modified tracked files and three new migrations for Careers, fraud and Operations Center. The audit used this candidate, an isolated temporary build without workspace dotenv files, synthetic PostgreSQL fixtures, mocked handler/API tests and anonymous public-page observations. The prior [platform security](../AI_EARN_SECURITY_AUDIT.md), [Careers](../aiearn-careers-comprehensive-audit.md), [Diamond Spin](../diamond-spin-financial-audit-2026-11-21.md), [staging](../diamond-flip/staging-availability-report.md) and [Netlify optimization](../netlify-compute-optimization-2026-11-16.md) reports are historical evidence. Their findings were checked against current source where referenced below. No monetary, provider, account, deployment or hosted database mutations were performed. Original tracked changes match the pre-audit diff hash after excluding the four audit changes to tracked code and tests.

## Findings register

Confidence describes the evidence for the stated condition. A source confirmation does not establish a hosted incident.

| ID | Severity | Confidence | Status | Finding and evidence |
| --- | --- | --- | --- | --- |
| FIN-001 | High | Confirmed | Requires approval | Manual subscription review can activate from a linked receipt without comparing amount to the immutable invoice quote. Latest `review_usdc_payment` in `202611010008` and association in `202610300009`. |
| FIN-002 | High | Confirmed | Requires approval | Manual withdrawal completion verifies finalized destination and exact native USDC delta but does not bind the sender to treasury. `isFinalizedManualPayout` in `src/lib/withdrawals/solana.ts`. |
| INFRA-001 | High | Confirmed | Requires approval | Both hosts’ public browser bundles reference the same Supabase project. Distinct sampled script fingerprints confirm different frontend assets. Effective server-side credential scopes, Storage rules and schedules still need control-plane confirmation. |
| DEP-001 | High | Strongly supported | Requires approval | Locked Next.js 14.2.35 is outside LTS and in the listed version ranges of applicable App Router advisories. The registry flags critical upstream advisories. Hosted adapter behavior and individual advisory preconditions remain to be checked. |
| FIN-003 | Medium | Confirmed | Requires approval | Owner resubmission of a payment review upserts by intent and overwrites status, reviewer, review timestamp and admin notes. See the financial and feature reports. |
| PRIV-001 | Medium | Confirmed | Requires approval | Account closure records the reviewed burn but lacks an end-to-end Auth erasure, revocation and personal-data purge workflow. Policy describes partial deletion. |
| PRIV-002 | Medium | Confirmed | Requires approval | Careers extraction sends CV text to Gemini. The application caps input and requests selected output fields, while source input can include personal data outside those fields. Provider retention configuration was unavailable. |
| AUTH-002 | Medium | Confirmed | Requires approval | Promotion mutations verify the super-admin role without requiring an AAL2 session. Paid-plan price publishing requires AAL2. Aligning the promotion workflow requires MFA enrollment and retry UI verification for existing staff. |
| AUTH-001 | Medium | Potential | Requires additional investigation | Username availability bucketing trusts request IP headers. Effective ingress header normalization is required to establish whether the rate-limit identity is trustworthy. |
| BUG-002 | Medium | Strongly supported | Requires approval | Available Jobs depends on staff-maintained, expiring inventory. A successful empty feed can accurately reflect zero available candidates despite working allocation. Production Careers publicly reported zero available vacancies during the observation. |
| REL-001 | Medium | Confirmed | Requires approval | Roadmap HTTP check on an actual local production build fails on expected `Roadmap Notice` copy. This is a release verification failure. Intended copy requires owner review. |
| REL-002 | Medium | Confirmed | Requires additional investigation | Fraud SQL suite stops after baseline operations with `tuple concurrently deleted` in PGlite. Hosted behavior and a native replay of that migration chain remain open. |
| PERF-001 | Medium | Confirmed | Requires approval | Multiple visible-tab polling streams accumulate. Heartbeat and maintenance run on the signed-in shell, while notifications and games add independent timers. |
| PERF-002 | Medium | Confirmed | Requires approval | Careers first allocation and inventory refresh share a transaction advisory lock, serializing that portion across users. |
| PERF-003 | Medium | Confirmed | Requires approval | Chat repeats context and system instructions on provider calls and performs eligibility/reservation/completion operations. Usage and retry rates were unavailable. |
| PERF-004 | Medium | Confirmed | Requires approval | Promotions management fetches unpaginated promotion and mapping lists and filters mappings once per promotion. |
| PERF-005 | Medium | Strongly supported | Requires approval | Diamond Flip pending operations may overlap status, snapshot and history polling. End-to-end production latency attribution requires traces. |
| INFRA-002 | Medium | Confirmed | Requires approval | Fixed scheduler cadence generates 3,553 declared ticks per day per active schedule set, including 2,880 minute-level email and Prediction ticks. Useful recovery work and billed impact require telemetry. |
| DB-001 | Medium | Strongly supported | Requires additional investigation | Public supply combines multiple growing burn and wallet ledgers. Source and historical measurements identify aggregation scaling risk. Current hosted execution plans were unavailable. |
| PRIV-003 | Medium | Confirmed | Requires approval | Browser JavaScript can access stored Supabase session material. No script execution issue or token disclosure was established. A server-session transition would change login, OAuth and cross-tab behavior. |
| SEC-001 | Low | Confirmed | Fixed, hosted verification pending | Super-admin promotion mutations reflected arbitrary upstream database messages. Error allowlist and synthetic regression test added. |
| UX-001 | Low | Confirmed | Requires approval | Campaigns browser width checks hit a desktop alignment assertion after eight mobile light/dark passes. The intended layout and tolerance need owner review. |
| SEC-003 | Low | Confirmed | Fixed, hosted verification pending | Three withdrawal recovery wrappers inherited client execution grants. Their existing service-role authorization guard was already present. An additive migration narrows the ACL and a disposable catalog confirms it. |
| SEC-002 | Low | Confirmed | Fixed, hosted verification pending | The paid-plan settings save endpoint reflected upstream database messages. Known validation messages are preserved and unexpected failures now use a stable code. |
| SEO-001 | Low | Confirmed | Requires approval | Testing pages serve indexable HTML without a noindex directive, with a robots policy that references the production sitemap. Checks confirmed this on public site paths. |
| DEP-002 | Low | Confirmed | Requires approval | Registry flags development lint/glob chains and Next’s nested PostCSS. No user-controlled build input was identified. Review the dependency upgrade as part of the framework release. |
| DEP-003 | Medium | Strongly supported | Requires approval | PDF.js 5.7.284 is in the affected range for PDF scripting. Careers uses text extraction without the viewer scripting manager precondition in reviewed source. Upgrade requires worker and import compatibility checks. |
| DEP-004 | Medium | Strongly supported | Requires approval | Zod 3.25.76 is flagged for constrained collection validation. Chat and Careers parse constrained arrays with application bounds. Practical service impact remains unverified. |
| DEP-005 | Medium | Strongly supported | Requires approval | Solana dependencies include affected bigint-buffer and JSON-library versions. Native bigint bindings were unavailable locally. Hosted binding and untrusted-input reachability need validation. |

## Verification

| Check | Result |
| --- | --- |
| Baseline local files | 102 of 108 passed. Five independent source/harness failures plus one loopback HTTP suite failure. See feature register for details. |
| Security regressions | Promotion and plan handler tests passed using synthetic service errors, known validation messages and successful publish/create responses. Withdrawal RPC migration source contract and actual ACL assertions passed. |
| Isolated schema catalog | All 113 migrations replayed. 202 app relations, 386 routines, 293 security-definer routines, 89 application and stub-schema triggers and 42 policies. Effective hosted schema remains unknown. |
| TypeScript, ESLint and build | TypeScript and ESLint passed. Credential-free local optimized build passed. Generated route sizes are reported in the performance register. |
| Careers isolated SQL | PGlite checked feed, money and deletion accounting. Native PostgreSQL verified 12 concurrent allocation requests, one burn through settlement/replay, and one release when recovery won. |
| Local browser | Careers and Fraud browser fixtures passed. Eight mobile Campaigns fixture variants passed before a layout assertion failed. Knowledge and Stake/Spin failed expected-element waits. Prompt Library failed its landing-content check with the local feature flag off. These runs used synthetic browser data. |
| Anonymous hosted HTTP | Production and testing returned 200 on homepage, Careers, Roadmap, Privacy, Terms, Prompt Library, robots and sitemap. Treasury returned 404 on both, consistent with its intentionally retired page. Testing noindex was absent on the sampled pages. Twelve of thirteen homepage scripts per host were downloaded. The SHA-256 aggregate prefixes were `ba899465ba4b911a` (production) and `0dafae10ed41d056` (testing). Each sample contained one and the same browser Supabase project reference. Exact commits remain unknown. [Production](https://aiearn.chat/) · [Testing](https://testing--aiearnchat.netlify.app/) |
| Registry dependency audit | Online npm audit returned 22 affected dependency entries, including inherited entries: 1 critical, 9 high and 12 moderate. Package severities and platform findings use different evidence. |
| Native PostgreSQL | Eight additional isolated suites passed: campaigns, platform wallet, treasury access, Prediction, Stake/Spin, prompts, Diamond Flip and Free policy. |
| Live monitoring and reconciliation | Netlify usage, billing, job activity, Supabase query statistics, migration history, policies, backups/restore, live provider quotas and on-chain-to-database reconciliation were unavailable. |

## Prioritized remediation roadmap

1. **Immediate security and containment.** Establish the current Netlify/Supabase separation through read-only control-plane evidence before hosting authenticated test activity. Review a supported Next.js candidate with the Netlify adapter, middleware, OAuth, SSR, assets and build checks. Gate release on resolving the relevant vendor advisories.
2. **Financial integrity.** Require staff to compare confirmed amounts and treasury source independently before approval and hold ambiguous cases. Approve quote matching, source binding and a separate audited exceptions workflow. Run cross-feature wallet races and reconcile existing open liabilities without editing their history.
3. **Functional reliability.** Preserve manual review history, confirm desired Roadmap text and fixture assertions, and verify whether provider inventory freshness keeps the feed useful. Resolve the fraud harness failure against native PostgreSQL before relying on it as release evidence.
4. **Performance.** Measure visible-session polling, Careers lock wait, chat token usage and Diamond Flip settlement stages. Prioritize safe read deduplication after approval and keep freshness SLAs explicit.
5. **Infrastructure cost.** Review scheduler useful-work ratios, deployment counts and actual billing. Evaluate cadence changes only against recovery, settlement and delivery guarantees.
6. **Architecture and privacy.** Complete account erasure and revocation, review CV minimization and vendor retention, make history retention explicit, and rehearse database restore and deployment rollback on an isolated project.

## Companion reports

- [Performance and infrastructure optimization register](aiearn-performance-optimization-register.md)
- [Security remediation report](aiearn-security-remediation-report.md)
- [Feature health and bug register](aiearn-feature-health-register.md)
- [API and infrastructure consumption inventory](aiearn-infrastructure-consumption-inventory.md)
- [Financial integrity audit](aiearn-financial-integrity-audit.md)
