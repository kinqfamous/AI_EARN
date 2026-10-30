# Solana USDC deposits: setup and launch gates

## Current status

The deposit flow stores payment intents and verified receipts in Supabase. The Helius webhook is only a notification: the endpoint checks its authorization header, fetches the transaction independently from finalized Solana RPC, verifies native USDC mint, receiving token account, successful signature, and positive net amount, then records it idempotently. An exact amount matching one active request activates that 30-day plan automatically in the same database transaction. Wrong-amount, late, or otherwise unmatched deposits are held for manual review. Users can submit the transaction signature to associate a verified mismatch with their request; staff review that case with MFA and an audit reason. This does not automate or enable payouts.

The pure verifier in `src/lib/payments/verification.ts` checks successful finalized RPC transaction data against the official Solana USDC mint, the configured receiving token account, signatures, and net token balance changes in integer base units. Each request includes a unique micro-USDC suffix so simultaneous same-plan deposits can be attributed without trusting a user-submitted signature. Unmatched or late receipts stay in manual review and cannot activate a plan automatically.

New user payment requests and user-submitted claims are blocked while an account is restricted or ordinary users are under maintenance. Helius webhook processing and authorized staff review continue for existing requests, so arriving transfers can still be reconciled. Owners can still view read-only payment status.

## Environment variables

Set the payment variables from `.env.example` in the local server and deployment environment. Keep Helius API key, webhook secret, Supabase service-role key, and all wallet configuration server-only. `SOLANA_USDC_RECEIVING_WALLET` is the public owner wallet and `SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT` is its native USDC token account. The official Helius RPC URL format is `https://mainnet.helius-rpc.com/?api-key=...`; the server config constructs this when `SOLANA_RPC_URL` is blank.

Set these after a real receiving wallet and its existing native USDC associated token account are prepared:

- `SOLANA_NETWORK=mainnet-beta`
- `SOLANA_USDC_RECEIVING_WALLET` to the public wallet address only (never a seed or private key)
- `SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT` to its existing associated token account for the official mint
- `SOLANA_USDC_MINT=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`
- `HELIUS_API_KEY`, `HELIUS_WEBHOOK_ID`, and a randomly generated `HELIUS_WEBHOOK_SECRET`
- `PAYMENTS_ENABLED=false` and `PAYMENT_APPROVAL_MODE=manual`

The values in this document are configuration instructions, not evidence that a wallet or webhook is ready. Keep all credentials server-only.

## Helius webhook setup

Use one Enhanced webhook monitoring the receiving USDC token account with transaction type `ANY`; the server filters by verifying the official USDC mint and destination. Set its HTTPS URL to `https://YOUR_DEPLOYED_DOMAIN/api/webhooks/helius` and its Authentication Header to the exact `HELIUS_WEBHOOK_SECRET`. The endpoint accepts the configured secret as the `Authorization` value or bearer value. Helius may retry and duplicate events, so the database uses the transaction signature as the unique receipt key. The webhook is only a notification; each transaction is independently fetched and verified from Solana RPC at finalized commitment.

Use Helius' dashboard or its documented create/update API once, record the webhook ID in `HELIUS_WEBHOOK_ID`, and edit the existing webhook when its URL or monitored account changes. Do not create webhooks on app startup. See the [Helius webhook API reference](https://www.helius.dev/docs/api-reference/webhooks/create-webhook) and [webhook delivery overview](https://www.helius.dev/docs/webhooks).

## Enablement checklist

1. Resolve the earlier failed migration `202610300004_profiles_leaderboard.sql` before pushing newer migrations.
2. Apply `202610300009_sol_usdc_payment_intents.sql` to the linked Supabase project.
3. Confirm the existing Supabase Auth session, primary admin bootstrap, and MFA are working.
4. Configure the receiving owner wallet and its native USDC associated token account, then confirm the RPC URL uses mainnet.
5. Rotate the webhook authentication secret because it was accidentally printed during the previous configuration check; update the private local and deployment values.
6. Deploy the Next.js app, update the existing Helius webhook URL to the deployed HTTPS route, and confirm the monitored account is the configured receiving USDC token account.
7. Leave `PAYMENTS_ENABLED=false` until the migration and webhook endpoint are live. Then enable it in the deployment environment, redeploy, and verify with a small controlled payment before accepting normal deposits.

Exact matches activate automatically after finality. Manual exceptions appear in the Admin → Payments queue. Staff approval requires a signed-in staff account with MFA (`aal2`) and an audit reason, and creates a 30-day subscription only for a user-associated verified receipt. The review target is within 24 hours; meeting that target requires staff to monitor the queue.

## Deployment configuration

Add server-side environment values to the deployment provider; do not commit them or expose them to the browser. Set `NEXT_PUBLIC_APP_URL` to the deployed HTTPS origin. Apply database migrations as a separate deployment step. Keep `PAYMENTS_ENABLED=false` until the migration is applied and the production endpoint is configured. Deposits use the existing Next.js API routes and do not require a cron worker; Helius delivery retries may contain duplicates, which the database deduplicates.
