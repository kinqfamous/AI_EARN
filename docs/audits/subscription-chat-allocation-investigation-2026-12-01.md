# Subscription renewal and daily chat allocation investigation

**1 December 2026 · Repository investigation and local regression checks · Production data review pending database access**

## Finding

The confirmed code defect was coupling the chat quota to Diamond reward capacity after the reward policy activation. In `reserve_eligible_chat_request`, the system calculated the configured Free plus active-plan daily chat slots, wrote the reservation, then raised `Free rolling reward cap reached` or `Reward capacity exhausted` when `assign_subscription_reward_bucket` could not find an awardable bucket. The API mapped those exceptions to HTTP 429, so exhausted rewards blocked otherwise available chats. The same reward-capacity count was also used by the frontend to disable sending and report remaining chats.

This directly explains how a Free member could be locked out while their daily quota remained, and how a rolling 30-day Diamond cap could extend that lockout until older reward history expired. It could also make a user appear to have only a small number of chats left when reward capacity was lower than daily slots. The specific reported “one chat” and “four days” outcomes require per-user production history to verify; they cannot be inferred from source code alone.

## Lifecycle and quota behavior reviewed

- Paid subscription rows store an exact 30-day period (`expires_at = activated_at + interval '30 days'`). Entitlement checks use `activated_at <= database time < expires_at`; they do not wait for the hourly expiry job. Day 30 is the exclusive expiration instant.
- Payment verification creates subscription rows from the verified plan version and activation time. The subscription management RPC expires due rows before creating a new same-tier subscription. Existing subscription and reward records are append/history oriented; the fix does not rewrite them.
- The current purchase RPC rejects buying a tier that is still active (`That paid plan tier is already active`). There is no auto-renewal path in the inspected code. A same-tier restart after expiry creates a new 30-day period from the new activation time. Early renewal is therefore not an existing supported rule, and this change does not invent an extension or overlap policy.
- `netlify/functions/expire-subscriptions-scheduled.mjs` calls the `expire-subscriptions` Supabase Edge Function hourly. That function invokes `expire_due_subscriptions` and then records reward-policy activations. The expiry operation updates only rows whose `expires_at <= now()`, so it is safe to repeat. Production scheduler history was unavailable for review.
- Daily quotas use UTC date boundaries and per-user `chat_reward_requests` records. The reserve RPC serializes each user with an advisory transaction lock. Active distinct paid plan slots are added to Free slots according to the existing reward policy; paid subscriptions are individually filtered by their exact activation and expiration timestamps.
- Multiple active paid tiers are summed within the existing limit of three. An expired tier is excluded while any other active tier remains. No separate daily reset cron is required; UTC date-scoped usage naturally starts a new count.
- `complete_eligible_chat_reward` already supports a valid reservation with no reward allocation and completes it with zero Diamonds. The failure was earlier: reservation raised and rolled back before that path could be used.
- The user-facing gate is `POST /api/chat` (`src/app/api/chat/route.ts`): it calls `reserve_eligible_chat_request` and mapped the reward-cap exceptions to `FREE_ROLLING_CAP` or `REWARD_CAPACITY_EXHAUSTED` responses. The scheduled expiry runner is `netlify/functions/expire-subscriptions-scheduled.mjs` (hourly), which calls `supabase/functions/expire-subscriptions/index.ts` and `expire_due_subscriptions`. The chat UI gate and remaining count are in `src/components/App.tsx`; allowance parsing and the Free prompt are in `src/lib/subscriptions/free-chat-upgrade.ts`.

## Changes made

- Added migration `202612010001_chat_allowance_independent_of_reward_capacity.sql`. It keeps the per-user lock, idempotency, stale reservation recovery, active subscription checks, UTC reset boundary, and daily quota enforcement. Reward allocation is attempted after the chat reservation, but a missing reward bucket no longer rejects the chat. A completed unrewarded chat remains recorded and counts against the normal daily allowance.
- Updated `src/lib/subscriptions/free-chat-upgrade.ts` so the displayed remaining chats and Free exhaustion prompt follow `dailyChatLimit - dailyChats`, not remaining Diamond reward slots. A rolling reward cap no longer presents as a chat lockout.
- Updated `src/components/App.tsx` so the composer disables sending only when the daily chat allowance is used.
- Added reservation policy regression checks and extended chat flow/entitlement tests to cover reward capacity exhaustion while chat remains allowed.

No subscription period, plan price, allowance, reward rule, Diamond balance, payment record or user row was modified. The new migration changes only RPC behavior and is not deployed by this repository change.

## Validation

- Passed: policy SQL contract checks, subscription entitlement and allocation suites, and day-29/day-30/restart boundary tests (21 tests across these suites).
- Passed: `node --experimental-strip-types tests/free-chat-upgrade.test.mjs` (20 tests).
- Passed: `node --experimental-strip-types tests/chat-idempotency.test.mjs` (1 test, including unrewarded chat completion and duplicate request rejection).
- Passed: `npm run typecheck` and `git diff --check`.
- Not run: production database inspection, production SQL execution, scheduler/log review, and live account scenarios. No production credentials or records were accessed in this workspace. Confirm migration deployment and inspect privacy-safe aggregates/logs before asserting affected-user counts or exact individual wait durations.

## Production follow-up needed

Review aggregate counts of chat reservation failures tagged `free_cap` and `reward_capacity`, current and historical policy activation dates, scheduled function execution outcomes, and de-identified subscription boundary cases. If the production database has already recorded `DAILY_CHAT_LIMIT` or other errors after the new migration is deployed, investigate those separately; the code fix does not establish that the reported users have no concurrent provider, account, or scheduler issue.
