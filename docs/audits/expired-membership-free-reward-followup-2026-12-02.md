# Expired membership and Free reward follow-up

**2 December 2026 · Read-only account evidence review and local UI clarification · No production writes**

## Finding

The supplied screenshot is consistent with Free fallback and genuine Free rolling-cap exhaustion. The corrected account-specific production review already recorded in [the account investigation](free-diamond-warning-account-investigation-2026-12-02.md) queried the entitlement RPC and qualifying allocations read-only: Free rolling capacity was 0/210, Free daily reward potential was 0, live Free reservations were 0, and the backend's next eligibility estimate was `2026-12-04 15:17:29.645001 UTC`. It found 210 qualifying completed Free Diamonds in the 30-day window. The screenshot's warning and zero chat reward budget therefore describe the current Free bucket; they do not show the expired paid plan consuming or blocking that bucket.

The screenshot shows 2/7 daily chats. The earlier account snapshot recorded 4/7 at its query time. Daily usage is a changing point-in-time counter, so those values are not treated as a backend/frontend mismatch. Both show remaining Free chat allowance. The screenshot's active-paid-plan count of zero and the authoritative Free fallback indicate the effective transition has occurred. The earlier account report does not include the account's raw prior subscription row, exact expiry timestamp, renewal/cancellation records, or the present-day RPC result; those details cannot be independently re-queried from this workspace because it has no account-bound production session or connected read-only database tool. No production account data was modified.

## Why “Earned today +1” can coexist with a zero chat reward budget

The dashboard's daily total is assembled from confirmed activity across several sources: paid chat ledger entries, Free chat allocations, referral rewards, and positive admin adjustments (including Social Task rewards). The separate `dailyDiamondPotential`/chat reward budget is only the reward capacity for eligible chats under the current active membership policy. A credit from a different source, or a paid chat completed before subscription expiry, can therefore appear in the daily total while current Free chat rewards are zero. The screenshot alone does not identify which source supplied its +1, so no account-specific source is claimed.

The dashboard now labels this as **Total Diamonds credited today** and states that all earning sources are included. The chat line is **Remaining chat reward budget**. This clarifies the distinction without changing reward accounting or eligibility.

## Expiry, reward history and refresh behavior

Entitlement resolution uses subscription status, activation time and exclusive `expires_at > server time`. The hourly expiry worker is for status cleanup/notifications; it is not required for a paid entitlement to stop applying. The authoritative entitlement call falls back to Free when no paid subscription is active. Existing paid allocations remain attached to their paid subscription history; they are not deleted, reset or transferred into the Free bucket. The Free rolling calculation uses Free reward history and live Free reservations independently.

Free eligibility returns when the backend's rolling calculation sees capacity again. The estimate is derived from reward timestamps and policy, and the browser's entitlement validity deadline includes `freeNextEligibleAt`; at that boundary the client requests fresh server entitlements. Focus, visibility, connectivity and subscription-change events also refresh the snapshot. The warning is intentionally visible while the authoritative Free cap is exhausted, then disappears when a refreshed RPC reports capacity. The chat badge is likewise driven by backend `dailyDiamondPotential`.

Daily chat allowance is calculated from daily usage and the configured current limit, independently of reward capacity. The prior implementation changes in the shared workspace enforce that rule in both the reservation RPC and client composer. A successful zero-reward chat still consumes one permitted daily chat and settles for zero Diamonds. If new Free capacity is available, the normal reservation and settlement path can award under the current Free policy.

## Validation and limits

Locally passed: Free chat UI/allowance tests, 14 subscription entitlement tests (including expiry boundary, automatic Free fallback, post-expiry restart, stacked tiers and all six plan rows), subscription migration contracts, chat/idempotency tests, reliability route tests, typecheck, lint, build, and `git diff --check`.

The browser regression suite includes automatic refresh at subscription expiry and at `freeNextEligibleAt`, warning dismissal after server eligibility changes, the exhausted-cap screenshot state, and the all-source versus chat-budget labels. It could not run in this environment: the `playwright` package is absent. The guarded SQL harness could not run because `/tmp/free-policy-pg/.s.PGSQL.55479` has no local PostgreSQL server. No production migration or deployment was performed. SQL runtime validation of the complete migration chain remains a release prerequisite.
