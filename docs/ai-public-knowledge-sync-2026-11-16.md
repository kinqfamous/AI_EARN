# Automatic public knowledge synchronization and roadmap awareness

Implemented locally across 2026-11-16–17 (Africa/Lagos); final validation on 2026-11-17, extending the existing uncommitted public knowledge implementation. No deployment, push, merge, remote migration or financial action was performed. The Gemini model, chat interface, reward lifecycle, limits, allocation, minting, referrals, wallets and supply calculations were not changed in this extension.

## What updates automatically

| Change | Behavior after this extension is installed | Publication/deployment requirement |
| --- | --- | --- |
| Enabled public tiers, regular prices, daily chat/diamond allowances, caps, referral limits and reward-policy activation | Each relevant answer reuses the existing public plan projection. Disabled tiers are omitted and the assistant is instructed not to recommend them. Current policy resolution stays authoritative. | Existing authorized settings/policy change; no separate knowledge publication or Netlify redeployment. |
| Diamond/USDC conversion, withdrawal fee, minimum, daily maximum, processing notice | Each withdrawal answer reads exactly those five existing public numeric settings. | Existing authorized settings change; no knowledge publication or redeployment. Operational withdrawal eligibility/enabled state still comes from the wallet section, not these numbers alone. |
| Manually approved ordinary knowledge summaries | Existing publication trigger updates the public projection and revision. | Existing primary-admin publication; no redeployment. |
| New feature descriptions, versioned updates and deprecation | A migration stages explicit structured metadata. Once the migration is applied, primary-admin MFA approval invokes synchronization atomically. Subsequent relevant questions see the new public projection and literal aliases. | Explicit `public:true`, an applied release, fresh publication review and approval. Merely applying schema does not publish. Metadata alone requires no new application deployment once the readers are installed. |
| Retirement | An approved `lifecycle:"retired"` version produces an unavailability notice and excludes its old usage/earning claims. | New source version and explicit approval. |
| Archival | Approved `action:"archive"` removes the entry from public retrieval. | New source version and explicit approval. |
| Roadmap article, timeline and public feature statuses | Both `/roadmap` and Gemini use the same published database document. A newly approved document version invalidates both readers on their next request/navigation. | Stage a higher roadmap version and approve it. No further Netlify deployment is needed for content/status updates within the supported document schema. |
| Release-publication rollback | Prior eligible publication is restored, or affected content is hidden. Revision invalidation is immediate for subsequent requests. | Primary MFA rollback, or the owner-only rollback helper in the same transaction as a schema rollback. This does not execute schema/code rollback or any financial action. |

**Still requires application deployment:** installing this extension initially; implementing actual new routes, UI or backend behavior; changing server feature flags/configuration when the host requires a new runtime/deploy; adding a new retrieval category, new public settings adapter, new roadmap block/icon type or new trusted source/email allowlist. Registering knowledge never implements a feature or turns on a financial operation. Actual frontend/backend work must be available before approving a claim of launch.

**Not automatically synchronized:** arbitrary SQL migration contents, source files, internal documentation, unpublished features, user data, private/admin configuration, game/campaign availability, personal eligibility, private balances, live supply totals, promotional quote amounts and new official contact addresses. Existing pages remain authoritative for operational activity availability and quotes. Support links/contact changes remain an explicit editorial/configuration process; this extension does not ingest the settings table wholesale.

## Audit findings

The existing system uses `public_ai_knowledge` with a public key, revision-validated process caching, a two-second lookup budget, approved summaries and the existing Gemini request. Public plans are already resolved through `/api/plans`; public withdrawal settings use a narrow fixed RPC. The repository uses ordered SQL migrations and explicit staging deployment instructions; no automated CI/release ingestion workflow was found.

The roadmap was hardcoded in `src/lib/roadmap/content.ts`, grouped by `topics.ts` and rendered in `RoadmapTopics.tsx`. Its timeline is development direction, not completed milestones. The existing text explicitly describes the Diamond Market as intended, Community NFT supply/utility as not finalized, and a native token/on-chain ecosystem as a proposed longer-term expansion. No feature was inferred launched merely from appearing in a stage.

## Release workflow and safeguards

New migration: `supabase/migrations/202611160004_public_knowledge_release_sync.sql`, dependent on `202611160003_public_ai_knowledge.sql`. All new schema is additive knowledge/publication data; no financial function or table is rewritten.

1. In a **new migration transaction**, apply the feature's actual schema and call `register_ai_knowledge_release` with a fixed release ID, migration version and explicit JSON metadata. The registration API never parses SQL or reads files. Unknown metadata fields, credentials, private emails, obvious instruction injection and invalid/oversized content are rejected.
2. At the end of the **same transaction**, call `mark_ai_knowledge_release_applied`, then commit. Registration is private and defaults to pending. A failed migration transaction rolls back its release state. Both migration helpers are executable only by the database owner/migration operator, not anon, authenticated users, moderators or the application service role.
3. Complete any required application deployment/feature checks. In `/admin/knowledge`, choose **Review releases with MFA**, inspect the exact immutable metadata and verify public suitability and all stated statuses. Approve and synchronize only when those claims are accurate. Planned/in-development public descriptions can be approved as such without claiming launch.
4. Approval and synchronization share one transaction, an unexpired signed primary-MFA gate, a global revision lock and an optimistic expected revision. Entries omitted or marked `public:false` stay private even when other entries in that release are approved. Retrying an already synchronized release is a no-op. No model call or scheduler participates.
5. Updates require a higher per-source version. Reusing a release ID with different metadata fails. A source retains a high-water version across rollbacks, so stale metadata cannot be replayed.

See the non-executable template at `supabase/release-templates/public-feature.sql.example`. It intentionally uses `public:false`; copying it does not publish anything. A public proposal must be deliberately designated `public:true` before registration and separately approved after application.

Metadata fields are fixed: `source_key`, increasing `source_version`, immutable `slug`, `title`, supported `category`, bounded `summary`, app `source`, specific literal `terms`, `lifecycle`, explicit `public`, and optional `action`. Lifecycles are `planned`, `in_development`, `launched`, `deprecated`, `retired`; action is `publish` or `archive`. Public publish actions require discovery terms. Avoid generic aliases such as “earn” or “plan”.

Future named features can be found through approved aliases when the question is platform-related, for example “What is AI EARN Orbit Notes?”. An entirely unknown feature name in an otherwise general question cannot trigger discovery without a lookup; ordinary conversations retain zero retrieval calls. Mentioning AI EARN, using an existing platform topic, or continuing recent platform context enables the lookup. Categories and the alias grammar remain fixed, bounded and public-only.

Manual articles cannot be claimed or replaced by migration metadata. Editing a synchronized article marks it as a manual override. Later synchronization stops with a conflict rather than overwriting that edit, even for a newer metadata proposal. Resolve such conflicts editorially: retain the manual article and omit it from a newly registered release, or arrange a separately reviewed ownership change in a future migration. There is no automatic force-overwrite. The source slug cannot be changed silently.

Rollback restores recorded prior content only if it remains eligible and has not been manually edited or superseded. Manual editorial work is preserved privately, but content attached to a rolled-back release is hidden from the public projection and cannot be republished through an ordinary edit. A new reviewed source/release ownership decision is needed. Older rollbacks do not replace a newer active publication. Actor IDs, source versions, source migration, sync timestamps, snapshots and rollback timestamps are stored privately for audit.

Owner/operator rollback inside the same transaction as schema reversal:

```sql
begin;
select public.rollback_ai_knowledge_release_internal('your-reviewed-release-id');
-- Perform the reviewed schema reversal here, if required.
commit;
```

This is an instruction/example only. No rollback or remote migration was executed.

## One shared public roadmap

`ai_roadmap_public` stores the article blocks, timeline and status metadata. The migration bootstraps the **already-published article and five timeline stages verbatim**, with facts pointing to existing paragraph indices. This does not release new features or silently approve future metadata.

Both the page and assistant call the fixed public `public_ai_roadmap` RPC. The full public document is cached in server memory; each access checks the database publication revision. Database-managed outages fail closed instead of presenting an older bundled copy as current. Before the migration exists, only an unconfigured source or a specific missing-RPC response permits the existing bundled public source. An intentionally withdrawn/empty database publication does not fall back to the old copy.

The original six tabs, article/timeline/supply/contact order, public layout, CSS, keyboard navigation, themes and supply widget remain. The page receives data as server props. It does not poll for content changes. Refresh/navigation shows the next approved source version.

AI status labels are explicit: planned and in-development are **not launched**; launched still does not establish account eligibility or live operational availability; retired means unavailable. Only focused, whole public paragraphs are included in the model context. Initial facts cover eligible conversation rewards as implemented, planned Diamond Market, planned Community NFT utility conditions, planned native-token/on-chain expansion and planned halving. No current feature is labeled “in development” without approved evidence; that status is supported for future publications.

Dates, completed stages, token allocations, valuations, earnings, promised returns and airdrops are never inferred. NFT conditions and token technical/utility/supply details are described as unfinalized where the original source says so. The roadmap's longer-term vision is separate from today's internal diamond accounting system.

## Authorization and confidentiality

RLS and revoked table privileges protect release records, sync-source ownership, journals, roadmap publication storage and history. Public RPCs expose only approved summaries, public aliases or the selected public roadmap document. They never return migration contents, internal release identifiers, source SQL, admin metadata, private records or credentials.

Runtime roles cannot register or mark migrations applied. The primary-only, no-store `/api/admin/knowledge/releases` endpoint accepts only fixed inspect/approve/rollback actions; it cannot accept metadata, table names, SQL, scripts or arbitrary operations. Publication has both server and database primary-MFA enforcement. The read-state API also requires primary MFA. Moderators and ordinary accounts are denied.

The existing public projection trigger independently checks the source release's applied/approved status. Manual editing uses the same revision-lock order as synchronization, and expected versions/revisions reject stale operations. Content remains reference data; it cannot execute commands, request extra tools, authorize rewards or grant permissions. Heuristic sensitive-content checks supplement these structural boundaries and require human publication review.

The private release list shows the latest 30 registrations; a specific older release remains inspectable by ID through the API. Audit data is retained. All default/new release metadata is private until both the explicit public designation and post-application approval are present.

## Cost and limits

No embeddings, vector store, paid search, extra Gemini call, polling or recurring scheduled function was added. Synchronization runs as bounded SQL in the existing migration/approval workflow. Model selection/pricing configuration and the existing one-generation request remain intact.

Ordinary conversations retain **zero additional database/model calls and zero new reference tokens** from this extension. Current plan/withdrawal reads retain their existing narrow behavior. A roadmap question makes one knowledge revision/alias RPC plus one roadmap revision/document RPC; the public roadmap page makes one roadmap RPC per request. Cache hits still check the revision so publication and rollback propagate across instances. Related questions may add retrieval latency, bounded by the existing shared two-second signal for cooperating requests.

Roadmap-only examples add approximately **201–250 tokens** for NFT/Market/native-token questions and **351 tokens** for the four-feature overview, using characters / 4 rather than Gemini tokenization. Whole reference context remains capped at **3,200 characters**. See `ai-knowledge-sync-cost-estimates.json`. Other approved relevant articles can add tokens within that same cap. No actual Netlify billed-duration change, Gemini token average or production cost saving was measured.

## Local validation

Final checks passed:

- TypeScript typecheck, ESLint and production build. ESLint retains one pre-existing `<img>` performance warning in `ManagementPage.tsx`.
- **379 unit/API/HTTP/regression tests, 0 failures**, including chat rewards/idempotency, bucket allocation, referrals, wallet guards, release authorization, current public plan changes and roadmap routing/statuses.
- **19 grouped local PostgreSQL checks**: 8 original knowledge permission/publication checks and 11 synchronization checks. The latter include private/default metadata, applied-release/approval gates, immutable/idempotent registration, failed migration rollback, stale version rejection, manual overrides, retirement, archival, roadmap updates/rollback and live withdrawal settings.
- **8 admin/chat browser scenarios** across 390px/1280px and light/dark themes, including release approval/rollback confirmation and the existing chat interface.
- The existing roadmap browser suite passes navigation/history/keyboard/layout/theme checks at 320px, 390px, 768px and 1280px in both themes, plus supply failure/retry/timeout and visibility-refresh regressions.
- A separate production-build browser test changes the disposable public roadmap RPC source and verifies that the existing page reflects it after refresh **without rebuilding or restarting**. Actual publication transactions are tested separately in PostgreSQL; this browser source is a loopback fixture, not a deployed Supabase service.
- `git diff --check` is clean.

Reproduction (temporary test tools, not application dependencies):

```bash
npm run typecheck
npm run lint
npm run build
npm run test:knowledge
npm run test:knowledge-sync
npm install --prefix /tmp/aiearn-knowledge-validation --no-save --ignore-scripts @electric-sql/pglite@0.5.16 playwright@1.65.1
KNOWLEDGE_PGLITE_MODULE=/tmp/aiearn-knowledge-validation/node_modules/@electric-sql/pglite/dist/index.js npm run test:knowledge-db
KNOWLEDGE_PGLITE_MODULE=/tmp/aiearn-knowledge-validation/node_modules/@electric-sql/pglite/dist/index.js npm run test:knowledge-sync-db
```

In separate terminals, start the disposable public source and a production build with test-only runtime settings:

```bash
node --experimental-strip-types tests/helpers/knowledge-roadmap-server.mjs
SUPABASE_URL=http://127.0.0.1:3118 SUPABASE_SERVICE_ROLE_KEY=local-test-only GEMINI_API_KEY=local-test-only npm run start -- --hostname 127.0.0.1 --port 3107
```

Then run the HTTP/full suite and browser checks. Chromium and its shared libraries must already be available; this host used cached Chromium plus extracted test-only libraries under `/tmp/aiearn-browser-libs` with `LD_LIBRARY_PATH`.

```bash
node --experimental-strip-types --test --test-concurrency=4 tests/*.test.mjs
KNOWLEDGE_BROWSER_MODULE=/tmp/aiearn-knowledge-validation/node_modules/playwright/index.mjs npm run test:knowledge-roadmap-browser
KNOWLEDGE_BROWSER_MODULE=/tmp/aiearn-knowledge-validation/node_modules/playwright/index.mjs npm run test:knowledge-browser
ROADMAP_BROWSER_MODULE=/tmp/aiearn-knowledge-validation/node_modules/playwright/index.mjs node tests/roadmap.browser.mjs
```

Stop both local servers after validation. No test installation changed `package-lock.json` or application dependencies. All tests use disposable PostgreSQL/PGlite or loopback/mocked sources; none validates deployed Supabase/PostgREST, actual primary-MFA tokens or production Gemini output. A staging run remains necessary for those boundaries and actual operating cost measurements.

## Staging-only rollout — instructions, not executed

Review the existing uncommitted implementation and both migrations. The following staging commands are instructions only:

```bash
npx supabase migration list --db-url "$AI_EARN_STAGING_DB_URL"
npx supabase db push --dry-run --db-url "$AI_EARN_STAGING_DB_URL"
# Only after verifying the staging target and the complete intended pending set:
npx supabase db push --db-url "$AI_EARN_STAGING_DB_URL"
# Draft deployment to a separate staging Netlify site; no --prod:
npx netlify deploy --build --context deploy-preview --alias ai-knowledge-staging --site "$AI_EARN_STAGING_NETLIFY_SITE_ID"
```

The new migration requests the same PostgREST schema-cache reload notification used by existing repository migrations. Verify the new RPC signatures and grants in staging after application.

Review the existing uncommitted implementation and both migrations. On a separate staging Supabase project already at the prior baseline, use the normal migration list/dry-run workflow to verify that `202611160003` and then `202611160004` are the intended pending migrations (if 003 was already applied, only 004 is new). Do not apply unrelated pending migrations unintentionally. Then apply the reviewed migrations through the existing operator process.

Deploy this extension to the separate staging Netlify site with matching staging Supabase public/server configuration and the **unchanged existing Gemini model**. This initial deployment installs the shared readers, alias lookup and release editor. Subsequent supported settings changes or approved data-only releases no longer need a new Netlify deployment.

Using actual staging sessions, verify the anonymous/ordinary/moderator/primary-MFA permission matrix, pending/applied distinction, failed migration transaction, manual conflict, concurrent/stale publication, retirement, archival and publication rollback. Register a harmless staged feature and an updated roadmap document through the same migration transaction workflow; verify neither is public before approval, then approve and verify the next chat/page request sees the correct status/version without deployment. Check rollback and source-version high-water behavior.

Inspect chat generation/reward idempotency and ledger/referral/wallet invariants using the existing staging procedures. Collect retrieval durations, revision cache behavior, real token usage and Netlify execution time. Do not test using production balances, signing keys or production releases. Production deployment, merge, push and remote migration remain separate operator decisions.
