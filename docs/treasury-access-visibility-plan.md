# Treasury access and balance visibility plan

2026-11-13. Preserve all earlier workspace changes and financial history; no remote migrations/deployment.

Audit findings: treasury account owners can currently reach ordinary wallet/game/withdrawal reads and financial routes; direct wallet-owner RLS also permits reading the treasury row. Legacy service-only campaign pricing/refund RPCs check staff identity but cannot prove fresh authenticated MFA. Moderator user-directory queries can also reveal individual treasury balances.

Implementation dependencies:

1. Add an append-only registry of current/historical treasury identities. Prevent using a staff/personal identity as treasury and prevent later assigning protected identities a staff role. No balances are rewritten.
2. Block protected identities through ordinary API authentication and the existing database restriction helper. Add a universal wallet mutation guard, using private, transaction-bound, exact-delta permits for authorized treasury management and backed Community Task liabilities. Never trust caller-set session variables as a permission grant. Keep legacy reserved settlements reconcilable without allowing new reservations/spending.
3. Deny direct authenticated wallet-row reads for treasury identities and omit them from generic staff user-directory results. Dedicated visibility RPCs return only sanitized aggregate balances.
4. Add separate Private (default), Staff and Public balance visibility. Primary-only, fresh-MFA, idempotent setting changes; no financial authority derives from visibility. Public endpoint always checks current mode; staff access uses actual authenticated session. No-store responses, no account IDs, audits, operations or individual records in published data.
5. Move campaign pricing, exceptional fees/refunds and funding decisions to authenticated primary/fresh-MFA wrappers. Preserve the existing core campaign engine, fee/claim accounting and immutable histories; reject direct legacy service financial calls.
6. Extend admin UI, moderator balance-only view and public read-only page. Execute actual disposable SQL tests for every visibility mode, direct RPC/ordinary-wallet bypasses, fees/refunds/escrow, supply, and fresh-MFA authorization; run API/UI and regression checks. Record release blockers and manual migration order.


Completed locally. See [the final audit and release blockers](treasury-access-visibility-audit.md). Migration V remains unapplied remotely.
