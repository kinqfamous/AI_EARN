# Withdrawal implementation and rollout

## What is implemented

Apply `supabase/migrations/202610300003_withdrawals.sql` after the stacked rewards and referral migrations. The migration seeds a single disabled settings row with the brief’s defaults: minimum 100 diamonds, 10,000 per UTC day, 10% fee, 100 diamonds per USDC, 24-hour notice, manual review, mainnet native USDC, and payout execution off.

The service route verifies a bearer token with Supabase Auth, checks the destination using the Solana SDK, and calls a service-role-only database function. That database transaction locks the user, counts every request submitted during the UTC day regardless of status, reads current settings, snapshots the conversion/fee terms, reserves the full amount, and appends one reservation ledger row. Idempotency uses a user-scoped UUID key. Integer math floors conversion and fee calculations to micro-USDC.

The recipient must already have a native USDC associated token account. The server checks its owner and mint before reserving any diamonds; it never creates accounts or charges rent. This avoids promising support for exchanges that do not accept arbitrary SPL transfers.

The worker writes a signed transaction and signature to the database before broadcasting. If broadcasting times out, it keeps the same signed bytes and signature, and may resend only those same bytes while the blockhash remains valid. It checks payout wallet USDC and SOL, verifies finalized mainnet USDC transfer details, then burns reserved diamonds in the same database transaction that marks the request complete. Network uncertainty never releases diamonds. Admin refunds require refund permission, a reason, and no live/uncertain attempt; ambiguous attempts require an audited human reconciliation attestation first.

The user interface at `/withdraw` shows authoritative settings, balances, fee breakdown, confirmation, notices, and history when given a real Supabase session. `/admin/withdrawals` and `/api/admin/withdrawals` enforce database-backed administrator permissions. In this checkout, the app still uses simulated login and browser-only demo rewards, so the screen remains disabled and the component receives no authenticated token.

## Required production setup

1. Configure Supabase Auth and a production Postgres project, then apply migrations `202610300001`, `202610300002`, and `202610300003` in order. Review them in staging first; this workspace has no connected Supabase project, so they have not been applied or SQL integration-tested.
2. Add `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SOLANA_RPC_URL` (or `HELIUS_API_KEY`), `SOLANA_PAYOUT_WALLET_ADDRESS`, and a server-only `SOLANA_PAYOUT_SIGNING_KEY` to Railway. The signing key format accepted by the worker is the JSON array exported by Solana CLI. Never use a `NEXT_PUBLIC_` variable for server secrets.
3. The treasury signer must match its public wallet, and that wallet must have enough native USDC and SOL for approved requests and network fees. The worker requires an existing payout USDC token account. Keep `WITHDRAWALS_ENABLED=false` and `PAYOUT_EXECUTION_ENABLED=false` until auth, migration, admin setup, RPC checks, signer matching, treasury liquidity, and incident procedures are verified.
4. Grant administrator permissions by inserting the designated Supabase Auth user ID into `withdrawal_admins` with only the needed `can_review`, `can_refund`, or `can_configure` bits. This is a privileged database operation; do not expose table writes in the browser.
5. Deploy a separate Node 22 Railway service with start command `npm run withdrawals:worker` and Cron Schedule `*/5 * * * *` (UTC). Railway runs cron schedules at least five minutes apart and skips a run if its prior execution is still active, so monitor run duration and failures. The worker exits after each batch. It reconciles finalized transfers even while new payout execution is paused.
6. Only after the service is verified end to end with testnet/staging funds and a reviewed mainnet treasury, enable `payout_execution_enabled` in the database and the matching Railway emergency flag. Separately enable submissions with the database setting and `WITHDRAWALS_ENABLED=true`.

## Environment variables

See `.env.example`. `WITHDRAWALS_ENABLED` and `PAYOUT_EXECUTION_ENABLED` are emergency deployment switches; the database settings remain the business-rule source. The current UI has no real auth provider/token handoff, and no withdrawal or payout is possible until that integration exists.

## Recovery and limitations

- A failed request stays reserved. Only an administrator with refund permission can release it after all payout attempts are resolved.
- A timeout or missing signature status is ambiguous. Never create a replacement payout while an earlier signature may still settle. Admin no-payout attestations are recorded in the audit log.
- A finalized transfer with a database failure is safely retried through the same verified signature and idempotent burn transaction.
- There is no webhook dependency; the cron worker polls Solana and the database. Railway timing is not exact, so the 24-hour notice is an estimate, not a guarantee.
- There is no connected production auth, admin identity setup, funding reserve, signed mainnet transfer, alerting integration, or staging database in this workspace. The UI/API are fail-closed until configured. Passing local tests and builds is not a security audit.

## Checks

Run `npm run typecheck`, `npm run test:redemption`, `npm run test:referrals`, `node --check scripts/withdrawal-worker.mjs`, and `npm run build`. SQL behavior requires integration tests in a Supabase staging project before deployment.
