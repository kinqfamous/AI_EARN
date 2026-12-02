# Platform-wide Free Diamond eligibility audit

**2 December 2026 · Read-only production audit · No production writes or deployment**

## Result

The production entitlement RPC reported 253 Free fallback accounts at `2026-12-02 00:01:55 UTC`. Of these, 251 had positive rolling 30-day reward capacity and two were genuinely at the 210-Diamond cap. Nine accounts were approaching the cap, using the audit grouping of at least 80% consumed (42 or fewer Diamonds remaining). No mismatch was found between the RPC's Free cap flag and its returned remaining capacity.

The two capped accounts had next-eligibility estimates within seven days (`2026-12-02 08:22:59.458001 UTC` and `2026-12-04 15:17:29.645001 UTC`). Both had daily chat allowance available just after the UTC reset. Daily chats and Free Diamond eligibility are independent. One currently capped Free user completed seven zero-Diamond chats in the last 30 days, demonstrating that chat completion can continue after reward capacity runs out.

## Cohort snapshot

| Measure | Count |
|---|---:|
| Registered accounts | 254 |
| Free fallback accounts | 253 |
| Positive Free rolling capacity | 251 |
| At the Free rolling cap | 2 |
| Approaching cap (remaining ≤42/210) | 9 |
| Entitlement flag / capacity mismatches | 0 |
| Active paid accounts with a Free cap flag | 0 |

“Approaching” is a reporting definition for this audit, not a product status. The database does not retain historical entitlement snapshots, so it cannot say how many of the 251 currently eligible accounts had previously been capped and were automatically restored. That historical cohort is unavailable, not zero.

## Cap and restoration behavior

The live Free policy is 7 chats per UTC day, 7 Diamonds of daily reward budget, and 210 Diamonds over the rolling 30-day window. The installed entitlement calculation includes qualifying completed Free rewards and current reservations; it derives the next eligibility time from actual qualifying timestamps. When an earliest qualifying reward ages out, the Free bucket becomes eligible automatically on entitlement refresh. Daily chat allowance remains separately available.

For the screenshot account, the backend returned 210/210 qualifying Free Diamonds, zero Free capacity, daily chat usage 4/7, and next eligibility `2026-12-04 15:17:29.645001 UTC`. The earliest qualifying allocation completed at `2026-11-04 15:17:29.645 UTC`; the window boundary is `completed_at + 30 days + 1 microsecond`, exactly the returned estimate. This is a genuine cap case, not a stale frontend warning. Detailed transaction dates and the privacy-safe request reference are recorded in the [account-specific investigation](free-diamond-warning-account-investigation-2026-12-02.md).

## Evidence limits

All figures come from read-only production RPC and SQL aggregation. PostgreSQL version is 17.11 and migrations through `202612010002_ignore_expired_chat_reservations_in_entitlements` are present. No user records were modified.

Application-host runtime logs were unavailable in this environment. The database does not retain request error codes or AI-provider failure causes, so this report cannot count all transient API errors or prove they never occur. Read-only production hosting logs are needed for that follow-up. See the broader [membership and reward-limit audit](platform-wide-membership-reward-limit-audit-2026-12-02.md) for tier policies, paid subscriptions, reservations, settlement evidence, and the detailed logging limitation.

## Conclusion

The sampled authoritative backend state shows two genuinely exhausted Free accounts, nine approaching accounts, and 251 eligible accounts, with no RPC capacity/flag mismatch. The screenshot's warning and Dec 4 estimate are accurate. No production change is indicated by this audit. The count of users previously restored cannot be recovered without historical snapshots, and full application error rates remain unverified without host logs.
