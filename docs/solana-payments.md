# Solana USDC payments: current status and setup

## Current status

Payment creation, status reads, and the Helius webhook currently return HTTP 503. This is intentional: the app has no authenticated user sessions, transactional database, server-managed admin roles, or durable job queue. `PAYMENTS_ENABLED` is false in `.env.example` and `.env.local`, and the server hard-disables the payment service until those components exist. No wallet address is configured; do not send funds to any address from an older preview.

The pure verifier in `src/lib/payments/verification.ts` checks successful finalized RPC transaction data against the official Solana USDC mint, the configured receiving token account, signatures, and net token balance changes in integer base units. Exact-amount matching routes late, missing-time, unmatched, and ambiguous transfers to manual review. This helper is not yet called by a live RPC worker and does not persist a payment or activate a plan.

## Environment variables

Copy the payment entries from `.env.example` into `.env.local`. The entries are empty placeholders except for the public USDC mint, mainnet network, 60-minute intent expiry, and manual approval setting. The `.env.local` in this checkout currently contains a Gemini key but no Helius key. Add a Helius key only after creating one in the [Helius Dashboard](https://dashboard.helius.dev/); store it as `HELIUS_API_KEY` and never expose it with a `NEXT_PUBLIC_` variable. The official Helius RPC URL format is `https://mainnet.helius-rpc.com/?api-key=...`; the server config constructs this when `SOLANA_RPC_URL` is blank.

Set these after a real receiving wallet and its existing native USDC associated token account are prepared:

- `SOLANA_NETWORK=mainnet-beta`
- `SOLANA_USDC_RECEIVING_WALLET` to the public wallet address only (never a seed or private key)
- `SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT` to its existing associated token account for the official mint
- `SOLANA_USDC_MINT=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`
- `HELIUS_API_KEY`, `HELIUS_WEBHOOK_ID`, and a randomly generated `HELIUS_WEBHOOK_SECRET`
- `PAYMENTS_ENABLED=false` and `PAYMENT_APPROVAL_MODE=manual`

The values in this document are configuration instructions, not evidence that a wallet or webhook is ready. Keep all credentials server-only.

## Helius webhook setup (deferred)

Do not create or point a Helius webhook at this app yet: `/api/webhooks/helius` intentionally responds 503 until durable deduplication and queue processing are implemented. When enabled, use a single Enhanced or Raw webhook that monitors the receiving USDC token account, with the public Railway URL ending in `/api/webhooks/helius`. Helius' create-webhook API supports the `authHeader` field; set it to the secret and compare the incoming `Authorization` header to that value before parsing or enqueuing the payload. The webhook is only a notification. Fetch and independently verify each transaction from Solana RPC at finalized commitment.

Use Helius' dashboard or its documented create/update API once, record the returned webhook ID in `HELIUS_WEBHOOK_ID`, and edit the existing webhook when its URL or monitored account changes. Do not create webhooks on app startup. See the [Helius webhook API reference](https://www.helius.dev/docs/api-reference/webhooks/create-webhook) and [webhook delivery overview](https://www.helius.dev/docs/webhooks).

## Required production work before enabling

1. Choose and integrate a real auth provider; derive user IDs only from the verified server session. The current register/login screens are previews.
2. Choose PostgreSQL/Supabase (or another transactional database), add migrations for payment intents, unique transaction signatures, amount quarantine, audit logs, subscriptions, webhook inbox/checkpoint, and row-level access policies. Add atomic amount allocation and idempotent approval procedures.
3. Add server-enforced admin roles and an audit trail. The current app has no admin authorization.
4. Add persistent queue/reconciliation workers. The webhook should validate its secret, persist/dedupe signatures, enqueue, and respond promptly; a worker should verify RPC results and preserve unmatched or late receipts for review.
5. Add server rate limits, support-signature flow, admin review UI and atomic 30-day activation.
6. Test the migration, concurrency, duplicate signature handling, unauthorized access, webhook retries, mocked RPC cases, and restart recovery. Perform controlled mainnet verification only after all prior checks pass.
7. Only then may a maintainer update the hard-disabled service gate and set `PAYMENTS_ENABLED=true`. Keep `PAYMENT_APPROVAL_MODE=manual`; do not enable automatic approval by default.

Until this work is completed, no payment intent is allocated, no signature is accepted as a payment claim, no subscription is activated, and no reconciliation schedule should be configured.

## Railway deployment (deferred)

In Railway's service Variables, add the server-side environment values above; do not commit them or expose them to the browser. Set `NEXT_PUBLIC_APP_URL` to the deployed HTTPS origin. Run database migrations as a separate reviewed deployment step once a database is integrated. Configure a Railway Cron or external scheduler only after a persistent reconciliation endpoint and database cursor exist; protect it with a separate secret and never use an in-memory timer for payment correctness. Keep payment routes disabled until staging checks and RPC verification pass.

The Helius `HELIUS_API_KEY` value you mentioned adding to `.env` is not present in this project's `.env.local` under that name; the only existing entries are Gemini settings. Helius credentials are distinct from the Gemini key.
