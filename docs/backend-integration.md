# AI EARN backend integration notes

The application has a development-only server route for Gemini chat. Repository inspection found no connected Supabase project or authenticated app session. Do not treat local browser state as trusted identity, quota, membership, diamonds, payments, or withdrawals. Withdrawal database procedures, APIs, and gated UI are now defined in `docs/withdrawals.md`; they remain unavailable in the current demo until Supabase Auth and a database are connected. See `docs/gemini-chat.md` for chat setup and security boundaries.

## Supabase data model to implement

Use Supabase Auth as the identity source. Store all USDC values as integer base units (USDC has six decimals) and diamond values as integers.

| Table | Core columns and constraints |
| --- | --- |
| `profiles` | `user_id` primary key referencing `auth.users`, username unique, display fields, timestamps |
| `membership_plans` | Stable plan ID, name, monthly price in USDC base units, diamonds per eligible chat, daily chat limit, enabled flag, version and audit timestamps |
| `user_subscriptions` | User, plan, status, start/end timestamps, renewal state; indexes by user and active status |
| `conversations` | User owner, title, timestamps; RLS owner check |
| `messages` | Conversation and user owner, role, content, provider request ID, status, timestamps; unique provider request ID where present |
| `daily_chat_usage` | User, UTC date, reserved/completed count, plan snapshot, unique `(user_id, utc_date)` |
| `diamond_ledger` | Append-only unique event ID, user, event type, signed integer diamond amount, source/reference, metadata, timestamp |
| `diamond_balances` | User primary key, available/reserved integer totals, updated timestamp; maintained only by trusted database procedures |
| `payment_intents` | User, plan snapshot, expected USDC base units, recipient and mint configuration version, state, unique allocation/reference |
| `crypto_payments` | Unique transaction signature, intent, sender, recipient, mint, amount base units, finalized slot, verification and approval status |
| `withdrawal_requests` | User, reserved diamonds, approved redemption-policy version, destination wallet, status, timestamps |
| `admin_audit_logs` | Admin user, action, target, before/after JSON, timestamp, request context |

Enable RLS on every user-owned table. Policies should bind reads and writes to `auth.uid()`. Users must never insert ledger entries or mutate balance rows directly. Admin policies must check a trusted server-managed role claim; never accept a client-provided `is_admin` value.

## Atomic server procedures

- Reserve one daily chat quota slot in a database transaction before calling the AI provider. Return a unique server request ID; enforce one reservation per request ID.
- On successful, eligible completion, finalize the usage reservation and append a unique ledger event in the same transaction. Failed, empty, duplicate, ineligible, or over-budget events must not credit diamonds. Release reservations on failed AI calls.
- Derive the plan rate and daily earning cap from the server-side plan snapshot. Treat plan configuration changes as versioned and auditable.
- Verify finalized Solana transactions on the server against the configured native USDC mint, amount, recipient, and unique payment intent. Require administrator approval before activating a 30-day subscription.
- Redeem only under an enabled and funded policy. Reserve diamonds and create the withdrawal request atomically; settle or release the reservation through audited state transitions.

## Current frontend behavior

`src/lib/config.ts` is the single source for six demo plan tiers. `src/lib/mock-services/reward-engine.ts` produces in-memory demo events only after completed chat responses. The client-side quota is a UI preview and can be bypassed. Diamond balance is session-only. Payment status is a local simulation and does not activate a subscription. Gemini chat calls run through `POST /api/chat` in development mode only. The initial redemption rate is 100 diamonds per USDC, held as an unpublished draft; redemption remains disabled because no authenticated payout infrastructure or funded reserve exists. See `docs/redemption-integration.md` for rate versioning, quote locking, reservation, payout verification, and burn requirements.

No admin controls are exposed in the UI: without authenticated, server-verified admin roles, a client-only admin screen would be insecure. Implement the admin console after the trusted role and audit APIs exist.
