# Configurable Free reward policies — implementation report

## A. Executive summary

Implemented administrator-selected Free reward scheduling within the existing six-tier versioned reward architecture. The migration installs capability only: it does not insert a new reward policy, schedule the 30% reduction, change the activation row, or adjust financial records. No remote migration or deployment was performed. Production settings and installed definitions have not been inspected.

Free changes require an active versioned reward system. If initial activation is unscheduled or still in the future, the panel identifies that state and keeps Free publication disabled. The existing initial rollout remains a separate explicit operation with its own date, confirmation and audit reason. It does not use the Free draft.

## B. Files changed

| File | Changes / relevant functions |
| --- | --- |
| `supabase/migrations/202611110002_configurable_free_reward_policy.sql` | Additive constraints, schedule/cancellation metadata, eligible policy view, strict publisher/cancellation RPCs, activation auditing, shared bucket capacity and quota enforcement, guarded legacy price publisher |
| `src/lib/plans/reward-policy.ts` | UTC date validation, six-tier draft validation, cancellation-aware policy selection, combined reward preview |
| `src/lib/subscriptions/entitlements.ts` | Types for remaining reward slots, Free rolling-cap status, eligibility estimates and refresh deadlines; legacy calculation behavior retained |
| `src/app/api/admin/plans/route.ts` | Authorized state loading, explicit dates/confirmation, base version IDs, idempotency IDs, cancellation and legacy Free edit rejection |
| `src/app/api/plans/route.ts` | Database-time policy state; current combined values exclude cancelled policies |
| `src/app/api/chat/route.ts` | Specific rolling-cap, reward capacity and UTC-day-change responses |
| `src/components/admin/PlanEconomicsPanel.tsx` | Free editing, fixed $0 Free price, unchanged paid fields, comparison preview, selected UTC dates, confirmation, cancellation and history |
| `src/components/App.tsx` | Authoritative remaining slots, cap explanation, next eligibility estimate, deadline and visibility synchronization, accurate legacy/active labels |
| `supabase/functions/expire-subscriptions/index.ts` | Reuse existing hourly maintenance to record activation audits and report failures for retry |
| `tests/free-reward-policy.test.mjs` | Six behavioral tests covering dates, activation selection, inheritance, validation, API authorization and maintenance retry |
| `tests/sql/free_reward_policy_bootstrap.sql` | Disposable dependency fixture for real PostgreSQL tests |
| `scripts/test-free-reward-policy-db.mjs` | Guarded PostgreSQL migration, concurrency, transition and financial integrity scenarios |
| `package.json` | `test:free-policy` and `test:free-policy-db` commands |
| `docs/free-plan-policy-implementation.md` | This report and administrator instructions |

Historical migrations and the deterministic midpoint allocation algorithm were not rewritten.

## C. Database migration

The fixed Free `10/10/300` restriction is replaced by a positive, bounded coherence constraint: 1–10,000 reward slots, at least one daily diamond per slot, up to 1,000,000 daily diamonds, and a 30-day cap equal to 30 times the daily budget. `NOT VALID` preserves pre-existing historical rows while enforcing the new constraint on future inserts/updates. Free price constraints enforce $0 for future catalog and purchase-version writes. The older price RPC rejects all Free changes and prevents paid price requests from changing reward settings.

Schedules are append-only rows in `membership_reward_policy_schedules`. Policy versions reference the schedule. Cancellation inserts a separate immutable `membership_reward_policy_cancellations` row; it never edits or deletes policy versions. The eligible policy view excludes cancelled schedules. Active and superseded status is derived from database time and eligible version history.

`admin_publish_subscription_reward_policy` now requires the selected timestamp, six expected current version IDs, a stable request UUID and an audit reason. It fixes the old `x.plan_id`/`"planId"` defect. It verifies all five paid tiers against the current base, serializes publication, permits only one pending policy, and rejects occupied effective dates. Retries with the same payload return the same schedule; changed payloads under the same UUID are rejected.

Selected times must be UTC midnight at least two UTC midnights ahead, ensuring at least one full day's lead time. The server does not substitute another date. Cancelled dates remain occupied because their version history is immutable.

`subscription_reward_buckets` supplies one shared Free bucket and eligible paid buckets to both allocation and quota reporting. `reward_slots_remaining` uses the same quotient/remainder award distribution to count actual positive reward slots under daily and period caps. Stale reservations cease blocking the displayed capacity after their existing two-minute timeout; the reservation RPC releases stale records before admitting another request. Midnight changes during admission are rejected for a new-day retry. The existing completion path continues to reject a reservation completed in a different UTC day, and the API releases unsuccessful reservations.

The generic immutability trigger was corrected to dispatch by table before accessing activation-specific columns. This defect was reproduced by the integration tests.

All new metadata tables have RLS enabled. Client roles have no access. Service-role table access is read-only; publication and cancellation require the guarded Super Admin RPCs. Shared/exclusive policy locks coordinate reward selection with publication, cancellation and activation audit recording.

Publication and cancellation write central audit events atomically with the metadata. Audit insertion failure rolls the whole publication back. Activation selects by database time without a worker. Its audit is recorded once per effective timestamp, normally by existing hourly maintenance or an authorized admin panel read. The event records the actual effective time separately from its later recording time. A worker outage can delay this audit, but cannot delay the policy becoming effective.

## D. Admin UI

The Free reward inputs are editable and Free price is read-only at $0. Paid reward inputs are read-only in this Free adjustment workflow; paid price controls remain available through their guarded existing path.

The panel shows the active (or initial baseline) Free settings, proposed values, percentage change, a UTC date picker, exact timestamp and local-time equivalent. The preview includes all six tiers and a three-subscription example. Publication requires a reason of at least eight characters and explicit review confirmation. Editing the draft invalidates confirmation. A changed base version requires a reload and renewed review.

The panel displays scheduled/active/superseded/cancelled history. New Free schedules can be cancelled before activation with a reason and explicit confirmation. Existing initial-rollout schedules retain their earlier immutable lifecycle and cannot be cancelled through this new control.

## E. Reward inheritance

The same shared Free bucket is used regardless of how many paid subscriptions are active. Paid distribution, subscription identity, expiry and earned amounts remain independent. Paid eligibility continues when Free's rolling cap is exhausted.

The following illustrates the repository's seeded versioned paid values; it is not a claim about current production configuration:

| Membership | Combined daily slots | Combined daily diamonds | Nominal combined 30-day capacity |
| --- | ---: | ---: | ---: |
| Free | 10 → 7 | 10 → 7 | 300 → 210 |
| Starter + Free | 19 → 16 | 19 → 16 | 570 → 480 |
| Basic + Free | 21 → 18 | 32 → 29 | 960 → 870 |
| Pro + Free | 39 → 36 | 96 → 93 | 2,880 → 2,790 |
| Business + Free | 88 → 85 | 320 → 317 | 9,600 → 9,510 |
| Elite + Free | 142 → 139 | 670 → 667 | 20,100 → 20,010 |
| Starter + Basic + Pro + Free | 59 → 56 | 127 → 124 | 3,810 → 3,720 |

The live preview reads actual database versions. These figures are capacity, not guaranteed earnings; rolling history, previous daily use and subscription expiry can reduce availability.

## F. Financial safeguards

No migration statements rewrite wallets, reward history, subscriptions, payment records, withdrawals, earned totals, mint/burn accounting, referral history or leaderboard data. The migration itself schedules nothing.

Rolling Free usage retains both authoritative legacy Free earnings and versioned Free allocation history. At a future 210 cap, users with 210 or more recent Free diamonds wait for earlier earnings to leave the window. No diamonds are deducted and no counters are reset. Completed history determines an eligibility estimate where possible; if outstanding reservations alone exhaust the cap, no timestamp is promised. Paid buckets remain eligible independently.

Each chat still uses the existing per-user lock, unique allocation/request keys and exact reserved amount. Referral recording still receives the actual credited amount and existing percentage. No referral, leaderboard or supply calculation is replaced.

## G. Tests actually performed

- `npm run test:free-policy`: passed six behavioral/unit/API/maintenance-handler tests.
- Guarded real PostgreSQL 18 suite: passed eleven scenario groups using only a new database on `/tmp/free-policy-pg`, with TCP listening disabled and no Supabase credentials. The runner drops its database afterward; the test cluster was stopped after verification.
- Independently expanded 40,920 bucket states agreed with remaining-slot calculation.
- Database tests covered migration neutrality, inactive compatibility, initial rollout confirmation, before/at-midnight selection, 10-to-7 daily behavior, 300-to-210 rolling cap, partial daily use, 50/209/210/211/300 recent earnings, exact paid budgets, three-tier inheritance once, expired paid subscriptions, stale reservations, released retries and old-day completion rejection.
- Concurrent connections tested conflicting publications, fourteen admissions competing for seven Free slots, and duplicate completions with one credit/event per chat.
- Tests covered cancellation/history retention, stale bases, invalid dates and values, legacy price bypass rejection, actual service-role execution, denied authenticated reads/RPCs, direct table write rejection, and idempotent activation audits.
- A simulated audit failure left no partial policy or schedule rows. Protected pre-existing wallet available/reserved/burned amounts, pending withdrawal, subscription snapshot and historical Free earning rows were compared before migration and after the scenarios.
- Existing subscription allocation (5), migration contract (8) and legacy entitlement (12) tests passed.
- Existing membership selection and email scheduling suites passed.
- TypeScript and lint passed. Lint retains the existing unrelated `ManagementPage.tsx:260` image warning.
- The final production Next.js build completed successfully, including its type and lint checks.

The first runner attempt needed separate PostgreSQL setup commands because `CREATE DATABASE` cannot share a multi-statement transaction. The first immutability test reproduced the old trigger's invalid record-field access; the additive migration fixes it. Final database runs passed.

Physical Android/iPhone testing, a real browser UI walkthrough, live Supabase integration and production schema/configuration checks were not performed. Dependency fixtures cover the actual inspected reward migration and actual referral-record function; they are not a full deployed Supabase environment.

## H. Deployment readiness

Ready for reviewed staging integration. Production deployment remains gated on live schema/activation verification, migration review, browser acceptance and explicit approval. No migration, initial activation, Free reduction, publication or deployment has been executed remotely.

The release includes both the database migration and the existing Supabase `expire-subscriptions` Edge function change, in addition to the Netlify app. Deploying only the Netlify app does not publish that Edge function. Apply the reviewed additive migration before code that depends on its RPCs. Verify the existing hourly maintenance invocation and central activation audit retry.

A preview that shares the production Supabase project also shares policy schedules. Use an isolated database for synthetic tests. Do not publish a test Free reduction against the shared production project.

## I. Remaining risks / review items

- Production may have different policy values, migration state or function definitions. Inspect before approval; do not treat repository seeds as live settings.
- The rolling cap can temporarily stop all Free earnings for users already above the new cap. Confirm this intended product behavior with the displayed explanation.
- An inactive system requires the separate initial versioned rollout before Free scheduling. Review that rollout's existing economics explicitly.
- Cancelled dates cannot be reused. Active policies cannot be cancelled; restore prior Free values by publishing another future policy, preserving paid values.
- Existing initial/legacy schedules are visible but are not cancellable through the new schedule table.
- Central activation audits may be recorded up to the hourly maintenance interval later, or later during an outage. Reward activation itself remains database-time based.
- Mobile/desktop browser acceptance and live worker configuration remain outstanding.

## J. Administrator instructions after approved deployment

1. Open Versioned Plan Economics and reload the current database policy.
2. If the versioned system is inactive, complete its separate reviewed initial rollout first. Free reduction publication remains disabled until it is active.
3. Enter Free slots **7**, daily diamonds **7**, and rolling cap **210**. Do not edit paid reward buckets.
4. Select the desired UTC date, at least two UTC midnights ahead. No date is selected automatically.
5. Review the exact UTC timestamp, local-time equivalent, percentage change and combined allowance for all tiers and the three-subscription example.
6. Read the rolling-cap transition notice, enter an audit reason, and check the explicit review confirmation.
7. Click **Publish scheduled Free policy**. Confirm the Scheduled entry and effective timestamp. This does not activate it immediately.
8. Before activation, use **Cancel scheduled change** with a reason and confirmation if required. Pick another unused date for a later publication.
9. At the selected UTC midnight the database begins selecting the new policy automatically. Verify updated entitlements and its eventual central activation audit.
