# AI EARN Referral System Comprehensive Audit

**Audit date:** 2026-12-04  
**Scope:** Repository code, migrations, API routes, client flows, worker, and existing tests. This is a code audit; no production database, account, balance, referral, or deployment state was read or changed.  
**Recommendation: APPROVED AFTER FIXES**

The core attribution and reward accounting paths have strong database constraints and transactional controls. The recommendation is conditional because users can add an initial attribution long after registration, the email flow silently ignores rejected attribution, fraud review is not wired to an audited referral invalidation/reversal workflow, and the scheduled SQL path has no per-referrer failure isolation. Historical Free chat reward backfill and production migration/scheduler state also remain unverified.

## System map and authoritative data

| Concern | Authoritative objects |
| --- | --- |
| Referral code | `public.referral_profiles(user_id, referral_code, referral_code_normalized)`; `generate_referral_code()` and `create_referral_profile_for_user()` in `supabase/migrations/202610300002_referrals.sql:5-13,102-137`; code search-path repair in `202610300005_fix_referral_code_search_path.sql:1-24` |
| Attribution | `public.referral_relationships(referrer_user_id, referred_user_id, referral_code_used, attributed_at, status, invalidated_at, invalidation_reason)`; `commit_referral_attribution(text)` in `202610300002_referrals.sql:15-35,181-227` |
| Verified status | `auth.users.email_confirmed_at`. Attribution RPC rejects a null value (`202610300002_referrals.sql:198-199`). Google onboarding additionally validates a Google identity with `email_verified = true` (`202611250002_google_auth_onboarding.sql:30-44`). |
| Eligible earnings | `eligible_chat_earning_events`, created by service-role-only `record_eligible_chat_earning(...)` (`202610300002_referrals.sql:37-47,231-266`) from successful chat reward transactions. |
| Commission | `referral_commission_events`, keyed to a unique source chat request (`202610300002_referrals.sql:63-86`); 1,000 bps and integer fractional units. |
| Settlement and claim | `referral_daily_settlements`, `referral_settlement_sources`, `referral_reward_ledger`; `settle_referral_rewards(date)` is replaced by the source-claiming version in `202611110004_referral_settlement_sources.sql:9-74`; authenticated `claim_referral_rewards()` is finalized in `202611010006_restrict_referral_claims.sql:3-42`. |
| Public-facing routes | `src/app/api/referrals/route.ts`, `src/app/api/referrals/attribute/route.ts`, `src/app/api/referrals/claim/route.ts`, and `src/app/api/auth/google/route.ts`. |
| User dashboard | `ReferralPage` in `src/components/App.tsx:1264-1324`. |
| Scheduled worker | `netlify/functions/settle-referrals.mjs:1-12`, calling `src/lib/referrals/settlement-worker.mjs`. |

## Findings

### High-priority functional defects

#### H1. First attribution has no registration-age limit

**Affected:** `supabase/migrations/202610300002_referrals.sql:181-224`; `src/app/api/referrals/attribute/route.ts:3-11`; `src/components/App.tsx:485-495,783-786`.

The database requires the account to be email verified and prevents changing an existing relationship, but it does not compare `attributed_at` with account creation or verification time. The API accepts the authenticated account's code at any time while no relationship exists. The client normally submits the code captured at signup/confirmation, but this is not enforced by the database.

**Reproduction:** Create and verify an account without a referral code. Later, with that account's bearer token, POST a valid `referralCode` to `/api/referrals/attribute`. If the target referrer has capacity, the relationship is inserted and future eligible chat earnings can generate commissions.

**Impact:** Referral ownership and future reward eligibility can be established retroactively; a user can solicit a code after registration. A competing first attribution is immutable once committed, but the policy does not define an attribution window. Confirm whether delayed first attribution is intended before treating it as an exploitable defect; the implementation currently permits it indefinitely.

#### H2. Email signup silently ignores a rejected referral code

**Affected:** `src/components/App.tsx:1644-1646`; `src/app/api/referrals/attribute/route.ts:7-11`; comparison: `src/app/api/auth/google/route.ts:75-82,95-107`.

The email signup path awaits the attribution request but ignores its response body and status. Invalid, self-referral, full-capacity, or transient failures do not prevent signup and are not shown to the user. Google onboarding instead validates the code and returns `INVALID_REFERRAL`, requiring correction or removal.

**Reproduction:** Register by email with a malformed code or a valid referrer's full allowance. On email verification, `commit_referral_attribution` returns a rejection. Signup still completes and the user is not told that no referral was recorded.

**Impact:** Users and referrers can believe attribution succeeded when it did not. Signup should remain available when an optional code is invalid, but the outcome should be visible and retryable where appropriate.

### Medium-priority issues

#### M1. Referral abuse monitoring does not automatically alter referral eligibility

**Affected:** `supabase/migrations/202611170001_fraud_monitoring_only.sql`; `supabase/migrations/202611200002_independent_fraud_rules.sql:81-107,232`; `supabase/migrations/202610300002_referrals.sql:181-224`.

Fraud rules identify linked accounts and referral activation bursts as signals. The rule text explicitly says referral eligibility is unchanged for linked referrals. In the reviewed migrations there is no application/admin RPC or route that invalidates a referral relationship and writes a corresponding `FRAUD_REVERSAL`; the status and ledger types exist, but no supported operational workflow was found. Settlement continues to process pending commission events regardless of a later relationship invalidation.

**Reproduction:** Generate a suspicious cluster accepted by the monitoring rules. The evidence creates/updates monitoring cases but does not invalidate the referral, stop subsequent eligible commissions, or reverse claimable/credited Diamonds. A privileged operator would need an out-of-band database operation.

**Impact:** Automated signals alone do not prevent reward farming. Manual enforcement exists at the account level, but restriction does not itself revoke referral attribution or reverse pending/claimable rewards. Avoid using IP overlap alone as a fraud decision; the present referral cluster signals combine multiple attributes and are described as monitoring.

#### M2. Historical Free chat commissions are not backfilled

**Affected:** `supabase/migrations/202610300016_free_chat_referral_earnings.sql:1-35`; rollout note `docs/referrals.md:3,10,16`.

The Free reward trigger records eligible chat events prospectively. The migration explicitly leaves previously completed Free rewards untouched and calls for a separate audited reconciliation. Paid chat referral events use the stacked reward path; Free referral tracking was added later.

**Reproduction:** Any eligible referred Free chat reward completed before the Free tracking trigger was installed has no corresponding `eligible_chat_earning_events` or commission event unless reconciled separately.

**Impact:** If such production history exists, lifetime 10% commission totals omit it. Repository inspection cannot establish whether affected production rows exist or whether a reconciliation was performed.

#### M3. A referrer-specific settlement error can abort the entire RPC batch

**Affected:** `supabase/migrations/202611110004_referral_settlement_sources.sql:22-71`.

`settle_referral_rewards` processes referrers in one function call and does not wrap each referrer's work in an exception subtransaction. A constraint or data-integrity error for one referrer aborts the SQL statement/transaction, rolling back work for other referrers in that invocation.

**Reproduction:** In an isolated database fixture, introduce a settlement failure for one referrer (for example, an invalid settlement/ledger invariant), then call the RPC with another referrer eligible on the same date. The function has no per-user exception handler, so the call fails as a unit. This scenario was not executed against PostgreSQL during this audit.

**Impact:** A single damaged account's settlement state can delay unrelated claimable rewards until the data issue is repaired. Hourly worker retries repeat the whole operation and do not isolate the failing user.

#### M4. Referral-limit policy is duplicated between database enforcement and plan catalog

**Affected:** enforcement in `supabase/migrations/202610300002_referrals.sql:210-219` and dashboard RPC `202611010001_referral_reward_claims.sql:141-146`; catalog values in `202611050003_membership_referral_limits.sql:1-12`; presentation in `src/components/App.tsx:1321` and plan catalog/API code.

Enforcement hardcodes Free 5, Starter 20, Basic 50, and Pro/Business/Elite unlimited. A separate `membership_plans.referral_limit` column is exposed by the public plan catalog and is rendered on plan cards. The dashboard repeats the hardcoded enforcement logic. Current repository values match, but changing only the catalog column would make the plan UI disagree with actual attribution enforcement.

**Impact:** Future policy changes can silently create displayed-versus-enforced limit discrepancies. Current code and migration values inspected here agree with the expected policy.

#### M5. The user-facing referral dashboard returns every active referral in one response

**Affected:** `supabase/migrations/202611010001_referral_reward_claims.sql:153-161`; API `src/app/api/referrals/route.ts:6-19`; UI `src/components/App.tsx:1322-1323`.

`get_referral_dashboard()` aggregates all active relationships into one JSON value and the client renders every row. There is no referral-list limit or pagination. Paid Pro-and-above accounts have unlimited referral capacity.

**Impact:** Large referral accounts can produce slow aggregation and large API responses. Existing indexes support several lookups, but query plans and production scale were not available for review.

#### M6. Physical account deletion and code lifecycle are not equivalent to account suspension

**Affected:** `supabase/migrations/202610300002_referrals.sql:5-35`.

Referral codes are generated on Auth user insertion, have no expiry, and are normalized case-insensitively. A unique index prevents duplicates among current rows. The user-facing role has only a select policy on its own code; no user API changes it. However, the code row cascades on Auth deletion, while referral relationships use `ON DELETE RESTRICT`. Thus an account with a referral relationship cannot be physically deleted through the normal FK path; an account without relationships loses its code on deletion. Suspended/blocked status is not checked by attribution, so the code remains usable while the Auth/profile row exists.

**Impact:** Codes are stable for ordinary users but not protected by an immutable database trigger against privileged service-role edits. There is no expiry/tombstone policy, and the code's behavior under suspension is not explicitly defined. Random-code collision probability is low; database uniqueness and retry prevent concurrent duplicate codes.

## Correctly implemented behavior

- **Generation and case handling:** 8 cryptographically random bytes are mapped to an alphabet of 32 characters, yielding 40 bits of code space. Codes use `EARN` plus eight characters. The normalized generated column and unique index enforce case-insensitive uniqueness. The trigger retries unique violations up to eight attempts and raises on exhaustion; signup does not silently proceed without the trigger result (`202610300002_referrals.sql:5-13,101-160`).
- **Attribution integrity:** Database attribution uses `auth.uid()`, validates format and lookup, prevents self-referrals, and enforces one relationship per referred Auth user. First attribution is locked per referrer with an advisory transaction lock for capacity checks. Concurrent attempts for one referred user and different referrers can race; the unique constraint still prevents multiple rows, although the losing request can surface as an API 503 rather than a clean `ATTRIBUTION_LOCKED` result.
- **Email and Google capture:** Email stores the normalized referral code in signup metadata and retries attribution after the confirmation session. Google preserves the OAuth attempt in session storage, drafts the referral code in local storage across onboarding, validates the Google identity, then completes onboarding and referral attribution transactionally. The database remains authoritative; browser storage only carries the candidate code (`src/lib/supabase/auth.ts:350-362`; `src/lib/supabase/google-auth.ts:18-74`; `src/app/api/auth/google/route.ts`; `202611250002_google_auth_onboarding.sql:30-94`).
- **Verification and unique counts:** The production definition in the attribution code is confirmed email (`auth.users.email_confirmed_at`), not registration or login. Unique `referred_user_id` ensures one attributed account per relationship. Invalidated relationships are excluded from active counts/reward lookup. There is no separate canonical duplicate-account flag in the reviewed referral schema; the code cannot prove that separate Auth users belong to distinct people.
- **Commission basis:** `record_eligible_chat_earning` is service-role-only and rejects non-positive earnings. It inserts one eligible event per unique chat request, then creates a direct referral commission only for an active relationship. At 1,000 bps, `eligible_diamonds` are stored as tenths: `diamonds * 10% * 10 = diamonds` fractional units. Integer arithmetic avoids floating point and per-chat whole-Diamond rounding (`202610300002_referrals.sql:231-266`; `src/lib/referrals/core.ts:80-100`).
- **Qualifying activity:** Current Free and paid chat reward completion paths record one event inside the same transaction as the reward. Failed chats do not complete the reward request; zero-reward chats create no commission. Stacked paid rewards are counted by the final eligible chat reward amount. Admin adjustments, social tasks, games, staking, deposits, withdrawals, and referral rewards do not call the eligible-chat recorder (`202611010008_subscription_reward_policy.sql:440-513`).
- **Settlement and claims:** UTC dates are used, only completed dates can be settled, and the worker chooses the previous UTC date. The source table has a primary key on event ID and unique chat request ID; the later settlement implementation row-locks pending events, claims sources once, serializes by referrer, and commits settlement records atomically. It writes claimable ledger rows instead of crediting the wallet during the scheduled run. The authenticated claim RPC derives the recipient from `auth.uid()`, locks only that user's unclaimed commission rows, marks them claimed and credits the wallet in one transaction. Client-supplied claim amounts are not accepted.
- **Scheduler retry:** The Netlify function is scheduled hourly (`0 * * * *`), so the first run after midnight settles the previous completed UTC day; subsequent runs retry. Transient HTTP 5xx/429/network failures get up to three attempts with bounded backoff. On later scheduled runs, the SQL considers pending events through the requested date, supporting catch-up. This is not proof that the published Netlify schedule is enabled or healthy.
- **RLS and API access:** Referral tables have RLS; user read policies are scoped to the current referrer. No client write policies exist for accounting tables. Attribution requires a verified Supabase session and the RPC uses `auth.uid()`. Claim routes validate the session/restriction and the RPC rechecks restriction, maintenance, and email verification. Dashboard RPC also derives the subject from `auth.uid()` and returns masked member IDs rather than email addresses.
- **Verified Users Leaderboard code:** The uncommitted `202612040001_admin_verified_referrals_leaderboard.sql` migration and associated route/UI in the existing workspace use `auth.users.email_confirmed_at` plus active unique referral relationships, server-side ranking, and pagination. The query distinguishes all verified accounts from active attributed verified accounts. This is code inspection only: the migration was not applied and its production data, query plan, and UTC boundary behavior were not exercised in a live database.

## Test and runtime evidence

**Passed:**

- `npm run test:referrals` — 8 unit tests passed for code format/normalization, link construction, tier limits and stacking, expired membership behavior, exact integer commission units, Free/paid eligible earning arithmetic, and UTC date selection.
- `npm run test:referral-settlement` — 5 worker tests passed for UTC date selection, service-role RPC shape, retry/backoff, non-transient failure, and missing credentials.
- `node --test tests/google-auth.test.mjs tests/membership-policy-selection.test.mjs tests/admin-operations-contract.test.mjs` — passed in the combined run.
- Fraud monitoring/API/user-access tests — 3 passed.

**Existing failing test observed:** `tests/referral-claims-migration.test.mjs` passes its referral claim tests but fails the unrelated membership UI assertion expecting the old label `Paid chats / day`. Current UI uses `Total chats/day`; this test failure was not changed as part of the audit.

**Not run / not verified:**

- PostgreSQL migration/integration tests, concurrent database transactions, referral SQL constraints under concurrent load, settlement isolation/idempotency against a real database, and query `EXPLAIN` plans. `pg_isready` reported no local PostgreSQL server. The disposable PostgreSQL test (`tests/google-auth-db.mjs`) was not run.
- Production migration state, live account/referral/reward data, actual 00:00 scheduler execution, Netlify environment secrets, worker logs/alerts, and production RLS grants. No production connection or data was accessed.
- No test referrals, rewards, balances, or relationship changes were created.

## Recommended follow-up before approval

1. Decide and enforce a referral-attribution time window, or explicitly document unlimited delayed first attribution.
2. Return and surface email attribution rejection reasons without blocking optional-code signup; align email and Google flows.
3. Provide a restricted, audited fraud-review action for relationship invalidation and define treatment of pending, claimable, and previously claimed commissions.
4. Add isolated PostgreSQL tests for code uniqueness/retry, attribution races, delayed verification, all tiers, reward trigger atomicity, source idempotency, concurrent settlements/claims, and failure isolation.
5. Establish whether historical Free rewards predate the trigger and whether an audited reconciliation was completed.
6. Bound or paginate direct-referral dashboard results and verify query plans against representative data volume.
7. Confirm production migrations and Netlify schedule/alerts separately before describing runtime behavior as verified.

## Change-safety note

This audit added only this report. Existing uncommitted Operations Center leaderboard files and test changes were preserved; no code or migration was edited, no migration was applied, no production records/settings were touched, and nothing was deployed.
