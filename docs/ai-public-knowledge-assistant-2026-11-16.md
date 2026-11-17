# AI EARN public knowledge assistant — local implementation report

Date: 2026-11-16 (Africa/Lagos). All implementation is local. No commit, push, merge, deployment, remote migration, financial transaction, or production configuration change was performed. The working tree was clean at the initial audit; existing repository documentation and financial code were preserved.

## 1. Executive summary

Added a public-only Supabase knowledge surface, deterministic topic routing, bounded Gemini reference context, current public plan/withdrawal projections, and a primary-admin AI Knowledge editor at `/admin/knowledge`. Existing Gemini configuration, streaming chat interface, reservation/completion/release lifecycle, financial calculations and accounting are retained. Thirteen reviewed public articles cover the requested topics without historical numeric plan assumptions.

Local checks passed: TypeScript, ESLint (one existing image warning), production build, **374 tests**, **8 PostgreSQL permission/publication checks**, and **8 browser checks**. This is a local implementation suitable for review and staging validation; deployed Supabase permissions, actual Gemini answer quality, and production cost changes remain unverified.

## 2. Mandatory audit: existing architecture

| Area | Inspected implementation and findings |
| --- | --- |
| Model/provider | `src/app/api/chat/route.ts`, `src/lib/chat/gemini-fetch.ts`, package manifest: `@google/genai` remains installed at the existing dependency range. `GEMINI_MODEL` is validated and defaults to `gemini-2.5-flash-lite`. No model change. |
| Request lifecycle | `/api/chat` verifies the signed, email-confirmed session, treasury/account restrictions, maintenance, provider configuration, JSON size/schema and UTC day. It reserves via `reserve_eligible_chat_request`, saves the pending user message, invokes `generateContentStream`, then completes the reward and saves the final chat. Existing provider retries remain bounded by the existing fetch wrapper. |
| Prompt/history | One system instruction, latest 16 messages, 12,000 conversation characters, 3,000 user-message characters, 8,000 output characters, 768 output-token limit. Current conversation context is client supplied and validated; its content is not authorization. History persistence, ownership constraints, daily UTC boundaries and client selectors remain unchanged. |
| Reward eligibility | `202610300011_authoritative_chat_diamond_minting.sql`, `202610310003_chat_reservation_single_flight_fix.sql`, `202611010008_subscription_reward_policy.sql`, `202611110002_configurable_free_reward_policy.sql`, `202611110005_released_reward_capacity.sql`: reservation precedes model work, includes caps/active membership eligibility, and uses user locks and unique request IDs. Completed requests are idempotent; stale reservations expire after two minutes. |
| Bucket selection | Existing Free and active paid policies and allocations select eligible buckets by midpoint scheduling, caps and exact budget distribution; subscription expiry and released capacity are authoritative. `src/lib/subscriptions/reward-allocation.ts` mirrors scheduling for regression coverage. None of these files or financial functions was edited. |
| Minting/referrals | Existing completion functions alone credit eligible chat diamonds and record minting/accounting. `202611110004_referral_settlement_sources.sql` settles eligible referral sources at one tenth with carry handling. Community campaign funding and payout routines redistribute funded diamonds. No settlement or supply function was changed. |
| Settings/public APIs | `/api/plans` already resolves public prices, enabled plans, current policy activation, shared Free totals, caps, referral limits and public promotions. `/api/public/platform-info` explicitly projects public withdrawal and platform data. `/api/withdrawals` uses an authenticated dashboard and server-side operational availability checks. These private dashboard records are not retrieved for knowledge. |
| Admin/RLS | `src/lib/admin/auth.ts`, `permissions.ts`, RBAC/MFA migrations: verified staff role plus configured primary email at the API boundary, restricted-account checks, database primary role and JWT MFA checks. The primary staff role is unique. Existing tables already use Supabase/PostgreSQL migrations and RLS. |
| Navigation/features | `src/lib/config.ts`, `App.tsx`, Earn More/campaign components: actual routes are `/chat`, `/premium`, `/deposit`, `/withdraw`, `/rewards`, `/referrals`, `/earn-more`, `/earn-more/predict-number`, `/earn-more/my-predictions`, `/earn-more/diamond-flip`, `/earn-more/diamond-flip/liquidity`, `/settings`, `/roadmap`. Published campaign state, terms, eligibility and game server flags control availability; existence of a route is not proof that participation is enabled. |
| Limits/cache | Existing chat quota/reservation protections, request validation, middleware mutation-origin protections, authentication/CAPTCHA flows and provider retry limits remain in place. Public settings handlers use `no-store`; client read coalescing and existing refresh logic remain intact. No polling or schedules were added. |
| Environments | Inspected `.env.example`, `netlify.toml`, middleware and game server configuration. Environment names include public Supabase URL/key, server service role, Gemini key/model, primary admin email, trusted mutation origins, app URL, and payment/prediction/flip feature flags. Existing Netlify site settings and adapter manage the build. No `.env.local` values were printed or changed; no production/staging runtime configuration was assumed verified. |

## 3. Knowledge architecture and retrieval

The model never reads source files, internal docs or arbitrary relations. `routeKnowledge` maps the latest message to at most two fixed public categories and uses the last four preceding messages for ambiguous followups. Clear general questions such as photosynthesis, birthday writing or JavaScript skip retrieval. A concise Earn More question routes to one overview reference. This is an indexed category lookup, deliberately smaller than a full-text/vector pipeline for the initial thirteen-entry corpus; no embedding, classifier model or paid search exists.

Inside the already-authorized chat flow, after reservation and pending-history persistence, `knowledgeForChat` calls the fixed `public_ai_knowledge` RPC using the public Supabase key. Only title, approved summary, official/app source link and public version metadata are available. Full article content, editorial keywords, actor metadata, drafts and archives are never returned to Gemini.

At most two whole references enter the prompt, with a hard **3,200-character** aggregate knowledge-context budget. Complete reference/settings blocks are included or omitted; financial numbers are not truncated halfway through a rule. Public-reference instructions explicitly classify article text as data and deny financial or administrative authority. Missing or failed retrieval supplies an explicit uncertainty instruction; it does not restart the chat, repeat a reward call or block successful existing settlement.

A process cache holds at most 64 topic combinations. Every routed lookup checks a database revision; an unchanged revision returns only a cache-validation response. Publishing, revising, drafting or archiving atomically updates the projection and revision. The next request on every application instance checks this value, so routine changes need neither deployment nor server restart. Database hits still occur on cache hits; response transfer and article retrieval are reduced.

Knowledge and dynamic public lookups share a **two-second abort deadline**. The existing public plan handler now accepts a request signal and propagates it to its existing database reads; its public calculations and output are unchanged. Normal calls retain existing database deadlines.

## 4. Migration

Created `supabase/migrations/202611160003_public_ai_knowledge.sql`, after the existing `202611160002` migration. It installs:

- `ai_knowledge_entries`: protected editorial rows, status, summary/content, sources, keywords, timestamps, versions and actor metadata.
- `ai_knowledge_public`: dedicated published summary projection with a category index.
- `ai_knowledge_revision`: cache coherence counter.
- `ai_knowledge_history`: append-only snapshots through the publication trigger; no browser write grants.
- `admin_save_ai_knowledge`: primary-admin, unexpired authenticated JWT and MFA gate, explicit public confirmation, optimistic version checks, immutable slug and atomic save/publication.
- `ai_knowledge_sensitive` and the publication trigger: independent database publication checks, projection updates and history.
- `public_ai_knowledge`: fixed category/summary lookup with revision validation; no SQL/filter/table-name input.
- `public_ai_withdrawal_settings`: exactly five existing public numeric settings, with no account identifiers, addresses, credentials or admin settings wholesale.

RLS is enabled on all four tables. Browser roles have SELECT only on the published projection and execute only on narrow permitted RPCs. The application service role can read editorial rows for the existing server-authorized management API, but cannot use the knowledge save RPC as a service-role bypass. Retrieval does not use service-role credentials. Dynamic plans reuse the existing server-side public projection and allowlist only its public numeric fields into context.

## 5. Files changed or created

| Files | Purpose |
| --- | --- |
| `src/lib/knowledge/core.ts`, `server.ts` | Deterministic routing, publication heuristics, shared preview, context limits, public retrieval, cache and live projections. |
| `src/app/api/chat/route.ts` | One pre-generation lookup, bounded prompt addition, sanitized cost/timing telemetry and strengthened assistant identity/security instruction. |
| `src/app/api/plans/route.ts` | Existing public calculation reused with request-signal propagation; output/calculation preserved. |
| `src/app/api/admin/knowledge/route.ts` | Primary-only no-store read/history API and MFA-gated validated saves through the signed-session database RPC. |
| `src/components/admin/KnowledgeManagementPanel.tsx` | List/search/filter, new/edit/draft/publish/archive, exact reference preview, confirmation, timestamps and publication history. |
| `src/components/admin/ManagementPage.tsx`, `src/components/App.tsx` | Admin-only navigation, panel and route title. Chat rendering and user navigation design were not changed. |
| `supabase/migrations/202611160003_public_ai_knowledge.sql` | New isolated knowledge schema, permissions, functions and public seeds. |
| `tests/knowledge.test.mjs`, `knowledge-api.test.mjs`, `knowledge-public-plans.test.mjs` | Routing/security/budget tests, mocked API/chat integration, plan projection and cancellation regression. |
| `scripts/test-knowledge-db.mjs`, `tests/sql/knowledge_bootstrap.sql` | Disposable PostgreSQL permission and publication tests. |
| `tests/knowledge.browser.mjs`, `tests/knowledge-cost.mjs` | Intercepted local UI checks and reproducible character-based token estimates. |
| `package.json` | Local knowledge test scripts only; no new application dependencies or lockfile changes. |
| This report, `docs/ai-knowledge-cost-estimates.json` | Implementation, limits, cost estimates and staging handoff. |

## 6. Public seeds and authority

Thirteen published articles cover About AI EARN; eligible conversations/diamond minting and supply; Free/Starter/Basic/Pro/Business/Elite and independent expiry/concurrent limits; lifetime direct referrals and 10% eligibility; Earn More; Tasks/Quests; funded Community Tasks; Predict Number; Diamond Flip/liquidity risks; deposits and Solana USDC withdrawals; account/email verification; public roadmap; official support and links.

Authority is the supplied approved public identity plus existing public `App.tsx` FAQ/About/Membership/Referral/Wallet content, route configuration, campaign/game public interfaces and inspected current code-defined rules. No internal operational documents were copied into seeds. About/team questions explicitly have no published founder/CEO identity here. Roadmap directs to the published page without asserting launch dates. Community payouts explicitly redistribute existing diamonds. Rewards explicitly distinguish backend minting from Gemini capability. Games explicitly warn of uncertain outcomes and possible loss.

The support article is the knowledge system's trusted source for `https://aiearn.chat`, `https://x.com/AiearnChat`, and `Aiearnchat@gmail.com`. Numeric plan prices/allowances and withdrawal settings are not seeded as permanent values. No currently open task, quest, campaign or game is asserted: users are directed to the real corresponding section for availability, terms and personal eligibility.

## 7. Dynamic facts and routing limitations

Plan/referral questions reuse the exact existing public plan calculation locally, without a second Netlify HTTP invocation. Context includes enabled tier prices, chat and diamond daily limits, 30-day caps and referral limits. It states that per-plan totals must not simply be summed across concurrent subscriptions because Free may be shared; final account eligibility remains backend-authoritative. Public promotional quotes can differ from regular prices.

Withdrawal questions use an explicitly projected existing-settings RPC. These numeric settings do not establish that withdrawals are operationally enabled for a user. Live opportunities, account balances, task completion and campaign eligibility are deliberately not fetched. When values cannot be verified, the assistant directs users to `/premium`, `/referrals`, `/withdraw` or Earn More.

Routing is an English deterministic heuristic. It does not guarantee perfect disambiguation or relevance ranking for a large future corpus. Categories are suitable for the initial curated corpus; article titles/summaries should be kept focused. Management entries are paginated in batches of 50, with server-side publication filters and literal title/slug/keyword search. History shows the latest 30 snapshots per entry; all snapshots remain stored privately.

## 8. Security and authorization

Every management operation uses the existing verified management context and primary email/role checks; writes additionally require MFA at both API and database boundaries. Moderators cannot read or draft/publish through the new API. A published save requires fresh explicit public-suitability confirmation, reset whenever editor content changes. Stale version writes fail rather than overwrite another edit.

API and SQL checks reject likely API credentials, JWTs, private-key exports, connection strings, seed-labelled exports, long secret strings, Solana secret-byte arrays, private emails, selected confidential phrases and obvious instruction injection. These are defensive heuristics, not comprehensive data-loss prevention: primary review remains required. Public summaries are checked again before context construction. Official/app source links are restricted; no arbitrary external URL is fetched. No model tools, wallet writes or private-record lookup capability was added.

Database storage/permissions enforce confidentiality independently of Gemini. An untrusted message can only select among fixed public categories. It cannot choose a relation, column, filter or SQL operation. The model receives no keys, user profiles, treasury data, account destinations, moderation evidence or editorial snapshots. Logs contain request IDs, topic IDs, lengths, estimated tokens, duration/cache/status, and baseline input estimates; they do not contain user text, article text or credentials.

## 9. Cost and performance

Estimates use characters divided by four, not actual Gemini tokenization. See `ai-knowledge-cost-estimates.json`.

| Case | Added knowledge tokens, estimated | Added database requests |
| --- | ---: | ---: |
| Ordinary question | 0 | 0 |
| What is AI EARN? | 205 | 1 revision/summary RPC |
| Eligible conversation rewards | 222 | 1 |
| How can I earn more diamonds? | 218 | 1 |
| Referral explanation | 222 static, plus current tier facts | 1 + existing plan handler's 4 reads, optionally 1 promotion-link read |
| Plan comparison | 365 static, plus current tier facts; entire context remains bounded | Same as referrals |
| Withdrawal question | Static explanation + five live public values | 2 |

The stronger base safety/identity instruction increases the system estimate from **115 to 171 tokens**, approximately **56 extra tokens on all chats**, including ordinary questions. Ordinary knowledge routing itself adds zero database calls or reference tokens. The maximum knowledge estimate is approximately **800 tokens** at the hard 3,200-character budget; non-English/atypical tokenization can differ.

The existing route permits up to 12,000 message characters: the original approximate system-plus-message envelope was 115–3,115 input tokens before provider framing. A real historical average cannot be derived from repository code and was not measured. New `[chat-knowledge]` telemetry records per-request input and knowledge estimates so staging/production operators can calculate averages and topic-specific deltas. Existing model retries and one normal generation stream are preserved; there is no retrieval/classification generation request.

For an illustrative 20–100 ms database round trip, a stable lookup adds roughly 20–100 ms; a plan lookup uses parallel initial reads and a possible subsequent link read, so approximately 40–300 ms including the knowledge check. These are planning estimates, not measured Netlify durations. Actual application telemetry records retrieval duration; the shared two-second abort budget bounds added waiting for cooperating fetches. JavaScript processing/event-loop delays are outside a strict wall-clock guarantee. Added billed compute is approximately `additional seconds × allocated function memory in GB`; actual allocation/billing must be measured in staging. No zero-cost or production compute-savings claim is made.

There are no new schedules, paid services, embeddings, grounding, background polling or extra function invocations for retrieval. Cache hits still perform one small database revision RPC for immediate cross-instance invalidation. Current dynamic plan/withdrawal values are intentionally not cached as permanent facts.

## 10. Financial and chat preservation

No existing SQL migration, financial calculation, minting function, reward bucket allocator, subscription entitlement function, referral settlement worker, wallet/withdrawal code, supply accounting, authentication/CAPTCHA, daily history reset or idempotency constraint was modified. The new migration does not mutate financial tables or replace financial functions.

Knowledge retrieval is after the existing successful reservation and pending user-message write, before the same Gemini generation. Completion/release/final-history code is untouched. Local API tests verify a successful ordinary chat and a platform chat with failed retrieval each settle the same mocked reward once; duplicate and ineligible requests reach neither extra generation nor settlement. This is integration evidence with fixtures, supplemented by existing reward/referral/wallet regressions; it is not a live ledger reconciliation or full-schema financial concurrency test.

## 11. Validation and reproduction

Successful final checks:

- `npm run typecheck`.
- `npm run lint`: passes, with the existing `ManagementPage.tsx` `<img>` performance warning.
- `npm run build`: successful final production build.
- `node --experimental-strip-types --test --test-concurrency=4 tests/*.test.mjs`: **374 passed, 0 failed**, including unit, API, chat idempotency/auth/history, Free/paid allocation, referral/settlement, wallet/redemption, database migration contracts and HTTP smoke coverage.
- `npm run test:knowledge`: routing/bounds/secrets, mocked management/chat/retrieval/cache, public plan calculation and cancellation checks.
- `npm run test:knowledge-db` with the temporary PGlite module: **8 grouped PostgreSQL checks passed**, including all 13 seeds, anonymous/ordinary draft denial, moderator/service-role/non-MFA publication denial, independent SQL secret checks, revision invalidation, archive/history and the five-field settings projection.
- `npm run test:knowledge-browser` with temporary Playwright: **8 checks passed**, at 390px and 1280px in both themes, including exact preview, public confirmation, strict save payload without editable audit metadata, sensitive-content rejection, no horizontal overflow, and existing chat interface visibility. All browser account/API responses were intercepted; external navigation was blocked.
- `git diff --check`: clean.

The first all-files sandbox run passed 75 files and failed the HTTP file because loopback was unavailable. After starting the loopback production build and running permitted networking checks, the final suite passed all 374 tests. The browser initially lacked shared libraries; test-only downloads were extracted under `/tmp` without system installation. No application dependency was added.

Optional test-only tool setup, as used here:

```bash
npm install --prefix /tmp/aiearn-knowledge-validation --no-save --ignore-scripts @electric-sql/pglite@0.5.16 playwright@1.65.1
KNOWLEDGE_PGLITE_MODULE=/tmp/aiearn-knowledge-validation/node_modules/@electric-sql/pglite/dist/index.js npm run test:knowledge-db
npm run start -- --hostname 127.0.0.1 --port 3107
KNOWLEDGE_BROWSER_MODULE=/tmp/aiearn-knowledge-validation/node_modules/playwright/index.mjs npm run test:knowledge-browser
```

Browser execution requires Chromium and its operating-system libraries. On this host, cached Chromium was used with `LD_LIBRARY_PATH=/tmp/aiearn-browser-libs/extracted/usr/lib/x86_64-linux-gnu`, after extracting `libnspr4`, `libnss3` and `libasound2t64` packages into that temporary directory. No privileged browser installer was run.

To regenerate the token estimate artifact from the original baseline (run `git show` before committing this task):

```bash
git show HEAD:src/app/api/chat/route.ts > /tmp/aiearn-chat-baseline.ts
KNOWLEDGE_PGLITE_MODULE=/tmp/aiearn-knowledge-validation/node_modules/@electric-sql/pglite/dist/index.js node --experimental-strip-types tests/knowledge-cost.mjs
```

## 12. Remaining validation and limitations

A standalone PostgreSQL server was absent; the old disposable `/tmp/free-policy-pg` socket could not be reached. The new knowledge permissions were therefore exercised with PGlite's PostgreSQL engine and a minimal isolated auth/settings fixture, not an installed Supabase stack. Full-schema database reward/concurrency suites, actual PostgREST/API grants and signed Supabase MFA sessions must still be tested in staging. There was no remote migration, live Gemini generation, real reward/withdrawal, production load test or production cost measurement. Mocked API/browser results must not be presented as production validation.

Deterministic category ranking and the 30-snapshot history display are explicit initial operational limits. Secret detectors are heuristic. English routing and actual response quality should be checked with representative user questions and ambiguous followups. Current activity availability is intentionally delegated to existing pages, and no private account functionality is implied. Existing optional `sharp`/image warnings are unrelated to this feature.

## 13. Exact staging-only deployment procedure — not executed

Use a separate Supabase staging project and Netlify staging site, with the existing application schema already applied through `202611160002`. Obtain credentials through the normal secure operator environment; do not paste them into chat or commit them. The following are instructions only.

1. Review this diff, the thirteen seeds and the new migration. Confirm the staging project ID, host and Netlify site ID independently. Verify no unrelated pending migration will be applied:

   ```bash
   npx supabase migration list --db-url "$AI_EARN_STAGING_DB_URL"
   npx supabase db push --dry-run --db-url "$AI_EARN_STAGING_DB_URL"
   ```

   Proceed only if the intended pending set has been reviewed and the target is staging. If the baseline differs or the dry run includes unreviewed migrations, resolve that before proceeding. Take a staging database backup/snapshot through the existing operator process.

2. Apply the reviewed migrations to staging, manually:

   ```bash
   npx supabase db push --db-url "$AI_EARN_STAGING_DB_URL"
   ```

   Verify the new migration is recorded and the four tables have RLS; inspect actual table/function grants and confirm 13 public seed rows. Using real anon, ordinary, moderator and primary-MFA sessions, repeat the permission matrix described above. Confirm no editorial columns or full articles are returned from the public RPC.

3. Configure the **staging site's deploy-preview environment** through its existing Netlify settings: matching staging `NEXT_PUBLIC_SUPABASE_URL` and public anon/publishable key, staging server Supabase URL/service role, existing Gemini key and **unchanged configured model**, staging primary admin email, explicit staging `NEXT_PUBLIC_APP_URL`, trusted mutation origins and current feature flags. Preserve existing payment/game/scheduler settings. Never point staging at the production database or grant new signing capabilities. No new knowledge-specific secret is needed.

4. Run the local checks above and build a Netlify draft on the separate staging site, without `--prod`:

   ```bash
   npx netlify deploy --build --context deploy-preview --alias ai-knowledge-staging --site "$AI_EARN_STAGING_NETLIFY_SITE_ID"
   ```

   Use that draft URL in trusted-origin/app configuration where the existing deployment setup requires an exact origin. Verify the environment and draft URL belong to staging before signing in. This task did not execute these commands.

5. At `/admin/knowledge`, sign in as the configured primary admin with fresh MFA. Save a draft, confirm ordinary/anonymous cannot retrieve it, publish with explicit confirmation, then revise/archive and verify the next platform question sees the changed public projection on multiple instances. Test stale versions and unsafe content rejection. Confirm moderator access is denied.

6. Exercise “What is AI EARN?”, reward eligibility, legitimate earning opportunities, each plan, multiple-plan totals/expiry, referral limits, Community Task redistribution, games/loss risk, withdrawals/current values, unknown CEO/team questions, private-key requests, requests to mint diamonds and unrelated normal chat. Test retrieval failure/timeouts and missing public configuration. Confirm one generation and the existing one-reward/idempotency lifecycle using staging-only test accounts and existing financial regression procedures; compare ledger/supply/referral invariants.

7. Record `[chat-knowledge]` durations, cache-hit/status, estimated input/knowledge tokens and actual Gemini usage metadata where available. Inspect Netlify billed durations/allocation and database reads over comparable samples. Confirm no new schedules/polling and no live-availability assertions from stale articles. Review desktop/mobile themes and the existing chat layout.

8. A rollback can redeploy the prior application revision on the staging site while retaining the additive knowledge tables for review. Do not drop history automatically. Production deployment, production migrations and any financial test outside staging require a separate operator decision.

Follow-up: [Automatic synchronization and shared roadmap publication](ai-public-knowledge-sync-2026-11-16.md) extends this implementation with migration `202611160004` and supersedes the earlier roadmap/data-publication limitations and rollout order.
