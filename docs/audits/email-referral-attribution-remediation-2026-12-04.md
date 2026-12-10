# Email Referral Attribution Remediation

**Date:** 2026-12-04  
**Scope:** Email signup and confirmation attribution, the authenticated attribution client/API, Google onboarding outcome handling, regression tests.  
**Production state:** No production database, account, referral, balance, or deployment state was read or changed. The new migration was not applied.

## Root cause

Email signup retained the optional referral code in auth metadata, but the post-confirmation callback discarded the attribution response. The client had no visible outcome or retry action. A rejected code and a transient failure therefore looked the same as successful attribution. Google onboarding also treated a rejected optional code as an onboarding failure.

## Changes

- `src/lib/client/referral-attribution.ts` now maps authoritative RPC reasons to explicit outcomes, deduplicates in-flight requests, caches resolved results, retains pending codes in browser session storage, and provides an explicit retry. Retries send only the referral code under the verified user’s bearer session; user and referrer identity remain database-derived.
- `src/components/App.tsx` removes the ignored callback request and surfaces attribution results in a branded, accessible status notice. Email signup reports account creation separately from referral status and keeps metadata as the fallback until verification. Confirmed rejections allow correction. An uncertain result requires retrying the original code first. Success is shown only after the server confirms it.
- `src/app/globals.css` styles the status and retry control for desktop and mobile.
- `src/app/api/auth/google/route.ts`, `src/lib/supabase/google-auth.ts`, and `src/components/GoogleOnboarding.tsx` return and display referral outcomes separately from account readiness. Invalid optional codes reach the database for authoritative classification. A repeated Google completion can resolve a possibly committed attribution as already recorded.
- `supabase/migrations/202612040002_google_referral_attribution_outcomes.sql` updates Google completion so an optional attribution rejection or exception does not roll back account setup. It reports the referral outcome while reusing `commit_referral_attribution` for ownership, limits, and uniqueness.
- Added `tests/email-referral-attribution.test.mjs`; updated Google API/database contract tests and the referral client performance tests for explicit outcomes and retry behavior.

## Outcome handling

| Server result | User experience |
| --- | --- |
| `ATTRIBUTED` | “Referral successfully recorded.” |
| `ALREADY_ATTRIBUTED` | Shown as already recorded; no new relationship is created. |
| `INVALID_CODE` | Explains no referral was recorded and allows correction. |
| `SELF_REFERRAL` | Explains self-referral is not allowed and allows correction. |
| `REFERRER_LIMIT_REACHED` | Explains the limit and allows another code to be checked. |
| `ATTRIBUTION_LOCKED` | Explains that a different referrer is already recorded; no code change is offered. |
| Network, timeout, API error, or unknown result | Says the referral is unconfirmed, retains the pending code, and offers retry of that same code first. |

The database RPC remains authoritative and atomic: retrying the same code after a lost response returns `ALREADY_ATTRIBUTED`; another referrer cannot replace an existing relationship. No commission, membership limit, reward settlement, or Diamond logic changed.

## Verification

- `npm run test:referrals` — passed (8 tests).
- `npm run test:referral-settlement` — passed (5 tests).
- Email attribution regression tests — passed (5 tests).
- Google auth tests — passed (7 tests).
- Referral client performance tests — passed (2 tests).
- Email confirmation, auth flow, auth session, terms acceptance, and Supabase server-auth tests — passed (12 tests total).
- `npm run lint` — passed.
- `npm run typecheck` — passed.
- `npm run build` — passed.
- `git diff --check` — passed.

The disposable PostgreSQL integration test was not run: `pg_isready` found no local PostgreSQL server. The revised Google SQL behavior therefore has contract coverage but was not executed against PostgreSQL in this workspace. Apply the new migration through the normal reviewed migration process before relying on the updated Google outcome contract in a deployed environment.

## Remaining limitations

The retry flow depends on a valid authenticated Supabase session. If browser storage is unavailable, the email referral code remains available from signup auth metadata, while in-memory feedback remains available only for the current page session. Production migration state and live behavior remain unverified.
