# AI EARN public beta chat

The AI chat is implemented as a server-backed feature. The browser never receives the Gemini API key, and reward eligibility is settled by Supabase after a successful completed response. Availability in a deployed environment depends on Auth, the required database migrations, and the server environment being configured.

## Configure local development

1. Copy `.env.example` to `.env.local` in the repository root.
2. Set `GEMINI_API_KEY` and the Supabase public URL/key plus server-only `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
3. Apply and verify the required Supabase migrations on a development/staging project. Chat depends on the Auth/profile and plan migrations, authoritative rewards and quota migration `202610300011`, persistent history migrations `202610300014` and `202610300015`, plan cap migration `202610300017`, single-flight reservation migration `202610300018`, and current terms/profile-trigger migrations `202610300020` and `202610300021`.
4. Run `npm run dev` and sign in through the app at `/login`; then open `/chat`.
5. Send a prompt and a follow-up. The route streams the AI response and returns the committed diamond amount after the database transaction succeeds.

`GEMINI_MODEL` is optional. The default is `gemini-2.5-flash-lite`.

## Request and reward behavior

`POST /api/chat` accepts a verified account session, checks restrictions, maintenance, UTC date, and daily quota, then reserves the request ID in Supabase before contacting Gemini. A concurrent replay of the same ID is rejected while the first request is in progress. The route stores the user prompt and server-generated assistant response in the account's authoritative history. The quota/reward RPCs use database-side idempotency and plan configuration. Failed or empty responses do not earn diamonds; failed reservations are released for retry, and completed requests cannot be rewarded twice.

The request contains recent conversation context to support follow-ups. Treat the server-authored rows in Supabase as the authoritative transcript; a client-supplied context payload is only model input. Browser history from before account-backed history was introduced is imported once into separate tables and marked unverified. Account history is scoped to the signed-in user and records older than 30 days are removed when history loads. See [chat-history.md](chat-history.md).

The dashboard preview shows the latest two messages. The full chat history is scrollable in the chat view. Daily quota and eligible diamonds are determined from the active plan configuration in Supabase; the Free tier is used only when there are no active paid plans. Subscription cap values should be confirmed from the live `membership_plans` table before they are stated as public product terms.

## Public beta operations

- Keep Gemini and Supabase service-role credentials server-side. Never commit `.env.local`, place secrets in `NEXT_PUBLIC_*`, or paste credentials into chat.
- Configure Supabase Auth callback URLs for the deployed HTTPS origin.
- A missing reservation/history/terms migration causes the route to fail closed. A missing terms/profile migration can block account creation or signed-in access. Review migration status before rollout; `npx supabase db push --linked` applies all pending migrations.
- Monitor Next.js server logs for Gemini provider errors and Supabase quota/history errors. A provider response alone does not prove a reward was credited; the `done` event carries the committed reward amount.
- The local tests cover client behavior, chat idempotency, and history authorship. They do not replace staging checks for actual Postgres functions, RLS, concurrency, or provider settings.
