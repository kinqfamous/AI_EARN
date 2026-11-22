# Diamond Spin and Stake implementation and release report

21 November 2026

The [financial audit and fractional accounting migration](diamond-spin-financial-audit-2026-11-21.md) supersede this report’s description of complimentary payout timing.

Diamond Spin, universal Stake, and Free Spin Management are implemented in the AI EARN workspace. The focused API suite, native PostgreSQL financial tests, and loopback Chromium checks passed. Hosted staging remains a release gate because the current Netlify testing alias uses the production Supabase wallets, positions, and ledger.

## Architecture and delivered features

The implementation uses the existing Next.js application shell, Earn More registry, Supabase service-role RPCs, Diamond wallet, admin authorization, notifications, and subscription reward ledger. Earn More links to Stake above the games and to Diamond Spin in the games section. Predict Number keeps its existing reward pool and entry flow.

Diamond Spin uses a five-reel, three-row board and pays the highest qualifying Diamond match once. Other qualifying symbol categories each pay once. The game persists its server-generated grid, request ID, result, payout, and rewards in the same transaction. A browser can recover the exact request after a refresh or disconnect. Rules and fees are available in the game dialog.

Stake adds General Stake and Diamond Spin Stake. The Diamond Flip position manager is available through Stake and through its existing URL. The dashboard shows current equity, pending unstakes, protected profits, principal, and realized and unrealized PNL for new positions. The legacy ledger does not carry the same historical cost-basis fields as the new pools, so the dashboard uses Diamond Flip’s existing lifetime net PNL figure.

Free Spin Management supports verified account search, one-user and batch grants, limited promotions, eligibility choices, start and expiration times, and pause controls. A promotion allows one claim per eligible account. Accounts with an existing restriction cannot claim. When available, the audit records shared network evidence from AI EARN’s existing signed observation system. The observation supports review without deciding that two verified accounts belong to one person.

## Source and migration map

| Area | Files |
| --- | --- |
| Earn More and navigation | [Earn More page](../src/components/EarnMorePage.tsx), [Earn More API](../src/app/api/earn-more/route.ts), [app routing](../src/components/App.tsx) |
| Spin and Stake interfaces | [Diamond Spin](../src/components/diamond-spin/DiamondSpinPage.tsx), [reel styles](../src/components/diamond-spin/DiamondSpin.module.css), [Stake](../src/components/stake/StakePage.tsx), [Diamond Flip](../src/components/diamond-flip/DiamondFlipPage.tsx) |
| Player APIs | [Spin](../src/app/api/diamond-spin/route.ts), [Stake](../src/app/api/stake/route.ts), [Diamond Flip](../src/app/api/diamond-flip/route.ts), [shared errors and switches](../src/lib/diamond-spin/server.ts) |
| Administration | [management panel](../src/components/admin/DiamondSpinManagementPanel.tsx), [admin route](../src/app/api/admin/diamond-spin/route.ts), [management routing](../src/components/admin/ManagementPage.tsx) |
| Verification | [database runner](../scripts/test-stake-diamond-spin-db.mjs), [SQL assertions](../tests/sql/stake_diamond_spin_financial.sql), [reward and admin assertions](../tests/sql/diamond_spin_rewards.sql), [probability simulation](../tests/sql/diamond_spin_probability.sql), [API tests](../tests/stake-diamond-spin-api.test.mjs), [browser tests](../tests/stake-diamond-spin.browser.mjs) |

| Migration | Database change |
| --- | --- |
| [202611210001](../supabase/migrations/202611210001_stake_foundations.sql) | New pools, ownership shares, wallet operations, protected profits, cooldown liabilities, funding snapshots, and journal |
| [202611210002](../supabase/migrations/202611210002_diamond_spin_reels.sql) | Versioned private probability settings, secure draws, reel generation, and matching |
| [202611210003](../supabase/migrations/202611210003_stake_diamond_flip.sql) | Legacy admission and settlement bridge, combined liquidity, and owner-scoped unstake release |
| [202611210004](../supabase/migrations/202611210004_diamond_spin_settlement.sql) | Spin transactions, receipts, entitlements, payout fee carry, and subscription history |
| [202611210005](../supabase/migrations/202611210005_diamond_spin_chat_and_burn.sql) | UTC Crown quota, supply reconciliation, and global burn statistics |
| [202611210006](../supabase/migrations/202611210006_diamond_spin_promotions.sql) | Grants, promotions, capacity enforcement, audit data, and launch controls |

## Diamond Flip preservation and Stake accounting

The migration fixture created legacy shares, an Auto Reinvest OFF preference, a pending withdrawal, a live liability reservation, and a game ledger using the pre-Stake RPCs. After migration, the test compared legacy position, pool, withdrawal, accepted-flip, and ledger records against their originals. The accepted flip settled using its original funding. Journal reconciliation and withdrawal timestamp checks passed. Newly accepted flips use a funding snapshot and the original coin result, wager fee, and payout logic. Shared Stake activation fixes future Diamond Flip protected-profit claim quotes at 10%. Existing quote and historical settlement records remain available for audit.

Each pool holds whole-Diamond equity and high-precision numeric shares. With Auto Reinvest ON, gains remain in the position. With it OFF, whole-Diamond gains move from equity to the protected balance using the same post-gain share price. Fractional gains stay in equity. Claims deduct a 10% fee with a fractional carry and credit the rest to the wallet. Unstake requests fix their redeemable value when the pool can safely reserve it. The reserved amount leaves risk-bearing equity and can be finalized after the original 24-hour cooldown. Deposits, unstaking, and automatic reinvestment carry zero fees.

General capital stays assigned to the games backing open exposures. After securing those exposures at twice the outstanding General commitment, the remaining capital is assigned by each enabled game’s weight. Weight 1 is the starting value for each registered game. Administrators explicitly enable the allocations. Each wager records the General and independent contribution, risk, and settled PNL. The same ratio splits the maximum loss and the realized PNL. Whole-Diamond allocation rounds the General component and the independent pool takes the exact residual. A common General pool lock prevents double commitments across games. Each game also applies a 50% combined exposure cap and verifies each funding component’s backing.

A paid wager of 100 Diamonds needs capacity for up to 310 Diamonds of net pool loss. The maximum payout is 400 Diamonds, funded in part by the 90 Diamonds that remain after the entry burn. A complimentary spin at the same denomination requires capacity for all 400 Diamonds of gross payout. Any complimentary spins it earns are persistent entitlements that undergo their own admission checks. Crown and Starter rewards use the chat and subscription systems. Global supply accounting counts Spin and Stake burns once and includes new equity, protected balances, and pending unstakes as locked.

## Randomness and economic results

PostgreSQL samples unbiased integers from pgcrypto’s gen_random_bytes. The model selects a primary reward profile and samples a board that evaluates to that profile. The board determines what pays. The primary draw uses ranges totaling 5,000, 4,000, 900, and 100 out of 10,000 for no reward, regular Diamond, special, and rare. Symbol selection is independent of balance, losses, previous outcomes, and staker PNL.

The internal version 1 primary weights use 3,500 for three Diamonds and 500 for four Diamonds. Moon, Crown, and Boost each use 300. The rare category uses 99 for Mega Hit and 1 for Gold. In 10% of special profiles, three Diamonds accompany the special reward. In 10% of Mega profiles, Moon accompanies Mega. In 10% of Gold profiles, Crown accompanies Gold. The highest qualifying category determines classification. The rewards themselves can overlap.

| Outcome | Expected rate | Observed in 500,000 native PostgreSQL draws |
| --- | --- | --- |
| No reward | 50% | 250,286 (50.0572%) |
| Regular Diamond | 40% | 200,009 (40.0018%) |
| Special | 9% | 44,817 (8.9634%) |
| Rare | 1% | 4,888 (0.9776%) |
| Gold across all categories | 0.01% | 53 (0.0106%) |
| Multiple qualifying categories | 1% | 5,011 (1.0022%) |

All prespecified tolerance checks passed. The observed effective Diamond RTP was 73.83% using the empirical payout and bonus frequencies.

For one wager unit, immediate expected gross payout is 0.6781. Each spin produces an average of 0.09099 Moon and Boost descendants combined. With full redemption, a paid spin produces an average of 0.10010 complimentary descendants over its entire chain. The expected gross pool payout across the chain is 74.60% of the paid wager, including the complimentary burn liability. Expected player Diamond RTP is **73.92%** after complimentary payout burns. Expected Diamond-only pool PNL is **15.40% of paid turnover** after paid entry burns. These expectations assume unchanged model weights, full redemption at the original denomination, and sufficiently long fee-carry accounting.

The same chain awards an average of 0.16507 Crown chat slots and 0.00011001 Starter terms per paid spin. Crown costs depend on uptake, the applicable chat allocation, and remaining 30-day capacity. Starter costs depend on eventual activation, usage, and the marginal cost of granting or extending the plan. These obligations are separate from pool PNL. At full redemption, ten promotional spins worth 50 Diamonds each have an expected gross pool cost of roughly 373 Diamonds, including descendants. Each individual 50-Diamond complimentary play requires 200 Diamonds of capacity.

Per the approved reward rules, complimentary fractions carry forward across an account’s free spins and respins. For example, two 15-Diamond gross payouts burn one and two Diamonds, in that order when the account starts with zero carry. A Gold win restarts active Starter and audits the prior subscription and earnings counter. With a vacant slot, it grants Starter immediately. An account at the three-plan cap receives a saved Gold entitlement and can activate it once a slot opens.

## Verification and security findings

The optimized production build, TypeScript checks, and ESLint completed. ESLint reported an existing image-element warning in the management page. The repository-wide run passed 418 of 422 tests. Four unrelated checks failed on Roadmap copy, an older App routing assertion, sitemap URL formatting, and a treasury test harness import for the existing fraud module. Those failures were outside the Stake and Diamond Spin changes.

- Native PostgreSQL exercised new migrations against legacy RPC-created records in a disposable fixture. It checked gross and net payout conservation, per-wager risk and PNL, fee burns, protected claims, cooldowns, supply reporting, Gold deferral and renewal, Crown UTC quotas, and database grants.
- Separate PostgreSQL connections raced 21 users for ten promotion slots, replayed one paid request six times, and attempted one complimentary redemption under four different request IDs. The campaign issued ten entitlements, the paid request settled once, and the complimentary entitlement was consumed once. Shared General commitments stayed within backing.
- API tests covered authenticated ownership, trusted mutation origins, whole-Diamond wager validation, server authority over results, disabled participation, liquidity rejections, and super-admin MFA. The existing Diamond Flip API and UI regression suite and all 15 legacy database scenario groups passed.
- Loopback Chromium exercised 320px, 390px, and 1280px layouts in light and dark modes. The mocks supplied account and wallet responses. Browser checks covered normal reel motion, reduced motion, the rules dialog, server-result display and highlighting, result recovery after refresh, saved complimentary spins, Stake confirmations, an interrupted spin response, and admin grant and promotion creation.
- Private tables use row-level security and grant no direct browser access. Public-schema financial RPCs grant execution to the service role. Next.js verifies the current user for account operations and requires a current super-admin session with MFA for admin writes. Database rollback covers wallet changes, burns, outcomes, rewards, and reservations in the failed transaction.

## Configuration and release gates

Run the focused API checks with node --test tests/stake-diamond-spin-api.test.mjs. The native database runner requires a disposable PostgreSQL server at /tmp/aiearn-spin-pg on port 55483 with TCP listening disabled. Use STAKE_SPIN_TEST_TARGET=disposable-local-postgres npm run test:stake-diamond-spin-db. Set STAKE_SPIN_PROBABILITY=1 to repeat the 500,000-draw simulation. The browser runner uses the existing loopback app and Playwright fixtures through npm run test:stake-diamond-spin-browser.

The deployment switch and database launch state are independent. Supply the existing Supabase URL and role credentials plus DIAMOND_SPIN_ENABLED and STAKE_ENABLED in the appropriate Netlify Functions context. Both new switches default to false in the example environment. The chat reward policy must be active at launch so Crown can be fulfilled through the authoritative allocation path. Enable eligible games’ General allocations in Free Spin Management when their audited funding is ready. Apply the migrations in order and refresh the PostgREST schema before deploying the matching app.

| Remaining item | Severity and impact | Correction | Launch gate |
| --- | --- | --- | --- |
| Hosted staging shares the production Supabase project | High. Test wagers could mutate real wallet and pool balances. | Attach an isolated Supabase project to a staging deploy. Run the complete migration chain, real sign-in and MFA, result recovery, fee burns, and concurrent promotion claims there. | Yes |
| Production restore and reconciliation rehearsal | High. Legacy DDL must preserve financial records and production lock duration is unmeasured. | Verify a Supabase backup or point-in-time recovery, restore it in isolation, capture pre/post reconciliations, and measure migration and settlement locks on representative data. | Yes |
| Production-shaped load and recovery tests | High. The shared General lock serializes settlement and realized-profit segregation touches eligible providers. | Measure throughput, lock waits, retries, and scheduler recovery under representative load in isolation. | Yes |
| Legacy PNL breakdown | Low. Historical Diamond Flip uses a lifetime net PNL figure while new pools have a cost-basis split. | Reconcile any later cost-basis backfill against the immutable legacy ledger before presenting new historical metrics. | No |

For pre-activation rollback, keep both switches off and revert the application deployment. Rehearse schema restoration from the isolated backup. Once balances or entitlements exist in the new tables, pause admission and keep settlement, claims, and unstake finalization available. Use a verified restore or a reviewed forward repair that retains every ledger entry and entitlement. Dropping new tables after transactions would discard obligations.

No production deployment, production migration, live balance test, or production configuration change was made.
