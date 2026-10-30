# Redemption integration contract

The withdrawal implementation supersedes this earlier redemption planning document. The active schema, API, Solana validator, UI, payout worker, rollout gates, and remaining constraints are described in `docs/withdrawals.md` and `supabase/migrations/202610300003_withdrawals.sql`. The current app still has no connected authenticated Supabase project, so real requests remain disabled.

## Pricing

- `src/lib/redemption/pricing.ts` holds the initial rate and integer USDC base unit math. Rate publication is administrator controlled. Automatic pricing is disabled.
- A published rate must be a durable, versioned database row. Rate changes need the previous and new rate, effective date, administrator ID, reason, and audit timestamp.
- Supply, issuance, redemption demand, reserves, and liabilities are inputs for an administrator's decision only. There is no market price or automatic formula.
- A quote stores its rate ID, exact rate snapshot, diamonds, USDC base units, fees, expiry, and user ID. Accepting a quote must use those frozen values even after a later rate change.

## Supabase PostgreSQL additions

Extend the schema described in `docs/backend-integration.md` with these tables and constraints before enabling redemption:

| Table | Required fields and constraints |
| --- | --- |
| `redemption_rates` | UUID primary key, positive `diamonds_per_usdc`, status, effective/published timestamps, administrator ID, reason, audit timestamp. Version every change; never overwrite an accepted rate. |
| `redemption_quotes` | UUID primary key, user, rate ID and value snapshot, positive diamonds, nonnegative USDC base units and fee, expiry, status, unique `(user_id, idempotency_key)`. |
| `withdrawal_requests` | UUID primary key, unique quote ID, user, positive reserved diamonds, payout base units, wallet, status, unique payout signature when present, unique burn event ID, timestamps. |
| `diamond_ledger` | Append-only UUID event ID, user, signed integer delta, event class (`ISSUE`, `RESERVE`, `RELEASE`, `BURN`, `RETIRE`), request reference, unique idempotency key, timestamp. No client inserts. |
| `diamond_balances` | User primary key; nonnegative integer available, reserved, and burned counters. Only trusted database procedures update rows. |
| `diamond_supply_stats` | Issued, burned, other retired, reserved, USDC paid, pending liability, reserve. All integers. Outstanding = issued - burned - other retired; reserved remains outstanding. |
| `admin_audit_logs` | UUID primary key, administrator ID, action, target, before/after values, reason, timestamp, unique operation ID. |

Enable row-level security for every user-owned table. Users may read their own quotes, balances, and requests, but cannot write financial rows directly. A trusted server-managed administrator role is required for rate publication, review, and payout decisions. The prepared `RedemptionSupplyPanel` must only be mounted after server authorization.

## Transaction boundaries

1. **Create quote:** read the published rate and funded reserve policy, calculate payout in integer base units, snapshot the rate, and set an expiry. Unique request key returns the existing quote on retry. No balance change.
2. **Accept quote:** lock quote and user balance rows in one transaction, reject expired/used quotes and insufficient available diamonds, reserve the exact amount, append a `RESERVE` event, and create a withdrawal. A unique quote ID and idempotency key prevent duplicate requests.
3. **Reject before payout:** lock request and balance, release only its reserved amount, append a `RELEASE` event, and mark rejected. Retrying must return the same result.
4. **Submit payout:** keep diamonds reserved while the on-chain outcome is pending. If the result is uncertain, use a reconciliation status and do not release or burn.
5. **Finalize verified payout:** verify finalized Solana transaction, recipient, native USDC mint, amount, and unique signature. Lock request and balance; append one unique `BURN` debit; decrement reserved, increment burned, update paid/supply totals, and mark completed in one transaction. Retrying must never burn twice.

Store treasury private keys outside the application and never expose them to the browser. Require sufficient verified reserves before publishing redemption or approving payouts. The application needs authenticated service routes, database functions with row locks, Solana verification, and an audited admin workflow before redemption can be enabled.
