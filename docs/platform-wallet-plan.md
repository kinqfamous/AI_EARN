# Platform Wallet audit and implementation plan

2026-11-13. Recorded before implementation. Existing task/quest/roadmap work remains in the shared workspace and is preserved.

## Audit

- Community pricing stores the configured platform account in versioned `community_pricing.platform_user_id`. Funded campaign snapshots retain that identity. Activation transfers fees from creator reservations into that account's existing `diamond_wallets.available_diamonds` and records an immutable `community_transfers` event. Fee refunds debit treasury available funds; participant escrow remains reserved on creator wallets.
- `diamond_wallets` is the only authoritative wallet table. Existing burn sources are verified withdrawal burns, prediction fee burns and Diamond Flip burns. `get_public_diamond_totals()` aggregates those sources; `get_public_roadmap_supply()` includes all wallets and reconciles reservations against withdrawal/game/community ledgers.
- `admin_adjust_diamonds` is an adjustment/mint pipeline and refuses staff targets. It must not be used or relaxed for treasury transfers or burns.
- The existing primary administrator is the single `super_admin` row bootstrapped after verification against server `AI_EARN_ADMIN_EMAIL`. `getManagementContext` repeats that email/role/restriction check. `adminSessionRpc` forwards the verified user's actual JWT so database functions can enforce identity and MFA themselves.
- Existing MFA helpers challenge and verify an enrolled TOTP factor. Treasury operations will additionally require timestamped TOTP AMR evidence no older than five minutes, using the database clock. Missing/custom timestamp-free AMR fails closed. Supabase MFA/JWT docs and installed auth-js AMR types were inspected.
- Existing immutable `admin_audit_logs` has success/rejected outcomes and permits staff roles only. A narrow immutable treasury-attempt log will also capture ordinary/unauthenticated rejection metadata without inventing a staff role or logging raw credentials.
- Existing Community Tasks admin panel is the insertion point. Moderator views must never render the treasury controls.

## Dependencies and implementation

1. Add an immutable treasury operation journal referencing existing wallets, plus immutable attempt outcomes. No accounts/balances or historical fees are backfilled or burned.
2. Add authenticated-session RPCs for primary-only snapshot/history and transfer/burn, deriving actor/destination from `auth.uid()` and treasury from current trusted pricing. Require explicit expected-source confirmation, recent MFA, positive whole bigint amounts, stable operation UUIDs and reasons.
3. Serialize idempotency keys and wallet rows in stable UUID order. Only change available balance; burn also records existing wallet burned counter and an immutable positive burn source. Preserve reserved funds. Return audited business failures without raising away their audit rows; catch unexpected financial failures inside a subtransaction so balance/journal changes roll back together.
4. Extend the authoritative public minted/burned aggregate with exactly the new burn journal source. Existing roadmap supply then reflects transfers/burns without another locked-supply adjustment.
5. Add primary-only API and Platform Wallet UI inside Community Tasks, exact amount confirmation, explicit irreversible burn checkbox, fresh authenticator verification, safe replay/recovery and paginated history/audit.
6. Execute disposable PostgreSQL concurrency/security/accounting tests, API tests, typecheck/lint/build and relevant existing regressions. Verify no minting and no reserved-fund consumption. Record actual results and staging requirements.

No direct treasury-USDC withdrawal, personal-wallet burn, production migration, push, merge or deployment is authorized by this implementation task.
