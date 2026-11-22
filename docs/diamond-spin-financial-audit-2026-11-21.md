# Diamond Spin financial and security audit

21 November 2026

## A. Executive Summary

The original complimentary-spin settlement was **partially correct**. It preserved aggregate value after two half-Diamond payouts, but paid the first player half-Diamond early and held the matching fee only as an accounting remainder. That violated the required ownership and payout timing for a single 15-Diamond gross win.

The correction settles a first 15-Diamond win as **13 Diamonds credited, 1 Diamond burned, 0.5 Diamond of player entitlement, and 0.5 Diamond of deferred burn**. One whole Diamond backs both fractions outside the wallet and staking pools. A second identical win credits 14 and burns 2, releasing the held Diamond. The wallet and withdrawal denomination remain whole Diamonds.

## B. Existing Architecture

The wallet uses bigint amounts for available, reserved, and burned Diamonds and has an owner-scoped read policy. Separate, authorized database paths update it. There is no single transaction journal that can reconstruct every historical user balance on its own.

| Flow | Authority and accounting record |
| --- | --- |
| Chat and subscription rewards | Chat reservation and completion RPCs apply eligibility and quota. Chat earning events, reward allocations, and legacy chat reward rows support mint reporting. The subscription expiry job manages plan state. |
| Referrals | Referral commission events and claims use referral ledgers. The claim RPC transfers a whole-Diamond amount into the wallet. |
| Admin gifts and adjustments | Admin actions use restricted RPCs and adjustment or treasury operation records. Support compensation that mints is distinct from a treasury transfer. |
| Diamond Flip and Predict Number | These use their own wager and wallet ledgers. Flip reserves the wager before settlement and has a scheduled recovery and unstake release path. |
| Diamond Spin | The API supplies the authenticated user, a request ID, and a wager or owned entitlement. One transaction reserves risk, draws the grid, credits the wallet, consumes entitlements, and settles game and pool journals. Promotions and admin grants issue entitlements through the existing restricted APIs. |
| Stake deposits, protected claims, and unstakes | These use a separate stake journal and idempotency keys. A protected-profit claim has its own fee. Withdrawing from Stake releases a reserved whole-Diamond amount after cooldown. |
| Diamond-to-USDC withdrawals | The withdrawal RPC reserves the wallet’s available whole Diamonds. Verified settlement and reversal use the withdrawal wallet ledger. Neither the conversion nor the eligibility rules use pending Spin fractions. |
| Global mint and burn totals | Aggregates derive from business ledgers. Spin contributes only the completed whole burns in its settlement journal. The supply reconciliation totals available, reserved, and other locked Diamond buckets. |

[Wallet schema](../supabase/migrations/202610300001_stack_subscription_rewards.sql) · [Chat reward policy](../supabase/migrations/202611010008_subscription_reward_policy.sql) · [Admin adjustments](../supabase/migrations/202610300007_admin_moderator_rbac.sql) · [Withdrawal ledger](../supabase/migrations/202610300003_withdrawals.sql) · [Stake foundations](../supabase/migrations/202611210001_stake_foundations.sql) · [Original Spin settlement](../supabase/migrations/202611210004_diamond_spin_settlement.sql)

## C. Findings

| Severity | Finding, reproduction, and impact | Remediation |
| --- | --- | --- |
| High | The original complimentary path floored the burn and credited gross minus the whole burn. Start at zero carry and settle a 15-Diamond win. The wallet received 14 and burned 1, with 0.5 deferred for the fee. The player could spend 0.5 before earning the next whole credit. The fee fraction lacked segregated backing. | Split gross into exact fee and exact player accrual. Convert each independently to whole units and journal any change in held backing. Preserve the legacy advance as a separately identified offset. |
| Medium | The original result had no player opening or closing fraction, and its journal could not record held backing. A reviewer could derive a cumulative timing difference but could not verify exact player and fee accrual from an individual receipt. | Add per-result exact fraction continuity and a held-backing movement. Record locked wallet before and actual after values for credits and burns. Include held backing in the supply reconciliation. |
| Low | The original service RPC accepted a previously settled complimentary request ID with an additional paid wager argument on its replay path. The Next.js route already rejected that combination. A direct service caller received the existing receipt for a conflicting request shape. | Reject the conflicting replay in the database. Keep valid idempotent retries. |
| Informational | Stake splits its whole-Diamond PNL and exposures from the original contribution ratio. At 70:50, a 100-Diamond loss produces -58 and -42. The exact rational shares are -58⅓ and -41⅔. The difference is a deterministic allocation between pools. | Independently verify the rational rounding bound and conservation. Preserve the existing whole-Diamond pool allocation policy. |

[Affected settlement and supply functions](../supabase/migrations/202611210004_diamond_spin_settlement.sql) · [Original global statistics](../supabase/migrations/202611210005_diamond_spin_chat_and_burn.sql)

## D. Changes Implemented

Migration **202611210007** extends the existing private settlement and journal tables. Each new complimentary result records a settlement sequence and separate opening and closing player and fee fractions. New journal entries hold the exact backing movement and before/after wallet observations. A dedicated mutable fraction balance table would duplicate the journal, so the latest committed receipt supplies the carry. The pre-cutover fee carry remains available as the legacy opening reference.

The migration replaces Spin settlement, receipt rendering, and the own-account snapshot. It adds the service-only read-only financial audit RPC and updates public supply reconciliation. The existing GET and POST routes retain their URLs and compatible fields. The result adds optional fractional details and the UI tells the player when winnings were saved for a later credit.

[Migration](../supabase/migrations/202611210007_diamond_spin_fractional_accounting.sql) · [Spin API](../src/app/api/diamond-spin/route.ts) · [Spin result UI](../src/components/diamond-spin/DiamondSpinPage.tsx) · [Database test runner](../scripts/test-stake-diamond-spin-db.mjs)

## E. Fractional Accounting Verification

Amounts are stored in whole Diamonds or integer tenths. Every supported positive multiple-of-10 wager yields integer gross amounts at 1.5×, 2×, and 4×. A 10% fee therefore needs only tenths, including the configured maximum wager of 1,000,000,000,000 Diamonds. PostgreSQL uses fixed-point arithmetic for payout, escrow, and risk. The server rejects balances that would overflow before accepting a result.

| Settlement | Gross | Exact fee | Exact net | Wallet credit | Completed burn | Closing player and fee fractions |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| First 15-Diamond free win | 15 | 1.5 | 13.5 | 13 | 1 | 0.5 and 0.5 |
| Second 15-Diamond free win | 15 | 1.5 | 13.5 | 14 | 2 | 0 and 0 |
| 20-Diamond free win from zero | 20 | 2 | 18 | 18 | 2 | 0 and 0 |
| 40-Diamond free win from zero | 40 | 4 | 36 | 36 | 4 | 0 and 0 |
| No gross payout with existing halves | 0 | 0 | 0 | 0 | 0 | 0.5 and 0.5 |

A paid wager of 10 or 100 burns exactly 1 or 10 on entry. At 100, the three Diamond match tiers still credit 150, 200, or 400. Their pool PNL is -60, -110, or -310 respectively. Paid wins do not apply the complimentary fee or change pending fractions.

## F. Burn Accounting Verification

For each complimentary spin, **exact fee tenths = gross Diamonds**. The journal checks that opening fee tenths plus the new fee assessment equal whole burns times ten plus closing fee tenths. The completed burn increments the wallet’s burn counter and is recorded once in the Spin journal. Global Total Diamonds Burned sums that journal field.

The first fractional win adds one whole Diamond to held backing. Half backs the user and half backs the deferred burn. The second fractional win removes that Diamond from backing when both ownership obligations reach whole units. Pool equity, wallet spendable balance, and completed burns exclude the pending halves until settlement.

## G. Wallet Reconciliation

For each complimentary spin, **opening player tenths + gross × 9 = wallet credit × 10 + closing player tenths**. The ledger checks the whole wallet delta against the opening and actual post-update balance. The wallet credit is atomic with the gross liability, completed burn, backed fractions, and pool PNL. A retry with the same ID returns the recorded outcome.

The migration leaves historical wallets and receipts intact. If a prior 15-Diamond win paid 14, the opening reconciliation reports a 0.5-Diamond amount previously advanced to the player and a separate 0.5-Diamond deferred fee. They offset with zero held backing at the cutover. The next 15-Diamond win in that account credits 13 and burns 2. That brings the two-win totals to 27 credited and 3 burned without a wallet debit.

The read-only audit is available to the service role and database operators. Run it against verified staging or through a read-only production connection with authorization. With a user UUID it narrows the financial scan to that account. Without an argument it also checks the shared pools and reports the global supply status. The response includes amount totals, an anomaly count, and up to 100 affected records. It does not modify or repair discrepancies.

```sql
begin read only;
select public.diamond_spin_financial_audit();
rollback;
```

A current wallet total is affected by chat, referrals, withdrawals, and other products between Spin settlements. The audit therefore uses per-settlement observed deltas and global supply reconciliation. Historical receipts predating the migration retain their original journal evidence without fabricated wallet observations.

## H. Staking PNL Verification

A complimentary spin debits pool PNL by the entire gross payout. A 15-Diamond win costs the pools 15 whether its whole movements are 13 credit, 1 burn, and 1 held, or 14 credit, 2 burn, and 1 released. The fee never reduces PNL a second time.

The same immutable contribution ratio governs risk and PNL. Whole-Diamond General allocation uses the existing signed nearest-integer rule and the independent pool receives the remainder. Their signed rounding differences from the exact rational amounts are equal and opposite. The account fraction and burn ledgers do not hold these pool allocation differences. The property tests check 70:50, 60:40, 1:1, 1:99, 100:0, and 0:100 on both signs. The audit independently checks the half-Diamond rounding bound against each funding snapshot and compares both pool journal entries and settled risk. The existing combined 50% admission cap, General exposure protection, and protected-profit fee remain in effect.

## I. Security and Concurrency Results

The player route enforces authentication and trusted mutation origins. It accepts only the denomination or an entitlement identifier and ignores client-supplied payout, fee, fraction, and user data. The database verifies entitlement ownership and denomination. Private tables keep their existing RLS and restricted grants, and the new sequence and calculation helpers are private. The reconciliation procedure is unavailable to authenticated and anonymous roles.

The General pool lock serializes financial admission, and the wallet row remains locked through settlement. Request and entitlement uniqueness protect replay. A fault injected at journal insertion tests rollback after the wallet and pool writes, then retries the same ID. Fractions are derived from committed database rows. Logout and a new browser context do not move fractional ownership into browser storage. Spin has no scheduled settlement job. Duplicate-job protection remains relevant to the unchanged Flip recovery and other scheduled flows.

## J. Automated Test Results

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Focused Node regression suites, including Diamond Flip and Spin API | 9 suites | 0 | 0 |
| Native PostgreSQL financial and concurrency groups | 6 groups | 0 | 0 |
| Loopback Chromium scenarios against the optimized build | 5 scenarios | 0 | 0 |
| TypeScript, ESLint, and optimized Next.js build | 3 checks | 0 | 0 |

ESLint reported the existing image-element warning in the management page. The native suite included 10,000 cumulative payout cases and 4,806 signed stake split cases. It rejected a deliberately inconsistent legacy carry and verified the attempted migration rolled back before applying to consistent history. It also restarted PostgreSQL with a committed fractional receipt, rejected a concurrent second request during the existing cooldown, forced a journal failure after wallet and pool writes, and retried the same request successfully. The two fractional wins credited 27 and burned 3 once in total.

Chromium covered phone and desktop widths, interrupted responses and refresh, and a second browser context displaying the same saved fraction as a whole-wallet receipt. Browser auth and API responses were mocked. Settlement, rollback, and persistence evidence came from native PostgreSQL.

## K. Remaining Risks

- **High, launch blocker.** The Netlify testing alias shares the production Supabase project. Validate the full migration, API against the real staging schema, and representative payout volumes on an isolated project.
- **Medium, cutover review.** If historical Spin activity exists in the isolated copy, review the opening advance and deferred fee by account. A legacy fee offset remains open if the account never earns another qualifying win. Existing balances and records require explicit approval for any manual repair.
- **Medium, performance.** The migration validates journal constraints and scans history while settlement is serialized. Measure lock duration and audit runtime on a representative staged dataset before choosing a deployment window.
- **Informational.** The current fee and wager tiers fit tenths. Any future fee or payout design requiring finer units needs explicitly versioned precision and a fresh liability reconciliation.
- **Informational.** The existing pool allocation uses whole Diamonds. A change to long-run residual ownership across varying pool ratios requires a separate policy and risk-capacity design.

## L. Deployment Readiness

Migration **202611210007** is required. It was tested against a disposable PostgreSQL database with legacy and current wallet activity. Hosted staging has not been verified. Production code, data, and configuration were not changed. The correction is ready for isolated staging, and production deployment remains gated on that verification.

Before a release, rehearse the migration and recovery against an isolated restore. Compare pre/post receipts, run the read-only audit, verify whole burns and locked backing, confirm the supply status, and record the opening advances. The migration aborts on inconsistent Spin history. Once exact receipts exist, an old settlement implementation would ignore their backing, so keep the migration in place and pause Spin if a rollback is needed. Preserve all receipts and restore or repair through a reviewed recovery procedure.
