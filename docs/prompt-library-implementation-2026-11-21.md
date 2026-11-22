# AI EARN Prompt Library implementation and staging report

21 November 2026

## A. Repository audit

The existing Next.js App Router renders public pages outside the authenticated account shell. The authenticated shell owns dashboard navigation, the announcement feed, chat history, and the shared chat composer. The streaming chat endpoint verifies the account, reserves an eligible chat request, calls Gemini, and completes the existing reward and history flow. Supabase stores subscriptions, reward requests, and audit data behind the existing server-role boundaries.

The current Netlify testing alias is documented as sharing Supabase with production. The existing alias therefore cannot support isolated financial tests. Netlify runs cron schedules on a site's published deployment. A separate staging site needs its own published deployment and isolated Supabase project for automatic scheduler verification. [Existing testing setup](diamond-flip/staging.md) · [Netlify scheduled functions](https://docs.netlify.com/build/functions/scheduled-functions/)

## B. Implemented features

The authenticated header shows a book icon immediately before the notification bell when Prompt Library is enabled. Public visitors can browse and search prompt metadata, filter categories, paginate, and open a prompt preview. Signed-in users can save favorites, unlock and copy a prompt, or launch it into chat. The library shows the latest published daily batch and trending prompts when evidence qualifies. The homepage uses the existing public styling and links to all four initial categories.

The CTA for an exhausted Free user goes to the existing membership section. The public catalog, dashboard, and admin views use established controls, dark mode, accessible dialogs, and status messages. [Prompt Library UI](../src/components/prompts/PromptLibrary.tsx) · [Dashboard shell](../src/components/App.tsx) · [Homepage](../src/app/page.tsx)

## C. Database changes

Migration 202611210008 creates a private schema with categories, settings, prompts, generation batches, unlocks, favorites, paid-reader history, launches, and cached trends. The migration adds indexed full-text search, publication and category indexes, and exact normalized uniqueness for titles and bodies. Generated topics also have an indexed uniqueness check. Prompt records carry a stable slug, status, category, timestamps, feature and indexing flags, and an optional batch date.

All nine tables enable row-level security and lack browser-role table grants. Catalog, sitemap, and announcement RPCs expose explicit public metadata. Access, generation, audit, and analytics operations are service-only. [Database migration](../supabase/migrations/202611210008_prompt_library.sql)

## D. AI generation

The daily Netlify function uses the midnight UTC cron. It derives the logical date from Netlify’s next scheduled timestamp, which preserves the intended batch date for a delayed invocation. A deployment-owned origin and shared scheduler secret protect the internal job endpoint. One lease per date prevents overlapping workers from publishing two batches. Expired leases or failed runs can retry within the recovery window, with a maximum of three recorded attempts per date.

The generator reuses AI EARN’s Gemini SDK configuration, retry transport, and public knowledge retrieval. It requests structured JSON, validates candidates, and checks the configured subset of supported text capabilities. Explicit unavailable tools and protection-bypass prompts are rejected. Optional AI EARN questions must be grounded by the existing public reference lookup and use an ordinary category. The generator asks for replacements over bounded attempts.

It compares a compact recent history for similar titles and topics, then checks exact collisions against database indexes over the full library. It stores a failed run if it cannot validate exactly ten. A successful batch inserts all ten in one transaction. Auto Publish publishes them immediately by default, or places them in Pending for approval when disabled. Provider token counts are recorded when returned. [Generation](../src/lib/prompts/generate.ts) · [Validation](../src/lib/prompts/validation.ts) · [Daily function](../netlify/functions/prompt-library-daily.mjs) · [Netlify scheduling reference](https://docs.netlify.com/build/functions/scheduled-functions/)

## E. Access controls

Free accounts start with two distinct unlocks per UTC day. Each user has a database transaction lock during authorization, and a user, day, and prompt primary key makes repeated access idempotent. Reading metadata, saving a favorite, and previewing a locked card do not allocate an unlock.

One active eligible Starter, Basic, Pro, Business, or Elite subscription grants access across the published library. Server timestamps and the existing account restriction check determine eligibility. Expiry returns the user to Free rules. The wallet and chat allowances are untouched by library operations. [Access API](../src/app/api/prompts/route.ts) · [Database access functions](../supabase/migrations/202611210008_prompt_library.sql)

## F. Chat integration

Try Prompt authorizes the prompt and issues a persistent launch reference tied to the authenticated account, current UTC day, and prompt content. The chat screen reads the authorized text once and submits it automatically through the existing chat composer. The launch reference is also the chat request ID, which retains the current single-flight reservation and reward idempotency.

The server verifies the launch before reserving a chat. It then uses the same provider, chat allowance, reward allocation, Diamond settlement, and verified history write as manual chat. Usage counts only successful reward-path completions. Copy remains a library operation and creates no chat request. [Chat endpoint](../src/app/api/chat/route.ts) · [Chat composer](../src/hooks/useDailyChat.ts)

## G. Trending

An hourly job refreshes cached seven-day trends. Prompts need at least three distinct users with completed launches. The ranking considers distinct users first and counts at most one completion per user, prompt, and UTC day for its secondary score. Restricted users and unpublished prompts are excluded. The dashboard ticker rotates one eligible prompt after existing announcements. It links to the public preview and feeds no entries to the notification bell. [Trending schedule](../netlify/functions/prompt-library-trending.mjs) · [Announcement ticker](../src/components/App.tsx)

## H. Homepage and SEO

The existing homepage links to the server-rendered library at /prompts and its category pages. Pages have canonical HTTPS URLs, distinct titles, descriptions, and Open Graph metadata. Search and pagination URLs carry noindex. A published individual preview is indexable only when an administrator marks it as distinct and worthwhile. Its HTML includes metadata only. The existing sitemap adds the main page, category pages, and opt-in individual previews with their stored update timestamps. Unpublishing invalidates the metadata cache. The existing robots route and nonproduction indexing protections remain in use. [Library route](../src/app/prompts/page.tsx) · [Public preview](../src/app/prompts/%5Bslug%5D/page.tsx) · [Sitemap](../src/app/sitemap.ts)

## I. Admin management

Super-admins can search all prompts, review or edit full text, publish, unpublish, archive or reject, create manual entries, feature entries, and delete drafts that have never been published. They can configure daily generation, manual review, the Free limit, and trending announcements. Generation history exposes attempts, failure reasons, validation counts, and available provider tokens. Activity includes total launches, distinct users who accessed prompts, and most-used and trending prompts. Mutations require existing administrator MFA and write the central audit log. Moderator privileges were left intact. [Admin panel](../src/components/admin/PromptLibraryPanel.tsx) · [Admin API](../src/app/api/admin/prompts/route.ts)

## J. Testing

| Verification | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Prompt Library unit and mocked route tests | 7 | 0 | 0 |
| Native PostgreSQL scenario groups | 2 | 0 | 0 |
| Chromium scenarios against the optimized build | 4 | 0 | 0 |
| Repository-wide Node tests | 426 | 4 | 0 |

Native PostgreSQL covered the migration, isolated role grants, concurrent Free unlocks, same-prompt reuse, all five paid plans, expiry, UTC rollover, favorites, launch ownership, completed-chat analytics, trend thresholds, concurrent daily leases, failed batches, Auto Publish, manual review, archive visibility, and administrator audit records. The browser suite covered anonymous server-rendered metadata, the canonical sitemap, dark mobile and light desktop layouts, header placement, saved favorites, search, quota exhaustion, automatic chat submission, refresh without resubmission, and mobile admin publication.

TypeScript, ESLint, and the optimized production build completed. The remaining repository-wide failures match the earlier baseline. They concern Roadmap copy, an older App routing assertion, trailing-slash sitemap formatting, and a treasury test-harness import for the existing fraud module. ESLint reported the existing image-element warning in the admin page. Browser flows used mock authentication and API responses. SQL assertions ran on a native disposable PostgreSQL fixture.

Run the focused checks with npm run test:prompt-library. For the database tests, use PROMPT_TEST_TARGET=disposable-local-postgres npm run test:prompt-library-db against the private fixture socket specified in the runner. The browser runner uses a loopback build and the Prompt Library fixture helper.

## K. Deployment

The workspace is on the local codex/prompt-library-staging branch. Existing uncommitted files were preserved. The branch and its working changes have not been pushed.

Apply migration 202611210008 to an isolated staging Supabase project, refresh the API schema if needed, and point a separate Netlify staging site at it. Set PROMPT_LIBRARY_ENABLED to enable the public routes, header, and admin panel. Enable PROMPT_LIBRARY_GENERATION_ENABLED only on the intended deployment once Gemini and the scheduler have been verified. Configure PROMPT_LIBRARY_ORIGIN as that site’s own HTTPS origin and a PROMPT_LIBRARY_SCHEDULER_SECRET of at least 32 characters. Keep the usual Supabase and Gemini credentials scoped to staging. PROMPT_LIBRARY_CAPABILITIES can narrow the implemented text registry. Both feature flags default to false in the environment example. [Environment settings](../.env.example)

## L. Known issues

Semantic duplicate detection is heuristic. Indexed normalization catches exact collisions globally, and the model and application compare compact recent history for related ideas. Distant paraphrases with different canonical topics may still need editorial review. Provider tokens are measurable, but currency estimates require verified pricing for the actual configured model.

Real hosted Supabase authentication, a live Gemini daily batch, Netlify's published staging invocation, and service-to-service credentials require the isolated staging target. Browser and Gemini tests use fixtures. No production data was used.

## M. Production readiness

The local implementation and migration are prepared for isolated staging. Hosted staging has not been deployed or validated. The existing shared test alias would mutate production data if used for a financial regression exercise. Production deployment, configuration, and database changes remain gated until isolated verification passes and the user explicitly authorizes release.
