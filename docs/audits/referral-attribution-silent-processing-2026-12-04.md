# Referral Attribution Silent Processing — 2026-12-04

## Root cause

Referral attribution outcomes were being carried into application UI state and rendered by a global dashboard notice. The success result could also remain in browser storage, so it resurfaced after refresh or session restoration. Attribution was attempted by onboarding flows as well as the authenticated app, which made it possible for a successful signup result to become a persistent application message.

## Implementation

- Removed the global referral notice and all referral outcome rendering from `App.tsx` and Google onboarding. The email signup referral field no longer promises or reports an attribution outcome.
- Removed the email signup inline attribution request. Email signup retains its referral code in auth metadata; the authenticated app silently submits it after a usable session is available.
- Kept the authenticated `/api/referrals/attribute` route and `commit_referral_attribution` RPC as the source of truth. Structured outcomes remain internal for state, retry decisions, and diagnostics.
- Retained pending codes in session storage until a terminal outcome. Temporary network/API failures retry internally, at most three times per submission wave and five total attempts. A future auth/session restoration can resume an unfinished attempt within that bound.
- Repeated attempts use the same code and authenticated API. The RPC remains responsible for detecting an existing attribution and enforcing the one-referrer/idempotency invariant.
- Google account completion reports referral outcomes internally and continues account setup even when optional referral attribution fails. A temporary outcome is retained for the authenticated background retry.
- Removed legacy `aiearn-referral-result:<userId>` success-notice storage on state reads/writes. The replacement local storage entry contains only the structured internal outcome, reason, code, and bounded attempt count; it is never rendered.
- No referral relationship, reward, commission, settlement, balance, or production data was changed. No database migration or deployment was performed for this UI cleanup.

## Files changed for silent processing

- `src/components/App.tsx`
- `src/components/GoogleOnboarding.tsx`
- `src/lib/client/referral-attribution.ts`
- `src/lib/supabase/google-auth.ts`
- `src/app/api/auth/google/route.ts`
- `src/app/globals.css`
- `tests/email-referral-attribution.test.mjs`
- `tests/performance-optimization.test.mjs`

The Google onboarding completion RPC migration and its tests were part of the existing uncommitted referral-attribution remediation work; this task did not apply it to any database.

## Verification

- `tests/email-referral-attribution.test.mjs`: 6 passed.
- `tests/performance-optimization.test.mjs`: 2 passed.
- `tests/google-auth.test.mjs`: 7 passed.
- `tests/auth-confirmation.test.mjs`: 2 passed.
- `npm run lint`: passed with no ESLint warnings or errors.
- `npm run typecheck`: passed. An initial run raced `next build` while Next regenerated `.next/types`; rerun after build completed passed.
- `npm run build`: passed.
- `git diff --check`: passed.

