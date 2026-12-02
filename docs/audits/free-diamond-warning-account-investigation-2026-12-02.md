# Free Diamond warning account-specific investigation

**2 December 2026 · Read-only production RPC and transaction review · No production writes**

## Finding

The first UUID provided earlier belonged to a different account. The corrected UUID matches the screenshot. I reran the account-scoped production queries for that UUID.

At `2026-12-01 23:49:45 UTC` (`2026-12-02 00:49:45` in Africa/Lagos), the installed production entitlement RPC returned:

| Field | Production response |
|---|---:|
| Free rolling 30-day cap reached | `true` |
| Free rolling capacity remaining | 0 Diamonds |
| Free daily reward potential | 0 Diamonds |
| Daily chats used / limit | 4 / 7 |
| Free next eligibility estimate | `2026-12-04 15:17:29.645 UTC` (Dec 4, 4:17:29 PM Lagos) |
| Current live Free reward reservations | 0 |

The live Free policy is 7 chats/day, 7 Diamonds/day, and a 210 Diamond rolling 30-day cap. The screenshot’s warning, zero reward budget, daily usage, and estimate all match the current authoritative RPC. **The user is genuinely at the Free rolling reward cap.** Remaining daily chats are independent and remain available; they can complete with zero Free Diamonds.

## Qualifying rewards

The current SQL calculation found exactly **210 qualifying Diamonds across 210 completed Free allocations** in the rolling window. There were no qualifying legacy Free-chat rows and no live reward reservations. Every qualifying allocation contributed one Diamond.

| UTC completion dates | Completed allocations / Diamonds per day |
|---|---:|
| Nov 4–12, 2026 | 10 each day |
| Nov 13–28, 2026 | 7 each day |
| Nov 29, 2026 | 6 |
| Nov 30, 2026 | 2 |

The first qualifying allocation completed Nov 4 at `15:17:29.645 UTC`. Its privacy-safe request reference is `095235bc328c21070aab5456e9232a5f`; it awarded 1 Diamond. The last qualifying allocation completed Nov 30 at `09:50:19.184 UTC`. No chat contents, email, username, balance, payment details, or raw request identifiers were queried for this report.

## Estimate verification

Because the rolling total equals the cap exactly (210), capacity returns as soon as the first qualifying Diamond leaves the window. The installed function uses the exclusive rolling-window rule `completed_at + 30 days + 1 microsecond`.

For the earliest allocation:

`2026-11-04 15:17:29.645 UTC + 30 days + 1 microsecond = 2026-12-04 15:17:29.645001 UTC`

That is Dec 4 at 4:17:29.645 PM in Africa/Lagos. PostgreSQL returned the same timestamp in `freeNextEligibleAt`. The screenshot displays seconds without milliseconds, so its estimate is accurate. At that time this one Diamond expires from the rolling total, leaving 209/210 and restoring reward eligibility. The warning should then disappear on entitlement refresh. There is no fixed date or frontend eligibility calculation.

## Previous fix and backend review

The previous migrations `202612010001_chat_allowance_independent_of_reward_capacity` and `202612010002_ignore_expired_chat_reservations_in_entitlements` are present in production migration history. The linked project is PostgreSQL 17.11. The installed entitlement and reward-bucket functions are SECURITY DEFINER with fixed search paths; the relevant execution grants are limited to `service_role`.

The previous fix separated chat admission from Free reward capacity and stopped expired reservations from inflating daily chat usage. It did **not** bypass, reset, or weaken the rolling reward cap. The current screenshot is not evidence of that fix failing: it reflects 210/210 qualifying Diamonds, while daily chat usage is 4/7. Source review confirms the reward warning uses the backend `freeRollingCapReached` field and the chat badge uses authoritative reward potential. No duplicate frontend rolling-cap calculation was found.

## Regression coverage and validation

- Browser tests cover the screenshot state (4/7 daily chats, zero reward capacity, warning and “No eligible rewards remaining” badge), then an authoritative response with remaining capacity (warning removed, badge changed, chat still enabled). Playwright passed **46/46** against a local production-mode server with API fixtures.
- The disposable PostgreSQL harness covers both 4/7 cases: cap reached at 210/210 and capacity available at 205/210. It checks zero-Diamond chats, exact `completed_at + 30 days + 1 microsecond` estimate behavior, and staggered transaction expiry. It was syntax-checked, but could not run locally because the fixed disposable PostgreSQL socket `/tmp/free-policy-pg/.s.PGSQL.55479` is absent.
- Focused Free policy, subscription (14), allocation (5), migration-contract (9), idempotency, and chat tests passed. Lint, typecheck, production build, browser tests, and `git diff --check` passed.
- The live production RPC and read-only transaction aggregation were executed against the corrected UUID. They matched each other and the screenshot. No production writes, migrations, or deployment were performed.

## Conclusion

**The screenshot warning is correct. The Dec 4 estimate is accurate.** The original contradictory conclusion resulted from querying the wrong UUID; that conclusion has been superseded by this corrected account-specific review. No backend or frontend eligibility change is warranted. Free reward eligibility should return automatically at the computed expiry, while the remaining daily chats remain usable. No production data was changed.
