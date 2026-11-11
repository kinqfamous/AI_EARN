# Earn More / Predict Number

## Existing architecture and implementation

The existing `diamond_wallets` row is the balance authority. `available_diamonds`, `reserved_diamonds`, and `burned_diamonds` are reused; withdrawals already move diamonds between those columns with service-role-only database functions. `user_subscriptions` supplies active paid membership eligibility, `admin_staff_roles` restricts game management to `super_admin`, `admin_audit_logs` records changes, and general Terms acceptance remains separate. The UI uses the existing dashboard shell, buttons, cards, responsive layout, and username masking rule. Netlify already owns scheduled jobs for other features, so this game has one Netlify scheduler and no Supabase cron job.

The base migration is `supabase/migrations/202611080001_predict_number.sql`; later additive migrations extend leaderboard outcomes, activity notifications, Claim All, and bounded result queries/scheduler controls. They never reset existing wallets, memberships, withdrawals, or rewards.

### Winner notifications

`202611110001_prediction_winner_notifications.sql` adds persistent winner alerts to the existing `user_notifications` center. Predict Number creates an allocation at round settlement, but credits it only when the user claims it; alerts are therefore generated from successful claim ledger rows and quote the exact credited allocation. A unique source key enforces one alert per winning allocation. The claim endpoint attempts delivery after the wallet RPC commits, and the scheduled worker retries missing alerts independently, so notification outages do not undo credits. Clicking the alert marks it read and opens the completed round in Predict Number. The notification read API continues to scope reads and updates to the signed-in recipient.

### Accounting

Each entry costs exactly the round's `entry_cost`. Entry moves diamonds from the user's available balance to reserved balance. It does **not** burn them. A round lock serializes entries against the global cap, per-user limit, closing, cancellation, and settlement. On successful settlement, each entry's reserved stake is removed from its owner's wallet. The fee is added to wallet burned balances across entries and recorded once in `prediction_fee_burns`. The remaining pool either becomes winner allocations held as an outstanding game liability until claim, or is immediately returned as no-winner refunds. Cancellation moves full stakes from reserved back to available and has no game fee. A zero-entry round records a zero settlement and no burn. These game burns are separate from `withdrawal_wallet_ledger` burns. The additive migration updates `get_public_diamond_totals` so its global burned total includes both sources and returns separate withdrawal and prediction burn fields; its minted definition stays unchanged.

Fees round **down** to whole diamonds: `floor(gross_pool * fee_bps / 10000)`. Allocations and refunds divide the distributable pool by entry count in stable entry-ID order using differences of cumulative floors. Fee attribution to entrants uses the same method. This makes each category sum exactly to its target, including remainders. A claim credits only its owned, settled allocation and is idempotent.

Because diamonds are indivisible, this exact reconciliation can assign zero diamonds to an individual winning entry or refund when the distributable pool is smaller than the number of eligible entries. The current requirements do not approve a minimum payout, a maximum winner count, or another redistribution policy; that product decision is still required before changing the formula.

Reconciliation identity for this game: `initial available + initial reserved + initial burned = current available + current reserved + current burned + outstanding unclaimed allocations`, assuming no unrelated mint/burn operations during the comparison. Each completed round also satisfies `gross_pool = fee + distributable`, and its winner allocations or no-winner refunds sum to `distributable`.

### Fairness

A 32-byte seed is generated in PostgreSQL before a round can accept entries. `SHA-256(seed || UUID bytes)` is published as the commitment. The seed is stored only in `game_private.prediction_seeds`, with no grants to API roles. After the deadline, `SHA-256(seed || UUID bytes || signed big-endian int32 counter)` produces a 256-bit sample. Samples at or above the largest multiple of the choice count below `2^256` are rejected. The selected number is `number_min + sample % choice_count`. The seed, counter, and result are published only after completion, and users can verify them in the browser. A missing or corrupt seed marks settlement failed without inventing a winner. Application administrators have no seed-reading or result-editing API; database owners remain inherently privileged and must be controlled operationally.

### Roles and functions

All financial and admin functions have controlled `search_path` values and grant `EXECUTE` only to `service_role`. The Next.js API first verifies the signed Supabase user session and supplies its user ID to the RPC. Prediction administration also requires an AAL2/MFA session. Direct client table writes are revoked, with RLS enabled. `game_private.prediction_draw` and the seed table are not directly callable by the API role.

New rounds snapshot entry cost, maximum user commitment, pool capacity, fee, audience, choices, terms version, and actual UTC opening and closing times. The stored `number_options` is generated from the round's immutable `number_min`/`number_max` range. Admin-selected counts from 2 through 30 create future rounds numbered 1 through the selected count; older rounds keep their stored ranges and remain verifiable. Configuration changes affect future rounds only. A new Terms version becomes active through a reviewed migration or manual database change; the existing acceptance history remains and the server requires acceptance of the round's version.

## Local validation and setup

1. Keep `PREDICTION_GAME_ENABLED=false` in production until the launch checklist passes. This is the new **server-only** environment variable. No other new secrets are required; the scheduler uses the existing `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
2. Start an isolated local Supabase database with project prerequisites applied. Run validation only with `PREDICTION_TEST_TARGET=disposable-local-supabase npm run test:prediction-migration`. It fixes the target to `127.0.0.1:54322/postgres`, rejects database URLs/service files, applies migrations 001–005 and financial SQL fixtures in one transaction, then rolls everything back. The concurrency script uses the same opt-in guard and creates/drops a uniquely named temporary database. Never point either command at a forwarded production connection.
3. Run `npm run test:prediction`, `npm run test:prediction-concurrency`, `npm run typecheck`, `npm run lint`, `npm run build`, and the existing wallet, finance guard, RBAC, Terms, membership, and privacy tests. The concurrency command clones only the local auth/public/extension schema into a temporary local database, tests two last-slot requests, two same-wallet spends, and two claims, then drops the clone.
4. Before any live use, repeat the concurrency suite and exercise a claim/withdrawal race against an isolated staging database. Review SQL function privileges and PostgREST embedded queries with the exact production Supabase version. The local tests do not replace that staging check.

## Netlify and Supabase deployment

Do not apply the migration or enable the feature on production as part of ordinary development. For staging, link the Supabase CLI to the intended staging project with `npx supabase link --project-ref <staging-project-ref>`, review with `npx supabase db push --dry-run --remote`, then apply with `npx supabase db push --remote`. Confirm the linked project before either push. Deploy the branch through the project's Netlify Git integration or use `netlify deploy --build` for a draft deploy. Add `PREDICTION_GAME_ENABLED=true` only in an isolated staging context. A Netlify Deploy Preview or branch deploy does not run scheduled functions automatically; use the Functions UI **Run now** control to test it. A separate published staging site runs the schedule automatically. No Supabase cron or edge function is needed. See the [Supabase CLI workflow](https://supabase.com/docs/guides/local-development/cli-workflows) and [Netlify scheduled functions](https://docs.netlify.com/build/functions/scheduled-functions/).

`netlify/functions/prediction-rounds-scheduled.mjs` runs every minute (`* * * * *`). It continues calling `prediction_tick` when `PREDICTION_GAME_ENABLED` is false so existing rounds can settle. The flag is passed as `p_allow_new_participation`; when false, scheduled rounds stay scheduled and automatic rounds are not created. Database `prediction_config.enabled` is an additional gate. Expired open rounds and settlement retries still run. A transaction advisory lock prevents overlapping ticks from racing; repeated ticks are idempotent. The function logs aggregate processed/failed counts and fails visibly when it receives a settlement failure.

The public leaderboard response uses edge caching with a 20-second fresh lifetime and up to 70 seconds of stale-while-revalidate. Its maximum stale view is 90 seconds. This cache is read-only and does not affect wallet balances or game settlement.

The game page refreshes its server state every ten seconds. Its one-second countdown is presentation only and never opens rounds or settles balances. If a scheduled round's `opens_at` has passed but the database still reports `scheduled`, the UI shows **Opening delayed** while waiting for the scheduled function; it does not pretend the round is open. An open round past `closes_at` stops accepting entries immediately and shows **Result pending** until the tick settles it. A pool-full round remains closed to entries and counts down to its original result deadline.

There were two independent reasons the symptom could persist: the game page previously kept the first fetched status indefinitely, and Netlify scheduled functions run automatically only on a **published deploy**, not Deploy Previews or branch deploys. The current client polls so it sees database transitions. On a preview, use Netlify **Functions → prediction-rounds-scheduled → Run now** to invoke the same trusted scheduler manually. On the dedicated published staging site, verify that the function has a **Scheduled** badge, a next invocation time, and successful logs. If a published staging round remains delayed, check that `PREDICTION_GAME_ENABLED=true`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` are set for that deploy, then inspect the function log and admin `last_error`/pending counters.

For a controlled production launch after review, apply the migration, verify table/function grants and the seed schema, keep database `enabled=false` and `auto_create=false` initially, deploy code with `PREDICTION_GAME_ENABLED=false`, then set future-round rules and inspect them in the admin screen. Enable the database setting and server flag only after the legal/product decision and staging checks. Start one round, observe its commitment, entries, settlement, burn, claims, refunds, and reconciliation before enabling automatic subsequent rounds.

## Disable and rollback

First set database `prediction_config.enabled=false` and `auto_create=false` through the audited admin form. That stops new entries and future rounds while the scheduler still settles rounds with existing stakes. `PREDICTION_GAME_ENABLED=false` also disables new participation, but the scheduler remains active to settle obligations. Existing allocations remain claimable through the claim endpoint even when the flag is off. Keep the migration and its historical data in place; dropping tables or reverting wallet movements would destroy claim and accounting evidence. Resolve any failed round through audited retry or cancellation before rolling back application code, and preserve a claim path for historic allocations.

## Current limits

The feature remains off by default. Unit, static-contract, TypeScript, lint, and build checks are recorded per remediation run; PostgreSQL migration and concurrency tests require the guarded isolated local database and must not be described as passed unless run successfully. Staging scheduler behavior, maximum-size settlement duration, and claim/withdrawal cross-feature contention require an isolated staging database. The application does not include a self-service Terms editor; material changes require a versioned migration or controlled database change. The browser countdown is presentation only; database UTC timestamps govern acceptance and settlement.

## Values to confirm before launch

The original migration's default range of 0–9 remains unchanged, preserving existing local behavior. Its generated option count is 10. When an administrator explicitly sets **Number of Prediction Options** to N (2–30), the config changes to 1–N and only subsequent rounds use that range. The other seeded starting values are 10 diamonds per entry, 30 per user, 1,000 per pool, one hour, and the suggested 10% fee, with both enable switches off. A super administrator must review these values before the first round. The agreement itself contains no fixed numbers or fees.

## Production launch checklist

- Confirm jurisdiction and age rules, the final Terms version, and all published round settings.
- Run the local migration and transaction test, then stage the migration and run the concurrent last-slot and claim/withdrawal race tests.
- Confirm authenticated users cannot call the privileged RPCs or read `game_private.prediction_seeds`; confirm moderators cannot access game management.
- Confirm the production Netlify server flag is false and database `enabled` and `auto_create` are false during deployment.
- Verify the published staging scheduler fires once per minute, and inspect logs plus failed settlement counts.
- Run one controlled round, independently verify its commitment and draw, and reconcile wallet reserves, fee burns, allocations, refunds, and claims.
- Enable automatic subsequent rounds only after the controlled round and reconciliation pass.
