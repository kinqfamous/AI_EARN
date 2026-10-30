# Referral system rollout

The referral database implementation is in `supabase/migrations/202610300002_referrals.sql`. Apply it after `202610300001_stack_subscription_rewards.sql` in a Supabase project with Supabase Auth enabled. Migration 001 now calls the referral recorder inside the same transaction as the stacked chat reward credit. Therefore, install both migrations before accepting production chat rewards.

## Policy and accounting

- Signup creates a cryptographically random `EARN` code. Existing users are backfilled without changing their accounts. Codes have a unique normalized index.
- After a verified signup, call `commit_referral_attribution(code)` using that user’s authenticated Supabase session. It is idempotent, immutable after the first relationship, rejects self referrals, serializes referrer limit checks, and allows signup to proceed when a code is invalid or its referrer is at capacity.
- Referral limits use the highest active tier: Free 5, Starter 20, Basic 50, Pro/Business/Elite unlimited. Expired tiers do not remove existing referrals.
- Only diamonds actually committed by `credit_stacked_chat_reward` create commission events. The event is direct referral only and represents 10% in tenths of a diamond. A referral commission cannot create another eligible chat event.
- Run `settle_referral_rewards()` once daily at 00:00 UTC from a trusted server-side scheduler using the Supabase service role. It settles the previous completed UTC date, carries tenths forward, and writes the commission wallet credit and ledger atomically. Never expose the service-role key to the browser.
- `get_referral_dashboard()` returns the current user’s code, aggregate stats, masked direct-referral identity, and settlement history. It requires the authenticated user’s JWT.

## Current app status

This checkout still uses simulated signup and browser-local demo rewards; it has no Supabase client, real authenticated session, account creation callback, admin service, or scheduled job. The referral form accepts a code from a `?ref=EARN...` URL for preview, but does not persist attribution. The referral page intentionally shows “not active” and no invented referral numbers or earnings. Do not advertise live referrals until the app’s signup, chat reward API, dashboard, and scheduler are connected to these RPCs and migrations are applied.

There is not yet an admin interface. Fraud review and invalidation should be performed only by a restricted server-side admin tool that records an audit trail; do not grant browser users write access to referral accounting tables. A deployment should also add monitoring for failed settlement runs and a secure retry procedure.

## Verification

Run `npm run test:referrals` for policy, code format, attribution-link, tier, commission precision, and UTC boundary unit tests. The SQL migration still needs integration tests against a staging Supabase project before deployment.
