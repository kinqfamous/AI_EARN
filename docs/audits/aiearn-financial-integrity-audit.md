# AI EARN financial integrity audit

**27 November 2026 · Source and disposable PostgreSQL evidence**

## Assessment and open risks

| Finding | Evidence | Containment and permanent decision |
| --- | --- | --- |
| FIN-001 · High | The current manual association and review chain spans `202610300009_sol_usdc_payment_intents.sql` and `202611010008_subscription_reward_policy.sql`. The first links a received payment to an intent and the second validates the review role and linked intent before activation. The review does not compare verified base units to quoted base units. The automatic path is distinct and checks the exact quote. | Require independent exact-amount comparison for staff approval and hold mismatches. Add amount, quote and receipt-status checks atomically. Decide whether late, overpaid, underpaid or independently attributed transfers enter a separate auditable exception/refund queue. This affects payment eligibility and accounting. |
| FIN-002 · High | `isFinalizedManualPayout` checks signature, finality, recipient ATA, native mint and net received units. The manual path has no expected source/authority argument. The automated verifier does bind source and authority. | Require treasury-origin evidence in staff review and hold ambiguous confirmations. Approve source verification, a treasury wallet rotation policy and handling for historical and multisig senders before changing settlement. |
| FIN-003 · Medium | The payment manual-review POST merges by intent and resets review status and metadata. This can change the evidence trail without changing the actual Solana receipt. | Preserve adjudicated attempts and restrict state transitions in SQL. Decide whether pending submissions are editable and how new evidence reopens an investigation. |

There is no evidence in this audit of actual loss, duplicate hosted credit, pool insolvency or exploitation. A ledger or chain reconciliation needs authorized read-only records and the current migration version.

## Accounting architecture and modification paths

`diamond_wallets` stores available, reserved and burned counters. Domain ledgers and operation records explain movements. Reviewable snapshots preserve request IDs, quotes and settlement decisions. Wallet row locks, scoped advisory locks, state transitions and unique constraints protect sampled flows. Some internal pools and liabilities sit outside wallet reserves and are explicitly composed into public totals.

| Path | Supply and accounting behavior | Evidence boundary |
| --- | --- | --- |
| Eligible chat and Free/paid allowance | Guard and reserve quota/reward capacity, settle completed server rewards, issue referral earning events, release aborted capacity. | Mocked idempotency and reward tests plus local policy SQL. Full independent cross-feature races remain open. |
| Manual rewards and platform treasury | Staff adjustment or treasury operation, credit/burn/transfer with separate ledgers, approvals and audit. | Platform Wallet and treasury access native fixtures passed. |
| Referrals | Attribution records eligibility, hourly settlement allocates credits, users claim through dedicated settlement paths. | Worker and unit fixtures. One baseline migration contract fails. Hosted liability and historical totals unverified. |
| Community Tasks, platform tasks and quests | Reserve campaign funding, release/refund closure and failed work, transfer earned rewards or mint approved platform awards and fees per campaign policy. | Campaigns SQL passed 17 transactional groups with aggregate supply checks. |
| Subscriptions, discounts and expiration | Verified USDC purchase activates a snapshotted tier; entitlement and reward rules govern subsequent earnings. Scheduled expiry updates subscription state. | Local policy and price fixtures. FIN-001 and FIN-003 remain. Live catalog and migrations were unavailable. |
| USDC deposits | Amount quote, expiry, referral/plan conditions and signature uniqueness in SQL. Verify finalized on-chain transfer by signature, recipient, mint and base units. | Payment verification and Helius retry tests are local. Hosted credit/reconciliation unavailable. |
| USDC withdrawals | Debit available into reserve, quote net USDC and fee, release on failure or burn after confirmed payout. Latest manual completion source debits reserve and burns `requested_diamonds`, including the fee portion. | Ledger assertions and local guards. FIN-002 remains. No actual chain transaction initiated. |
| Careers | Paid registration, CV or successful new-job discovery settle wallet fees. Failed or stale reservations release through independent recovery. Browse workspace feed carries no Diamond debit. | PGlite and native PostgreSQL. The finance regression observed 34 burns in the seeded predecessor, 27 after regression and 47 after repair including new Careers burns. Historical erased rows may be unrecoverable. |
| Diamond Flip | Prepare, accept and settle wager, controlled pool liability, fee burn, idempotent recovery, stake liquidity claims. | Native PostgreSQL minimal fixture passed 15 groups. Full service integration and effective deployed limits unverified. |
| Diamond Spin and promotions | Shared pool, daily/free entitlement, payout and fee ledger with internal arithmetic. | Native PostgreSQL covered exact fractional accounting, races, expiry, promotion limits and exactly-once settlement. Hosted configuration unverified. |
| Predict Number | Entry reservation, time-gated round close, allocation, refunds, claim, claim-all and fee burns. | Local fixture verified ticks, recovery, wins/refunds and claims. Full Supabase runner and hosted round scheduler unverified. |
| Universal Stake | Deposit/share issuance, PNL, claim, accrued fees, protected equity and pending cooldown withdrawals. | Native PostgreSQL exercised proportional PNL, universal pool cutover, risk cap and idempotency. Hosted assets versus obligations unverified. |
| Account deletion | Reviewed exact acknowledged available balance burn with private historical record, after blocker validation. | Source and Careers supply fixture. Full identity closure and its effect on all liabilities remain unverified. |
| Maintenance/backfills and historical migrations | Historical migration source includes balance repairs and seed/backfill behavior. Operator SQL and deployment state are outside the source audit. | No historical records changed. See the direct-write source index below. |

## Reconciliation and deployment gates

For each isolated replay compare opening plus credits minus debits to closing available plus reserved. For pool flows reconcile equity, shares, claimable/liability and cooldown reserves separately, then tie the totals to the public supply definition. Flag rounding at base-unit conversion and pool-share precision boundaries. Compare exact quote amount, stored signature, treasury source, mint, destination and finality in authorized read-only production exports, with redacted identifiers in any published evidence. Reconcile all burn categories including direct historical account closures. A public counter labeled verified is an application output.

The next financial test matrix needs independent connections racing a single wallet between Careers, withdrawal, game play, task funding and Stake, then includes duplicate/late callbacks, worker restarts, no client acknowledgement and expired reservation recovery. Current evidence proves fixture-specific races and idempotency. Real on-chain payouts, credits, balances and historical production data were untouched.

## Direct wallet write source index

This index lists migration files containing a direct `INSERT INTO` or `UPDATE` against `diamond_wallets`, including historical definitions. The feature table tracks indirect ledger and worker entry points. Hosted catalog and operator write access remain unverified.
- `supabase/migrations/202610300001_stack_subscription_rewards.sql`
- `supabase/migrations/202610300002_referrals.sql`
- `supabase/migrations/202610300003_withdrawals.sql`
- `supabase/migrations/202610300007_admin_moderator_rbac.sql`
- `supabase/migrations/202610300011_authoritative_chat_diamond_minting.sql`
- `supabase/migrations/202610300012_manual_withdrawal_payouts.sql`
- `supabase/migrations/202610310001_subscription_rewards_promotions.sql`
- `supabase/migrations/202611010001_referral_reward_claims.sql`
- `supabase/migrations/202611010004_optional_withdrawal_review_reasons.sql`
- `supabase/migrations/202611010006_restrict_referral_claims.sql`
- `supabase/migrations/202611010008_subscription_reward_policy.sql`
- `supabase/migrations/202611080001_predict_number.sql`
- `supabase/migrations/202611080004_prediction_claim_all.sql`
- `supabase/migrations/202611100001_diamond_flip.sql`
- `supabase/migrations/202611100002_diamond_flip_configurable_fees.sql`
- `supabase/migrations/202611100006_diamond_flip_ui_terms_and_global_stats.sql`
- `supabase/migrations/202611110007_diamond_flip_audit_remediation.sql`
- `supabase/migrations/202611130001_tasks_quests_community.sql`
- `supabase/migrations/202611130004_platform_diamond_wallet.sql`
- `supabase/migrations/202611130005_treasury_access_visibility.sql`
- `supabase/migrations/202611210001_stake_foundations.sql`
- `supabase/migrations/202611210003_stake_diamond_flip.sql`
- `supabase/migrations/202611210004_diamond_spin_settlement.sql`
- `supabase/migrations/202611210007_diamond_spin_fractional_accounting.sql`
- `supabase/migrations/202611210009_universal_stake_pool.sql`
- `supabase/migrations/202611250002_google_auth_onboarding.sql`
- `supabase/migrations/202611250003_account_deletion_burn.sql`
- `supabase/migrations/202611260001_careers_foundations.sql`
- `supabase/migrations/202611260007_careers_financial_reconciliation.sql`
