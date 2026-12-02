# Platform-wide membership and reward-limit audit

**2 December 2026 · Read-only production audit · No production writes or deployment**

## Scope and method

This audit checks the live production entitlement RPC and aggregates reward, reservation, subscription, policy, and request records for the Free, Starter, Basic, Pro, Business, and Elite tiers. All user-facing counts below are aggregates. Account references, where included, are truncated hashes; no credentials, direct user IDs, email addresses, balances, payment data, or chat contents are included.

Production was queried through the linked Supabase project using read-only `SELECT` statements and the installed `get_authoritative_chat_entitlements` RPC. The project runs PostgreSQL 17.11. Migration history includes migrations through `202612010002_ignore_expired_chat_reservations_in_entitlements`. Figures are point-in-time snapshots and daily allowance counts can change at 00:00 UTC.

## Findings

### Current account and entitlement counts

At `2026-12-02 00:11:34 UTC`, the paid-tier recheck found one active paid Starter subscription, no active subscribers in Basic, Pro, Business, or Elite, and no user with more than one active paid plan. The broader user-count snapshot at `00:01:55 UTC` contained 254 registered users: 253 Free fallback accounts and one active paid account.

| Measure | Result |
|---|---:|
| Free fallback accounts | 253 |
| Free accounts with positive rolling reward capacity | 251 |
| Free accounts at the rolling 30-day cap | 2 |
| Free accounts approaching the cap | 9 |
| Active paid accounts | 1 (Starter) |
| Active paid accounts at their tier cap | 0 |
| Active paid accounts with a Free cap flag | 0 |
| Free cap flag / zero-capacity inconsistencies | 0 |
| Users with multiple active paid plans | 0 |
| Active/expired subscription status-time mismatches | 0 |

“Approaching” is an audit grouping, defined here as at least 80% of the 210-Diamond Free cap consumed (42 or fewer Diamonds remaining). It is not a separate application state.

The two genuinely exhausted Free accounts had next-eligibility timestamps within seven days: `2026-12-02 08:22:59.458001 UTC` and `2026-12-04 15:17:29.645001 UTC`. Both had daily chats available immediately after the UTC reset. The second account is the screenshot account; the account-specific transaction proof is in [the corrected investigation](free-diamond-warning-account-investigation-2026-12-02.md). At the earlier pre-reset snapshot its daily allowance was fully used, which is expected to reset at 00:00 UTC.

The database has no durable history of prior entitlement snapshots. Therefore, the number of users who were previously exhausted and then restored cannot be reconstructed. The current 251 eligible Free accounts must not be interpreted as 251 newly restored accounts.

### Paid tier policies and independent bucket checks

The active policy rows were enabled and effective from 13 November 2026. Rolling caps are 30 times each tier's daily Diamond budget.

| Paid tier | Configured daily chats | Daily Diamond budget | Configured rolling 30-day Diamond cap | Active subscribers checked | Exhausted active paid buckets |
|---|---:|---:|---:|---:|---:|
| Starter | 9 | 9 | **270** | 1 | 0 |
| Basic | 11 | 22 | **660** | 0 | 0 |
| Pro | 29 | 86 | **2,580** | 0 | 0 |
| Business | 78 | 310 | **9,300** | 0 | 0 |
| Elite | 132 | 660 | **19,800** | 0 | 0 |

**Every paid tier currently has a configured rolling 30-day cap; none is uncapped.** These active policy rows are enabled and effective from `2026-11-13 00:00 UTC`.

The paid bucket check used the production `subscription_reward_buckets` calculation for each active paid `subscription_id`, then compared it with that user's `get_authoritative_chat_entitlements` response. The one active Starter bucket had cap 270, historical earned 36, outstanding reservations 0, remaining rolling capacity 234, daily earned 0, and 0/9 paid daily slots used. Its authoritative entitlement response contained the same Starter cap, earned amount, and remaining capacity; `policyActive=true`, combined daily chat limit 16 (Free 7 + Starter 9), and combined daily Diamond potential 16. The Free bucket was independently represented and had 150 remaining at that snapshot. No paid bucket was exhausted.

For Basic, Pro, Business, and Elite, production configuration confirms the caps above, and production subscription records show zero active subscribers. Therefore, there is no active production bucket or user entitlement calculation to inspect for those tiers in this snapshot. Their exhausted-active-subscriber counts are zero because there are no active subscribers, not because the system demonstrated behavior at the cap. Likewise, production cannot provide empirical account-level evidence for paid reward exhaustion in these four tiers until they have active subscribers. This report does not use the Free-cap flag to infer paid cap behavior.

There were two expired Starter subscription rows with 530 retained `earned_diamonds` in total. Their 422 completed allocation records (422 Diamonds) remain available as historical records, including 422 in the rolling 30-day interval. Expired subscriptions do not appear as active reward buckets and their historical records did not incorrectly consume the current active Starter or Free bucket.

Production currently has no multi-subscription user, so a real stacked paid account could not be checked in this snapshot. The entitlement implementation sums daily chat limits and daily potential across active plans and calculates paid reward capacity per active `subscription_id`; existing local subscription policy tests cover stacked tiers. No production account currently demonstrates that path.

### Whether paid reward exhaustion blocks chat

**Paid reward-cap exhaustion does not itself block chat in the installed reservation path.** The production `reserve_eligible_chat_request` function checks whether the account has remaining daily chat allowance. Once admitted, it attempts to assign a reward bucket; an exhausted bucket returns no allocation, while the chat reservation remains valid. The completion path supports recording the successful chat with zero Diamonds. Thus, a paid user whose paid cap is exhausted can still chat while their independent daily allowance remains. If the user's daily chat allowance is exhausted, the daily limit still blocks further chats until reset. The daily allowance and reward cap are separate restrictions.

This is verified from the installed production function definitions, inspected read-only in `pg_proc`: both reservation and completion functions are `SECURITY DEFINER`; reservation checks daily allowance and returns the daily-limit result separately, attempts reward assignment, and permits a zero-Diamond reservation; completion records zero Diamonds if no allocation exists while incrementing daily chat usage. There is no active paid user at a cap, so we could not observe a live paid account completing a zero-Diamond chat while paid-exhausted. Production records show seven successful zero-Diamond chats for one currently Free-exhausted account; that is corroboration of the common reward/chat separation, not direct paid-tier exhaustion evidence.

Across all users, the request table contained 7,145 completed, 89 released, and 13 reserved requests; in the last 30 days it contained 6,702 completed, 70 released, and zero reserved. The 13 remaining reserved rows were all older than 30 days. No stale reserved allocation older than two minutes was found. Eight zero-Diamond completed requests in the last 30 days belonged to two users.

For the post-cutover period, positive completed chat requests matched completed reward allocations and eligible earning events; no missing positive allocation or earning event was found. Legacy pre-cutover records are not subject to the new allocation linkage. These checks do not expose user messages.

### Reservation and settlement implementation

The production migration history includes the allowance/reward-capacity separation and expired-reservation correction. The installed reservation flow serializes requests by user, cleans stale reservations, checks daily chat allowance, and can reserve a chat with no reward assignment when the applicable reward bucket is exhausted. A successful completion may therefore settle with zero Diamonds while using a permitted daily chat. The current reservation RPC returns a daily-limit state so stale cleanup can commit; reward exhaustion is not supposed to become a daily-chat rejection.

Legacy error strings for exhausted reward capacity remain in older API fallback handling, but the current installed RPC handles normal exhaustion as an eligible chat with no reward. Static source review and production records support that path. The request tables do not persist API error codes or AI-provider failure causes, so they cannot prove the absence of every transient application error.

## Error logs and evidence limitations

The Supabase CLI installed in this environment does not expose a `logs` subcommand. A Vercel CLI session, Vercel token, project link, or hosting-log connector was not available. `fraud_private.events` contains successful/security event categories, not application exception records; database request and allocation rows also do not store API error reasons.

As a result, this audit cannot produce reliable platform-wide counts for `DAILY_CHAT_LIMIT`, legacy `FREE_ROLLING_CAP` / `REWARD_CAPACITY_EXHAUSTED`, `QUOTA_UNAVAILABLE`, reservation/release failures, or Gemini/upstream AI errors. No failures are inferred from their absence in a table that does not record them.

To complete that part, provide read-only access to the production application host's request and runtime logs (Vercel or the actual host), covering the relevant audit window and searchable by route, status, and error code. No production credentials were included in this report. Supabase database access was not used to change data.

## Decision

The live data confirms all five paid tiers have rolling caps: Starter 270, Basic 660, Pro 2,580, Business 9,300, Elite 19,800 Diamonds. Independent production bucket and entitlement calculations agree for the sole active paid Starter bucket (36 earned, zero reserved, 234 remaining); it is not exhausted. The other four tiers have no active production subscribers, so only their configured limits—not account-level runtime behavior—could be verified. The installed production reservation/completion path allows an admitted chat to complete with zero Diamonds when reward capacity is exhausted; daily chat exhaustion still blocks chat. No active paid cap case exists to confirm that behavior empirically for a paid account.

Separately, two Free accounts are genuinely capped and 251 have positive Free capacity. The screenshot account's warning and Dec 4 estimate are correct against its 210 qualifying completed Free allocations; see the linked account-specific investigation for the transaction timestamp calculation. No Free flag/capacity mismatch was found. These Free results are not used as evidence that paid limits are working correctly.

The evidence does **not** establish that every user-facing request succeeds: application-host error logs were unavailable, and no active multi-tier user exists in production for empirical verification. Therefore, this is a positive database entitlement audit, not a complete production error-rate audit. No code, migration, production record, or configuration was changed.

## Related Free eligibility report

The companion [Free Diamond eligibility audit](platform-wide-free-diamond-eligibility-audit-2026-12-02.md) gives the Free cohort breakdown and emphasizes the rolling-cap restoration limits of the available historical evidence.
