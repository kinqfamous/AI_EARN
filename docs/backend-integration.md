# AI EARN public beta: backend and operations

This guide describes the current repository implementation and how to configure it for a public beta. It does not claim that a production domain, Supabase project, migrations, environment variables, or provider switches have been deployed or verified. Check the deployment provider and Supabase project directly before telling users a feature is live.

## Service layout

- **Next.js application:** renders the web app and exposes authenticated server routes under `src/app/api`.
- **Supabase Auth:** email/password accounts. The app validates bearer sessions on the server; the service-role key stays server-side.
- **Supabase Postgres:** source of truth for profiles, plan catalog, subscriptions, chat quota/rewards/history, referrals, payment requests/receipts, withdrawals, notifications, admin actions, account settings, and terms acceptance.
- **Gemini:** chat requests go through `POST /api/chat`; only the server reads `GEMINI_API_KEY`.
- **Solana and Helius:** Solana RPC independently verifies USDC transactions; Helius sends webhook notifications to `/api/webhooks/helius`.
- **Netlify Scheduled Function:** `settle-referrals` calls the daily referral settlement RPC hourly. Its deployed schedule and successful execution must be verified in Netlify.

## User and reward flows

### Accounts and terms

Email signup uses PKCE and the callback URL `/auth/callback`. Signup requires a versioned terms acknowledgement. Migration `202610300020_versioned_terms_acceptance.sql` adds the database trigger and immutable acceptance record. Existing users are not asked to accept terms again at login. The terms checkbox and acceptance check apply only during signup. Apply the migration before deploying the matching application code.

### Chat and diamonds

`POST /api/chat` verifies the signed-in user, checks account/maintenance/terms state, reserves an account-wide UTC-day chat slot, and only then calls Gemini. The server finalizes eligible diamond rewards in Postgres after a completed response. Request IDs are single-flight and reward completion is idempotent. Plan rates and caps come from `membership_plans` and each subscription's recorded earnings; wallet totals are not used as cap counters. Server-authored conversation history is stored in Supabase. Prior browser history can be imported once as separately marked, unverified legacy history. See [gemini-chat.md](gemini-chat.md) and [chat-history.md](chat-history.md).

### Plans and payments

The membership catalog is served from Supabase. A payment request stores its plan, exact USDC amount, receiving account, and expiry. The Helius webhook is a signal only: the server independently verifies the finalized transaction before recording it. An exact match can activate the plan automatically; mismatched or unmatched receipts require authorized staff review. `PAYMENTS_ENABLED` defaults to `false` in `.env.example`; payments also require the migrations, RPC configuration, receiving wallet/token account, webhook, deployed HTTPS endpoint, and server secrets. See [solana-payments.md](solana-payments.md).

### Withdrawals and referrals

Withdrawal requests reserve diamonds through a database transaction and apply the stored fee and conversion settings. The audited admin withdrawal setting controls whether users may submit requests. Payout is manual unless the separately gated execution worker is configured and verified; `PAYOUT_EXECUTION_ENABLED` defaults to `false`. Referral rewards are recorded from eligible chat earnings and settled by the scheduled worker. See [withdrawals.md](withdrawals.md) and [referrals.md](referrals.md).

## Public beta deployment checklist

1. Review the pending Supabase migration list and apply migrations in order on staging first. Do not blindly run `npx supabase db push --linked`: it applies every pending migration. In particular, review the impact of migration `202610300017_subscription_reward_cap_defaults.sql` and verify the effective live plan catalog before publishing plan terms.
2. Configure `NEXT_PUBLIC_SUPABASE_URL` and the public anon/publishable key for browser authentication. Configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` only as server-side secrets. Never use a `NEXT_PUBLIC_` prefix for private credentials.
3. Configure `GEMINI_API_KEY` as a server secret. Set the production origin and Supabase Auth redirect allow-list to the deployed HTTPS domain.
4. Configure Helius, Solana RPC, and the receiving wallet only after confirming the mainnet USDC mint and receiving token account. Leave `PAYMENTS_ENABLED=false` until a finalized test payment and automatic activation have been verified on staging.
5. Leave withdrawal switches off until account restrictions, MFA staff review, manual reconciliation, treasury procedures, and the staging payout path have been reviewed. Manual payout is the expected initial operating mode.
6. Deploy the Netlify scheduled function with server-side Supabase credentials. Confirm the Scheduled status, next run, and successful settlement log before advertising daily referral settlement.
7. Run the local checks below, then perform signup, chat/reward, deposit, admin review, withdrawal reservation, and referral settlement tests on staging. Local tests do not verify live database policies or provider settings.

## Local checks

```bash
npm run typecheck
npm run test:chat
npm run test:chat-idempotency
npm run test:chat-history
npm run test:payments
npm run test:referrals
npm run test:referral-settlement
npm run test:financial-guards
npm run test:admin-rbac
```

This repository supports a public beta deployment model, but passing local checks is not evidence that production migrations, webhooks, schedules, or emergency switches are live. Track those in the deployment checklist and verify them in the hosting and Supabase dashboards.
