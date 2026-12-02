# AI EARN Free reward warning investigation

**2 December 2026 · Source review and local regression validation · No production database access**

## Findings

The warning is rendered by `FreeRewardNotice` in `src/components/App.tsx` on the dashboard and plan pages. The Full Chat page does not render this monthly warning. It is driven by the `freeRollingCapReached` field returned from `get_authoritative_chat_entitlements`; the frontend does not calculate the 30-day cap or store this flag in local storage.

The database calculation lives in `202611110005_released_reward_capacity.sql`. It derives Free capacity from completed legacy Free rewards and completed or still-live Free allocations in the rolling 30-day window. Reservations older than two minutes do not consume this cap. Zero-Diamond completions are stored with zero reward and `free_reward=false`, so they do not increase Free reward history. The chat-allocation migration `202612010001_chat_allowance_independent_of_reward_capacity.sql` changes daily chat admission; it deliberately does not reset or bypass reward eligibility.

The warning in the screenshot is therefore **consistent with a genuinely exhausted Free reward cap**, rather than evidence that chat access remains blocked. A non-null `freeNextEligibleAt` is calculated from completed reward events and the policy cap. The screenshot’s value suggests the backend found enough recent completed Free rewards to exhaust that cap. I cannot confirm the specific account’s rows because production database access is unavailable.

I found a related backend defect: `get_authoritative_chat_entitlements_policy_base` counted every `reserved` chat request in `dailyChats`, including abandoned reservations older than the two-minute reservation lifetime. If a release failed, that could leave the dashboard’s daily chat usage inflated. The new migration `202612010002_ignore_expired_chat_reservations_in_entitlements.sql` wraps the existing authoritative entitlement RPC, preserves its reward, paid-plan, and bonus fields, and replaces `dailyChats` with a count of completed requests plus current reservations only. It does not modify reward history, balances, subscription state, or chat access limits.

## Refresh behavior

The API calls `get_authoritative_chat_entitlements` with `Cache-Control: no-store`. The frontend fetches the `chat` section with `cache: 'no-store'`; it refreshes after chat completion, on focus/visibility/online events, and when `freeNextEligibleAt` or a live reservation deadline expires. `readChatAllowance` keeps the warning state only until the backend-provided validity deadline. When the backend reports that Free capacity has returned, the warning disappears on that refreshed response.

The dashboard warning now explicitly says the rolling limit affects Diamond rewards, not remaining daily chats. Daily chat exhaustion is a separate, authoritative state and displays the daily Free chat limit card. Paid reward capacity remains independent of Free eligibility.

## Regression coverage

- The Playwright suite now checks that the Free warning persists across refresh while daily chats remain, disappears after the backend entitlement changes to eligible, and remains separate from the daily chat limit card.
- The PostgreSQL integration harness now includes checks for expired reservations, zero-Diamond chat at an exhausted Free cap, restoration after rolling-window expiry, the exact 30-day boundary, and daily chat exhaustion independent of the Free reward cap. Its fixture applies the reward-policy migration plus the recent chat-allocation and stale-reservation migrations; it does not replay the complete repository history or the later Crown bonus migration.
- The migration contract test checks that the new RPC delegates to the prior authoritative response, counts only completed and live reservations, preserves the daily reset boundary, and remains service-role-only.

## Results and limits

- Passed: lint, typecheck, production build, subscription tests (14), allocation tests (5), migration contract tests (9), chat/idempotency/free-policy tests, and Playwright (45/45) against a local production-mode server with API fixtures.
- PostgreSQL runtime tests could not run. The environment has `psql` but no PostgreSQL server binaries or local server. The Docker client cannot reach a daemon. The guarded harness fails because `/tmp/free-policy-pg/.s.PGSQL.55479` is absent. No SQL execution result is claimed; the isolated harness chain also needs to be extended to replay the full repository migration history and Crown bonus migration before its results can stand in for production dependencies.
- Production schema and the screenshot account cannot be inspected without a dedicated read-only production Postgres connection or schema-only catalog output. To verify this account, the needed private aggregate is: current Free policy cap/version; sums of completed Free rewards grouped by completion time and legacy/allocation source; current live reservation totals and timestamps; and the entitlement RPC result (`freeRemainingThirtyDayCapacity`, `freeRollingCapReached`, `freeNextEligibleAt`, `dailyChats`, and `dailyChatLimit`). Do not provide user rows, balances, or credentials in chat.
- No production connection, migration, deployment, or record modification was performed. Production readiness remains unverified until the new migrations are executed and reviewed against production schema in a disposable PostgreSQL environment.
