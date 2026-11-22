# Prompt Library testing deployment diagnosis

21 November 2026

## Findings from read-only checks

The testing URL has Netlify's branch-deploy URL form (`testing--aiearnchat.netlify.app`). Netlify documents this `branch--site.netlify.app` pattern for branch deploys. Scheduled Functions run on published deploys, not branch deploys or Deploy Previews, so the testing branch URL does not by itself demonstrate that its schedules ran. See [Branch deploy URLs](https://docs.netlify.com/deploy/deploy-types/branch-deploys/) and [Scheduled Functions](https://docs.netlify.com/build/functions/scheduled-functions/).

Read-only GET results from the specified URL:

| Request | Observed result |
| --- | --- |
| `/api/prompts` | HTTP 200, empty `items`, `picks`, and `trending`; four categories |
| `/api/prompts?category=business` with a unique Netlify cache variant | HTTP 200, same categories, no prompt rows |
| `/api/prompts?announcement=1` with a unique cache variant | HTTP 200, `{"announcement":null}` |
| `/api/prompts?account=1` without a session and with a unique cache variant | HTTP 401, `{"code":"AUTH_REQUIRED"}` as expected for anonymous access |
| `/api/prompts?account=1` without a unique cache variant | HTTP 200, cached public catalog object instead of account fields |

The deployed response's `Netlify-Vary` header varied the cache only by Next.js transport parameters (`__nextDataReq` and `_rsc`), not by this route's functional query parameters. Netlify's cache documentation says `Netlify-Vary: query` varies by all query parameters. The account request therefore collided with a cached catalog response. The UI attempted to normalize that catalog as account data, failed its `paid`/`limit`/`day` shape check, and displayed “Your prompt access details could not be loaded.” This response contained only public catalog metadata; no account data was exposed.

The site recognizes `PROMPT_LIBRARY_ENABLED`: a cache-busted public API request reaches the route and returns the catalog categories. The public catalog RPC and its category rows are operational, which confirms that the relevant public function is present in the Supabase schema cache and that the deployed project has at least the migration's catalog dependencies. The exact migration-history ledger and all service-only functions cannot be read from the unauthenticated testing endpoint. The migration itself sends `NOTIFY pgrst, 'reload schema'`; a missing-cache symptom was not seen for the public catalog RPC.

There are no published prompt rows in the fresh catalog response or dynamic prompt slugs in the sitemap. The “No prompts have been published here yet” message accurately reflects the current public result. The current deployment's daily generation settings and batch run history could not be inspected: the repository has no authenticated Netlify project/log session, and the required admin RPC is service-only. No scheduler was invoked and no records were changed.

## Local fix

[`src/app/api/prompts/route.ts`](../src/app/api/prompts/route.ts) now sends `Netlify-Vary: query` on public, private, success, and error responses for `/api/prompts`; private results remain `Cache-Control: private, no-store`. [`src/lib/prompts/server.ts`](../src/lib/prompts/server.ts) applies the same variation to JSON errors. This keeps account, launch, announcement, search, category, and pagination requests in distinct cache variants. Regression assertions were added to [`tests/prompt-library.test.mjs`](../tests/prompt-library.test.mjs).

## Safe isolated activation

1. Create a new Supabase project for staging. Confirm its project reference in the URL and dashboard before applying any migrations. Do not use the existing testing alias's Supabase credentials unless the project reference has been independently confirmed as isolated.
2. Apply the repository's required migrations to that new project in order, including `202611210008_prompt_library.sql`. Verify `prompt_private` tables, RLS, public metadata RPC grants, service-role RPC grants, dependency functions, and `NOTIFY pgrst, 'reload schema'` completion there.
3. Create a separate Netlify site with that staging Supabase URL, anon key, and service-role key. Deploy the testing branch as that site's published branch if automatic schedules are required; Netlify schedules do not run automatically on a branch deploy of another site.
4. Set `PROMPT_LIBRARY_ENABLED=true`. Keep `PROMPT_LIBRARY_GENERATION_ENABLED=false` until the isolated DB and scheduled functions are verified. Set `PROMPT_LIBRARY_ORIGIN` to the exact HTTPS origin of the isolated site's published deployment, and set a distinct random `PROMPT_LIBRARY_SCHEDULER_SECRET` of at least 32 characters. Configure Gemini credentials for the same staging site.
5. Confirm the deployed functions page shows `prompt-library-daily` at `0 0 * * *` and `prompt-library-trending` at `15 * * * *` UTC. Review their function logs for invocations and outcomes. Only enable generation on that isolated site after confirming the destination origin and credentials. Do not use “Run now” on any site until its Supabase project reference is verified.
6. After deployment, check that `/api/prompts?account=1` no longer shares a cache variant with `/api/prompts`, authenticated account data succeeds, and the catalog shows published rows after an isolated generation batch.

Netlify's [function logs guide](https://docs.netlify.com/build/functions/logs/) describes the Functions page and `netlify logs`; these could not be queried from this workspace because it has no linked authenticated Netlify project. No migration, generation, deployment, or Supabase write was performed for this diagnosis.
