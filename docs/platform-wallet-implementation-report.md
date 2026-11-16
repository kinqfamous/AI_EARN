> Update: [Treasury access and configurable visibility audit](treasury-access-visibility-audit.md) supersedes the balance-visibility model and resolves the treasury identity isolation requirement below.

# Platform Diamond Wallet — implementation and audit report

Date: 2026-11-13, Africa/Lagos. Local implementation and audit only. No production or staging migration, push, merge or deployment was performed.

## Result

Added **Platform Wallet** inside the existing Community Tasks admin interface. The verified primary administrator can inspect database-backed treasury balances/history, transfer available treasury diamonds into their authenticated personal wallet, and explicitly burn available treasury diamonds.

Transfers preserve minted, burned, outstanding and circulating supply. Burns create an immutable burn source, increase lifetime burned exactly once and reduce outstanding/circulating supply by the exact amount. Neither operation changes wallet reservations or participant escrow.

Local verification passed: eight treasury database scenario groups, the full 17-group campaign database suite with the treasury migration applied, focused API/input tests, responsive browser workflows, TypeScript, lint and production build. Full repository regressions: **330 passed / 332 total**; the two previously documented failures remain. Live staging verification is still required.

## Audit findings and resolution

| Finding | Resolution |
| --- | --- |
| Community fees already settle into an ordinary authoritative diamond wallet. | Reused `community_pricing.platform_user_id`, `community_funding` snapshots, fee transfer records and `diamond_wallets`; no second wallet/balance table. |
| `admin_adjust_diamonds` records adjustments/minting and refuses staff targets. | Left it unchanged. Treasury transfers use balanced wallet transfers with their own immutable operation references, never adjustment/mint records. |
| Existing campaign audit helper writes `actor_role='user'` into a staff-only admin-audit column. Real funding would fail that constraint. | Added immutable `campaign_user_audit_events` and narrowly replaced the helper to route ordinary-user metadata there. Staff records remain in the existing admin log. No fee/funding calculation was rebuilt. |
| A service-role RPC cannot independently establish the operator's fresh MFA. | Treasury command uses `adminSessionRpc` with the verified user's JWT. The database repeats primary identity, account restriction, JWT expiry, AAL2 and recent timestamped TOTP checks. Service-role execution of the financial RPC is revoked. |
| A timed-out financial response cannot prove failure. | Stable operation IDs, receipt lookup, transaction serialization, persisted pending IDs and guarded retry/recovery. Receipt lookup waits for the same in-flight operation's advisory lock. |
| A successful HTTP status alone does not prove the intended transaction. | API and UI validate receipts and match operation ID, action, amount, reason, treasury and authenticated administrator before reporting success. Invalid snapshots fail closed. |
| New treasury burns were not an existing source in global supply reporting. | Extended the authoritative minted/burned RPC with the immutable treasury burn source, preserving every existing source and its function identity. |
| A configured treasury could accidentally equal the primary personal account. | Financial actions reject that configuration. There is no personal-wallet burn action or caller-selected destination. |

The audit plan was recorded before implementation in [platform-wallet-plan.md](platform-wallet-plan.md).

## Files changed

Modified:

- `package.json` — three treasury test commands; no dependency or lockfile changes.
- `src/components/campaigns/CampaignAdminPanel.tsx` — render Platform Wallet only in the primary-admin Community Tasks area.
- `scripts/test-campaigns-db.mjs` — optional `CAMPAIGNS_INCLUDE_PLATFORM_WALLET=true` integration mode, with the production staff-only audit constraint. It preserves the new burn aggregate rather than replacing it with the older definition during the final supply test.

Created:

- `supabase/migrations/202611130004_platform_diamond_wallet.sql`
- `src/app/api/admin/platform-wallet/route.ts`
- `src/lib/platform-wallet/validation.ts`
- `src/components/campaigns/PlatformWalletPanel.tsx`
- `scripts/test-platform-wallet-db.mjs`
- `tests/platform-wallet.test.mjs`
- `tests/platform-wallet-api.test.mjs`
- `tests/platform-wallet.browser.mjs`
- `docs/platform-wallet-plan.md`
- `docs/platform-wallet-implementation-report.md`
- `docs/platform-wallet-evidence/README.md`
- Evidence logs and four screenshots listed in the evidence README.

Earlier uncommitted Tasks/Quests/Community Tasks and roadmap work in the shared workspace was preserved. Games, withdrawals, subscription/referral logic and personal-wallet burning rules were not changed.

## Database operations and accounting

The additive, transactional migration creates:

- `platform_wallet_operations`: immutable successful operations with a globally unique operation UUID, operator, treasury, authenticated destination for transfers, action, whole bigint amount, reason, timestamp and balanced deltas.
- `platform_wallet_attempts`: immutable success/rejection outcomes, including safe unauthenticated rejection metadata. Successful attempts reference their operation journal row.
- `campaign_user_audit_events`: immutable ordinary-user campaign metadata, correcting the staff-only audit integration problem without inventing a staff role.

All three tables enable RLS and revoke browser access and direct service-role mutation privileges. Service-role read access supports existing server administration. Shared immutable-history triggers reject updates and deletes. Indexes support operation lookup, account/history pagination and audit lookup.

RPCs:

| RPC | Access and purpose |
| --- | --- |
| `platform_wallet_command` | Authenticated JWT only; primary admin plus fresh MFA enforced inside the database. Executes transfer/burn. No destination or actor parameter. |
| `platform_wallet_snapshot` | Authenticated, confirmed, unrestricted primary admin with an unexpired session. Returns authoritative balances, lifetime totals, paginated transactions/audits and owner-bound operation recovery. Fresh MFA is not needed just to inspect an existing receipt. |
| `platform_wallet_rejection` | Service-only narrow logger for API rejections before a command starts. Accepts bounded rejection codes, verified actor where known and an optional operation identifier; no credentials or arbitrary financial deltas. |

The command derives its actor/destination from `auth.uid()`. It derives the treasury from current trusted Community pricing and requires it to match the account shown in the confirmation. It serializes successful-operation retries by operation UUID, then locks the treasury and primary personal wallets in stable UUID order.

Only `available_diamonds` is spent. `reserved_diamonds` is never debited. Both wallet changes, successful operation record and success audits commit atomically. Unexpected failures roll back that financial subtransaction before a safe rejected outcome is recorded. Business failures return an audited result rather than throwing away their rejection record.

A transfer of `A` records:

- Treasury available: `−A`.
- Primary personal available: `+A`.
- Reserved and burned: unchanged.

A treasury burn of `A` records:

- Treasury available: `−A`.
- Existing treasury wallet burned counter: `+A`.
- Immutable burn journal source: `+A`.
- Other wallets and all reservations: unchanged.

The journal constraint enforces `available_delta + destination_available_delta + burned_delta = 0`. Monetary request/response fields use exact integer strings; input validation rejects fractions, negatives, zero, malformed values and values outside bigint capacity.

### Supply integration

`get_public_diamond_totals()` keeps its existing chat, referral and authorized adjustment mint sources, and existing verified withdrawal, prediction and Diamond Flip burn sources. It adds only the positive burn deltas from `platform_wallet_operations`.

It does not sum the wallet burned counter again. Community fees, treasury transfers and exceptional fee refunds remain transfers, not mint/burn sources.

The existing `get_public_roadmap_supply()` already includes treasury and personal wallet holdings and already subtracts genuine reservations from circulating supply. It requires no additional locked-supply adjustment for these operations:

`Outstanding = Lifetime Minted − Lifetime Burned`

`Circulating = Outstanding − Locked`

Actual database tests call both public supply RPCs after financial scenarios and verify reconciliation. Migration-preservation tests begin with existing fee records, a treasury balance and participant escrow, and confirm all those records and historical totals remain unchanged.

## Primary-admin authorization and MFA

The API reuses `getManagementContext`, which verifies the confirmed authenticated account, its single `super_admin` role, existing account restrictions and the server's trusted `AI_EARN_ADMIN_EMAIL` configuration.

The database checks the authenticated JWT's identity against the single primary role and confirmed account, without accepting a caller-supplied actor or destination. Treasury mutation grants are revoked from `anon` and `service_role`; the server forwards the actual user's JWT through the existing session RPC convention.

Mutations require AAL2 and timestamped `totp`/`mfa/totp` evidence no older than **300 seconds**, allowing at most 30 seconds of provider/server clock skew into the future. Freshness is checked again after wallet locks are acquired. Password-only, expired, missing-AMR and timestamp-free custom claims fail closed. The UI challenges and verifies the existing enrolled TOTP factor for each action.

Timestamped authentication methods are documented in [Supabase MFA](https://supabase.com/docs/guides/auth/auth-mfa) and the [JWT claims reference](https://supabase.com/docs/guides/auth/jwt-fields). The five-minute window is this implementation's treasury policy, not an asserted Supabase default.

Moderators and ordinary users cannot read treasury controls or perform either action. The browser receives no service-role credential. The API also checks trusted mutation origins and requires explicit confirmation, a stable UUID and a reason. Extra destination, username, email or actor fields are rejected.

Primary-only authorization applies to the new treasury endpoints. Isolation of the dedicated treasury identity from its pre-existing ordinary wallet routes is a required deployment control, not an automatic migration side effect.

No unrestricted personal-wallet burning or direct treasury-to-USDC withdrawal was added. Existing personal withdrawal/game burn security remains unchanged.

## Interface, history and recovery

The Platform Wallet section displays current available/reserved balances, lifetime community fees, exceptional fee refunds, treasury transfers and burns, plus paginated recent transactions and audit outcomes. Lifetime totals/history span earlier configured platform accounts; the available/reserved balances refer to the currently configured account, as stated in the UI.

Transfers name the authenticated personal destination. Burns display an explicit irreversible warning and require a separate acknowledgement. Both actions require a fresh authenticator code before their financial request is sent.

Pending operation details are stored in account-scoped browser session storage. MFA codes are never stored there or sent to the treasury API. Reload restores the same operation identifier, clears the code and acknowledgement, and requires status checking before a retry. A lost success response is recovered through the immutable receipt rather than automatically submitting a new operation.

Valid successful receipts must match the operator, treasury, operation UUID, action, amount and reason. Incomplete/mismatched receipts are unconfirmed, not success. Receipt status checking serializes with an in-flight command using that UUID. Retries reuse the original key. Successful-key reuse with changed details is rejected.

No new polling loop was added. The panel loads on entry and refreshes on explicit action/page changes. It follows the existing card, form, button and light/dark styling.

## Test results

Actual commands and results are preserved under [platform-wallet-evidence](platform-wallet-evidence/README.md).

| Check | Result |
| --- | --- |
| `npm run test:platform-wallet` | PASS: amount/UUID/receipt schemas, timestamped MFA freshness and actual route guards/recovery contracts. |
| `PLATFORM_WALLET_TEST_TARGET=disposable-local-postgres npm run test:platform-wallet-db` | PASS: eight treasury scenario groups using actual PostgreSQL transactions and concurrent connections. |
| `CAMPAIGNS_TEST_TARGET=disposable-local-postgres CAMPAIGNS_INCLUDE_PLATFORM_WALLET=true npm run test:campaigns-db` | PASS: all 17 campaign scenario groups with the treasury migration and production staff-only audit constraint applied. |
| `tests/platform-wallet.browser.mjs` with loopback Playwright fixtures | PASS: eight width/theme combinations plus six transfer/burn/MFA/recovery/moderator workflows. |
| `npm run typecheck` | PASS. |
| `npm run lint` | PASS with the existing `ManagementPage.tsx` Next Image warning. |
| `npm run build` | PASS. |
| `node --experimental-strip-types --test tests/*.test.mjs` | 332 tests: 330 passed, two previously documented failures below. |
| `git diff --check` | PASS. |

The requested financial/security coverage maps to executed database/API/browser cases:

| Required case | Executed verification |
| --- | --- |
| Successful transfer | Exact debit and authenticated personal credit; no mint or burn changes. |
| Successful burn | Exact available debit, immutable burn record and burned/outstanding changes. |
| Insufficient funds | Rejected and audited, including attempts above available but below available-plus-reserved. |
| Invalid amounts | Zero, negatives, fractions, malformed/scientific values and bigint overflow rejected. |
| Unauthenticated access | SQL grant denial and API rejection logging. |
| Unauthorized moderator | Database command/snapshot denial, API denial and no controls/fetch in moderator UI. |
| MFA failure | AAL1, stale/missing/invalid timestamped MFA and expired sessions rejected; failed browser MFA sends no financial request. |
| Duplicate transfer | Sequential replay and eight simultaneous duplicate requests execute once. |
| Duplicate burn | Sequential replay and eight simultaneous duplicate requests execute once. |
| Concurrent transfers | Distinct competing transfers cannot overspend. |
| Concurrent burn/transfer | One request wins when both cannot be funded. |
| Balance conservation | Source debit equals personal credit; global available plus locked reconciles. |
| Burned supply | Actual public aggregate includes the burn exactly once and minted supply stays fixed. |
| Circulating supply | Actual roadmap supply RPC verifies outstanding minus locked after scenarios. |
| Reserved participant funds | Real funded campaign reservations remain unchanged and cannot be spent. |
| Exceptional refunds | Existing fee-refund operation remains functional and races safely against treasury burns. |
| Audit integrity | Forced credit failure rolls back wallets; success/rejection metadata persists; journal/audit mutation/deletion is rejected. |

Additional audit cases cover migration preservation with nonzero historical fees/escrow, current-treasury binding, rejection of personal-account treasury configuration, malformed/mismatched financial receipts and stable-key recovery after a lost response/reload.

Database tests use only the dedicated `/tmp/earning-pg` Unix socket, verify its data directory and lack of a network listener, create uniquely named test databases and drop them in `finally`. They load the actual existing mint function, community functions, new migration and public supply functions. Accounts, initial historical balances and JWT claims are synthetic disposable fixtures. They do not modify real user balances.

API tests execute the real route with verified-session dependencies mocked. Browser tests use synthetic sessions and intercept all application financial/auth-service requests. They test UI behavior and mocked MFA outcomes, not a live Supabase authenticator or production financial integration.

### Existing regression failures

Both remain the same failures recorded in the prior Tasks/Quests report:

1. `tests/earn-more-notifications.test.mjs`: a source-slicing assertion includes a later game-only PATCH when it intends to inspect only landing behavior.
2. `tests/prediction-remediation.test.mjs`: the existing scheduler submits `{}` where its test expects `p_allow_new_participation: false`.

No unrelated prediction/game implementation was changed to make these tests pass. Their prior baseline reproduction is recorded in `docs/campaigns-evidence/`.

## Deployment requirements and remaining limits

This is not a production-readiness certificate. Before enabling real treasury operations:

1. Review the full shared-workspace diff and migration inventory. Back up staging and apply `202611130004_platform_diamond_wallet.sql` after its Tasks/Quests/Community and existing accounting dependencies. Do not apply it automatically to production.
2. Compare staging wallet balances, reservations, fee/refund records and minted/burned totals before and after migration. Verify historical fees are unchanged and the new treasury burn total initially equals zero.
3. Confirm `AI_EARN_ADMIN_EMAIL`, the single primary staff row and the current platform account refer to the intended identities. The platform account must be separate from the primary personal account. No new account or initial funding is created by this migration. **The source is an ordinary `auth.users` wallet identity: the new endpoints do not revoke its pre-existing owner-level wallet access. Before production, disable interactive treasury access and block ordinary financial actions using the existing account-enforcement controls.** Existing withdrawals explicitly check `admin_user_is_restricted`; confirm every enabled ordinary debit path in staging. The database audit verifies that a restricted treasury identity can still receive fees and be managed by the authorized primary admin. No existing account's authentication or enforcement state was changed automatically.
4. Test actual Supabase MFA/session forwarding, grants and timestamped AMR claims in staging. Custom token hooks must preserve detailed MFA timestamps. Direct unauthenticated, moderator and service-role mutation calls must remain denied.
5. Exercise small staging transfers/burns using authorized test balances, receipt recovery and concurrent exceptional refunds. Confirm the primary's ordinary personal wallet works under existing user rules.
6. Inspect the existing public minted/burned and roadmap supply endpoints after each staging operation. The new burn source must remain included in any later replacement of `get_public_diamond_totals()`.
7. Confirm the staff audit constraint remains unchanged and new ordinary campaign events are routed into the immutable user audit table. Do not rewrite historical admin logs.
8. Review the two baseline regression failures and complete live integration/load checks before production signoff. Production-scale performance and live Netlify/Supabase requests were not exercised by local fixtures.

No new external credentials are required. The feature reuses the existing Supabase configuration, trusted primary identity and authenticator enrollment. No push, merge, deployment or production migration has been performed.
