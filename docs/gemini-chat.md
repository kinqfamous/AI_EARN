# Gemini chat development setup

1. Copy `.env.example` to `.env.local` in the project root.
2. Set `GEMINI_API_KEY` to your own key. Keep it out of source control and chat messages. Optionally set `GEMINI_MODEL`; the default is `gemini-2.5-flash-lite`.
3. Run `npm run dev` and open `/dashboard` or `/chat`.
4. Send “Hello”, then a follow-up that refers to the first answer. The server sends up to 16 recent messages from the active conversation to Gemini.

The browser calls `POST /api/chat`; only the server reads the key. Requests are validated with Zod, context and output lengths are bounded, and responses are streamed. The dashboard shows the latest two individual messages from the same conversation used by `/chat`. The current day's conversations are stored in browser localStorage for development only and older daily conversations are hidden. Local retention is 30 days.

The route is deliberately unavailable in production builds until authenticated identity and server-side quotas are implemented. Browser storage is not secure, authoritative, or synchronized across devices. The frontend quota and demo diamond rewards can be manipulated and must be replaced by server-side usage reservations and ledger credits. A completed Gemini response currently triggers a **demo** diamond event once per user message ID; failed, stopped, and incomplete responses do not trigger it.

For the production adapter, store conversations and messages under the authenticated user ID in Supabase, filter by a server-generated UTC date, and enforce row-level security. Reserve a daily chat unit before provider work, finalize it only after a successful response, and issue any diamond credit through an idempotent database transaction. Reconcile requests that cross midnight without passing yesterday's context into the new day.
