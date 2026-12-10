# Referral Count Leaderboard Implementation

**Date:** 2026-12-04  
**Scope:** A separate read-only Operations Center report for valid attributed account counts.  
**Production state:** No production database, account, referral, balance, or deployment state was read or changed. Migration `202612040003_admin_referral_count_leaderboard.sql` was not applied.

## Result

Added **Admin → Operations Center → Referral Count Leaderboard** as a separate view. The existing **Referrals** page remains the earnings ledger for commission events, rates, Diamond amounts, and settlement statuses. The existing **Verified Users Leaderboard** also remains unchanged.

The new report counts active rows from `public.referral_relationships`; it does not use commission events or Diamond earnings. Invalidated relationships are excluded. The existing unique constraint on `referred_user_id` ensures an account cannot be counted under multiple referrers, and the self-referral constraint remains authoritative.

## Periods and verification

- **Daily:** Relationship `attributed_at` falls in the current UTC day.
- **Weekly:** Relationship `attributed_at` falls in the current UTC Monday-to-Monday interval, displayed as Monday through Sunday.
- **All Time:** All active referral relationships.
- Verification is read from `auth.users.email_confirmed_at`. Each selected period forms an attribution cohort; verified and unverified counts reflect each referred account’s current confirmation status. A delayed confirmation changes the verified split and rate without changing the cohort’s total or period.

Rows rank by total qualifying referrals, then verified referrals, then username and a stable internal account key. The key is not returned. Results include rank, username, total, verified and unverified counts, verification rate, and latest qualifying attribution date. Summary figures use the same selected period. Server-side aggregation returns 25 referrers per page; no email, UUID, or referral code is exposed.

## Files changed

- `supabase/migrations/202612040003_admin_referral_count_leaderboard.sql` — service-role-only reporting function, UTC cohorts, aggregation, stable ranking, and server-side pagination.
- `src/app/api/admin/operations/referral-counts/route.ts` — GET-only endpoint using the existing management-context authorization and reporting environment gate.
- `public/admin-operations-center/index.html` and `public/admin-operations-center/live.js` — separate navigation item, period controls, summary cards, paginated table, UTC date display, and empty/error states.
- `tests/admin-operations-contract.test.mjs` and `tests/admin-endpoint-auth.test.mjs` — reporting, authorization, and pagination contracts.
- `tests/referral-count-leaderboard-db.test.mjs` — optional disposable PostgreSQL coverage for periods, tie-breaking, verification changes, uniqueness, invalidation, pagination, and empty results.

No referral relationship, balance, commission calculation, membership limit, settlement record, or earnings page was modified.

## Verification

- Operations contract tests — passed (9 tests).
- Admin endpoint authorization tests — passed.
- `node --check public/admin-operations-center/live.js` — passed.
- `npm run lint` — passed.
- `npm run typecheck` — passed.
- `npm run build` — passed.
- `git diff --check` — passed.
- PostgreSQL integration test — skipped because no disposable test database socket and port were configured; `pg_isready` found no local server. The test harness is available at `tests/referral-count-leaderboard-db.test.mjs`.

The migration and data calculations therefore have contract coverage, but this workspace did not execute the function against PostgreSQL or a browser. Apply the migration through the normal reviewed migration process before enabling this endpoint in a deployed environment.
