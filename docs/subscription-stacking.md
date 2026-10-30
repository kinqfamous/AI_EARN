# Stacked subscription entitlements

The entitlement engine sums daily chat allowances across up to three different active paid tiers. The Free tier is a fallback only when no paid subscription is active. Reward contributions sum independently across active subscriptions with remaining capacity. A contribution is capped by the smaller of the plan rate and the subscription's remaining 30-day capacity.

The plan rates required by the stacking examples are Starter 1, Basic 1, Pro 2, Business 3, and Elite 4 diamonds per eligible chat. The 30-day capacities in the current configuration are `daily allowance × reward rate × 30`. They must be treated as versioned server configuration before production launch.

Eligibility is evaluated at the authoritative server completion timestamp of a successful Gemini response. If a subscription expires during generation, it does not contribute to that completed response. Daily usage is account-wide: one completed prompt consumes one chat regardless of the number of reward contributions. Buying or expiring a subscription never resets that UTC-day counter.

`supabase/migrations/202610300001_stack_subscription_rewards.sql` provides the proposed Supabase transaction contract. It locks eligible subscription rows, inserts at most one ledger entry for each `(chat_request_id, subscription_id)`, updates each subscription cap, and adds the combined total to the wallet once. Row locks and unique constraints make duplicate and concurrent calls idempotent.

The migration is not applied and the Gemini route does not call the function yet. This repository has no configured Supabase project, authenticated server user, service-role client, or authoritative chat reservation. Until those exist, the browser UI remains a clearly labelled Free-tier demo and is not a secure ledger. Connect Supabase Auth, apply and review the migration in staging, reserve daily usage before the Gemini call, and invoke the reward function with the authenticated user ID only after a complete eligible response.
