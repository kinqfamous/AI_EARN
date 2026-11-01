# AI EARN public beta withdrawals

## Implemented flow

The `/withdraw` page loads account balances and withdrawal terms from Supabase. A request is accepted only when the audited admin setting allows it, the account passes restriction/maintenance/terms checks, and the destination wallet is valid for native USDC on Solana mainnet.

The request transaction locks the user's wallet, applies the configured minimum, daily limit, conversion rate, and fee, reserves the requested diamonds, snapshots the payout terms, and writes an idempotent withdrawal record. The 10% fee is deducted from the gross amount; the record sent to staff includes the net USDC due, destination wallet/token account, fee, and request details.

Initial beta payout is manual: an authorized administrator sends the net USDC from the treasury, then records the transaction signature for independent finalized-transaction verification. Diamonds are burned only after verification. Failed or uncertain transfers remain reserved for reconciliation; administrators must not issue a second transfer while the first may still settle. Refunds require the appropriate staff permission, MFA, reason, and a resolved payout state.

`/admin/withdrawals` and `/api/admin/withdrawals` are backed by Supabase staff permissions. The UI and API code are present, but a working production withdrawal service depends on the database migrations, active server configuration, admin MFA, and a verified funded treasury.

## Public beta configuration

1. Apply and verify the Supabase migrations on staging in order, including withdrawals migrations `202610300003_withdrawals.sql` and `202610300012_manual_withdrawal_payouts.sql`, plus Auth/profile and admin migrations they depend on.
2. Configure server-side `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and a Solana RPC URL (`SOLANA_RPC_URL`, or `HELIUS_API_KEY`). Configure `SOLANA_PAYOUT_WALLET_ADDRESS` as the public treasury address. Do not put any private key or service secret in a `NEXT_PUBLIC_*` variable.
3. Enable withdrawals from Admin → Withdrawals after staging proves request reservation, manual send, finalized signature verification, diamond burn, refund, and reconciliation flows. The audited database setting is the only request enable switch.
4. Keep `PAYOUT_EXECUTION_ENABLED=false` for manual payout. A signing key and automated payout worker are not required for this operating mode.
5. Enable MFA (`aal2`) for staff who review payouts, refunds, or withdrawal settings. Keep enough mainnet USDC and SOL in the treasury and have a documented manual reconciliation process before accepting requests.

The database withdrawal setting defaults to off. No production deployment, live database settings, treasury funding, or actual payout has been verified by local checks. Review every pending migration before `npx supabase db push --linked`; it applies the full pending set.

## Recovery and checks

- A failed or uncertain request stays reserved until the transfer status is resolved.
- A finalized transfer with a database failure is retried using the same verified signature and idempotent completion path.
- The user request switch is separate from the payout execution switch. Manual review can run with automated signing disabled.
- Test policy/math locally with `npm run test:redemption`, guards with `npm run test:financial-guards`, and type correctness with `npm run typecheck`. Validate SQL functions, RLS, MFA enforcement, and the end-to-end mainnet payout procedure on staging before production.
