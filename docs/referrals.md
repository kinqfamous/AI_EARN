# Referral system rollout

The referral database implementation is in `supabase/migrations/202610300002_referrals.sql`. Apply it after `202610300001_stack_subscription_rewards.sql` in a Supabase project with Supabase Auth enabled. Migration 001 calls the referral recorder inside the same transaction as the stacked paid chat reward credit. Migration 016 records positive Free chat rewards when migration 011 completes them. Apply these migrations in order before accepting production chat rewards.

## Policy and accounting

- Signup creates a cryptographically random `EARN` code. Existing users are backfilled without changing their accounts. Codes have a unique normalized index.
- After a verified signup, call `commit_referral_attribution(code)` using that user’s authenticated Supabase session. It is idempotent, immutable after the first relationship, rejects self referrals, serializes referrer limit checks, and allows signup to proceed when a code is invalid or its referrer is at capacity.
- Referral limits use the highest active tier: Free 5, Starter 20, Basic 50, Pro/Business/Elite unlimited. Expired tiers do not remove existing referrals.
- Positive, completed Free and stacked paid chat rewards each create one canonical earning event per chat request in the same transaction as the wallet credit. The event is direct referral only and represents 10% in tenths of a diamond. A zero-diamond chat, admin gift, or referral commission creates no eligible chat event. The unique chat request ID prevents a second commission event.
- The Netlify scheduled function `settle-referrals` invokes `settle_referral_rewards()` hourly (UTC). The first run after 00:00 UTC settles the previous completed day; later hourly calls safely retry if the earlier attempt failed. The worker retries transient network, rate-limit, and server errors three times with bounded backoff. Successful runs log the date and number of referrers processed in Netlify function logs. The SQL settlement is idempotent per referrer/date. Keep `SUPABASE_SERVICE_ROLE_KEY` in Netlify server-side environment variables only; never expose it to the browser.
- `get_referral_dashboard()` returns the current user’s code, aggregate stats, masked direct-referral identity, and settlement history. It requires the authenticated user’s JWT.

## Current app status

The app has authenticated signup, chat reward, and referral dashboard routes. The scheduled worker is present in the repository but actual scheduling starts only after a published Netlify deploy with `SUPABASE_URL` (or `NEXT_PUBLIC_SUPABASE_URL`) and `SUPABASE_SERVICE_ROLE_KEY` configured. Verify its `Scheduled` badge, next run, and logs in Netlify. Migration 016 does not backfill old Free rewards; review historical records and settlement state before any reconciliation to avoid duplicate credits.

Fraud review and invalidation should be performed only by a restricted server-side admin tool that records an audit trail; do not grant browser users write access to referral accounting tables. Review the Netlify function logs and configure platform alerts for repeated scheduled-function failures; use the Netlify “Run now” control to retry after correcting a transient configuration or service problem.

## Verification

Run `npm run test:referrals` for policy, code format, attribution-link, tier, Free and stacked paid commission arithmetic, and UTC boundary unit tests. Run `npm run test:referral-settlement` for the scheduler's UTC date selection, service-role RPC call, retries, and failure behavior. Migration 016 trigger behavior and actual daily settlement still need integration verification against staging Supabase and the published Netlify function.
