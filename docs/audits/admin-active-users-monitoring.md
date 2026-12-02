# Admin Active Users monitoring

**30 November 2026 · Local implementation · Migration not applied**

## Existing tracking

The application already records genuine authenticated activity. A visible browser tab sends a heartbeat only while the user has interacted within the previous 90 seconds. The API verifies the Supabase access token and derives the user ID from that verified session; it ignores client-supplied identity. Anonymous and signed-out callers cannot record activity. The UI previously displayed `auth.users.last_sign_in_at` as “Last active”; that is a sign-in time and is not used by the new view.

The existing `user_daily_activity` table stores one row per user and UTC date. `user_presence` stores a UTC `last_seen_at` timestamp. Both tables have RLS enabled and grants limited to `service_role`; the date and presence indexes already support the aggregate and recency queries. The new migration changes presence writes from a 40-second to a five-minute per-user minimum, guarded atomically by database time. Daily activity still records once per user/date. No new table or index is needed.

## Implementation and access

`GET /api/admin/active-users` requires the existing verified management context and sends that server-derived actor ID to `admin_active_users`. The security-definer RPC accepts service-role execution only and independently checks that the actor has a staff role and is not restricted. It returns distinct-user UTC day/week/month counts, registered account count, and one server-paginated result page. Search is by username or account UUID. Results include username, account UUID, last-seen timestamp, and a derived status; email, IP, and device data are omitted.

Statuses are derived at read time: Online (within 5 minutes), Recently active (5–30 minutes), Active today (older than 30 minutes but within the current UTC day), Inactive (older than today), or Never active. The dashboard labels the signal as last recorded activity and explicitly says it is not real-time presence. Exact dates and times are rendered in UTC. The active-user page refreshes only when opened, filtered, paginated, or manually refreshed; it does not start a polling loop.

## Deployment and validation

Apply `supabase/migrations/202611300001_admin_active_users.sql` to the intended Supabase project before releasing the UI. This migration changes the existing activity RPC throttle and adds one admin-only RPC. It does not modify user records or financial data. No remote migration was run as part of this implementation.

Local validation covers the endpoint authorization contract, supported filters, distinct aggregate counts, migration grants, pagination ordering, UTC rendering, and the existing heartbeat tests. A connected production database was not available for registration, login, concurrency, midnight, or live UI validation; those checks require applying the migration to a non-production project with controlled real accounts. Production records will appear once the migration is applied. Accounts with no recorded heartbeat correctly show “Never active”; historical sign-in timestamps are not backfilled as activity.
