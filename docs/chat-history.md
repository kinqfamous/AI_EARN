# Chat history provenance and migration

Apply `202610300014_persistent_chat_history.sql` and then `202610300015_separate_legacy_chat_history.sql` before deploying the updated chat routes. Migration 015 adds provenance to existing records, creates separate legacy import tables, and makes stored message content and assistant responses immutable. Existing rows are marked **unverified** because their earlier source cannot be established retroactively.

New AI EARN chats are written by `/api/chat` using the server's service role after the authenticated quota reservation. The browser can read or delete its own conversations through `/api/chat/history`; it cannot sync messages into the authoritative tables. A completed response is sent to the browser with a `historySaved` flag. If final persistence fails, the reply can still be shown locally, but the UI reports that account history was not saved.

The prior browser cache is imported at most once per account through `mode=legacy_import`. The database inserts a one-time marker and up to 50 conversations and 300 messages in one transaction. The import request is capped at 750 KB. Imported conversations are stored in separate tables and clearly marked **unverified**. Importing cannot update authoritative conversations or messages. More than one old browser can have its own cache, but only the first successful account import is accepted; later browser caches remain local.

Both kinds of history are scoped to the authenticated account. The API removes conversations older than 30 days when history loads. A scheduled retention job can be added if deletion must happen independently of account activity. The old browser cache is retained as a local convenience, not evidence of server authorship.

No live Supabase migration or SQL trigger test was performed during this code change. Verify the new migration and RLS/grants on a staging project before deployment.
