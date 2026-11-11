# Diamond Flip fee management update — 10 November 2026

This fee/economics report is historical. Its earlier isolated-staging deployment
recommendation is superseded by the shared Active / Coming Soon / Paused workflow in
[staging.md](staging.md). The fee calculations described here remain unchanged.

Local branch: `codex/diamond-flip`. No push, merge, deployment, real-user balance
change or Supabase migration was performed. Existing unrelated edits were preserved.
The original Diamond Flip migration remains unchanged; a new local migration is
ready for review. Database validation used only disposable synthetic fixtures.

## 1. Fee-system changes

Two independently configurable fees now default to 10%: the trader wager fee and
liquidity profit Claim All fee. Trader fees are charged once on the original wager
and burned at settlement. Claim fees are deducted only when segregated profits
are successfully claimed. Neither fee credits any treasury or other user's wallet.

## 2. Files changed in this update

```text
src/lib/diamond-flip/rules.ts
src/lib/diamond-flip/types.ts
src/lib/diamond-flip/server.ts
src/app/api/diamond-flip/route.ts
src/components/diamond-flip/DiamondFlipPage.tsx
src/components/admin/DiamondFlipManagementPanel.tsx
tests/diamond-flip-foundations.test.mjs
tests/diamond-flip-api.test.mjs
tests/sql/diamond_flip.sql
scripts/test-diamond-flip-db.mjs
docs/diamond-flip/engineering-report.md
docs/diamond-flip/staging.md
```

New files:

```text
supabase/migrations/202611100002_diamond_flip_configurable_fees.sql
tests/sql/diamond_flip_fees.sql
docs/diamond-flip/fee-management-update.md
```

The coin component and animation, withdrawal processor and cooldown rules were not
changed. The concurrency fixture now identifies the actually rejected wager
instead of assuming which request loses a race. A larger actual losing wager
creates whole-diamond manual profits for claim-race tests; tiny fractional gains
correctly remain invested rather than creating fictitious claimable balances.

## 3. Local migration

The additive `202611100002_diamond_flip_configurable_fees.sql`:

- Allows configurable trader `fee_bps`, adds `claim_fee_bps` and a claim-fee revision UUID.
- Adds immutable per-flip fee basis points, preserving existing 10% snapshots.
- Adds `diamond_flip_claims`, with owner, gross, rate, exact fee/net, fee revision,
  quote expiry and completion timestamp. A pending quote holds no financial assets.
- Adds cumulative net claims and claim-fee burns to positions. Prior free claims,
  if any, retain their gross=net accounting rather than being charged retroactively.
- Replaces fee-dependent wager limits/acceptance, claim, snapshot and admin RPCs;
  the original fee-free liquidity claim action rejects new claims.
- Extends permitted ledger burn sources and global burn breakdowns.
- Adds versioned terms describing both configurable fees. New play/deposits require
  current terms; existing claims and withdrawals do not forfeit ownership or require
  reacceptance to recover funds.
- Applies RLS, narrow grants and immutability controls to new claim records and helpers.

No applied migration history was rewritten. Apply both Diamond Flip migrations
in order only to a reviewed isolated staging project when testing is authorized.

## 4. Admin controls

The existing Diamond Flip admin panel shows Trader Fee (%) and Liquidity Profit
Claim Fee (%), saved values, descriptions, and separate burn monitoring. Both
controls use the existing super-admin authorization, MFA and audit-reason flow.
PostgreSQL validates rates and logs old/new configuration values transactionally.
Moderators and clients cannot change fee policy or directly edit financial records.

## 5. Trader snapshots

For original wager W and basis-point rate R:

`F = floor(W × R / 10000)`, `N = W − F`, `winning payout = 2N`.

Each accepted flip records R, F and N. Settlement uses those fields rather than
current settings. A database trigger rejects changes to accepted monetary snapshots.
The UI confirms the fee and passes the expected rate; a changed rate rejects a
new acceptance. Replays of an already accepted flip retain its original economics.
Pool exposure and max wagers use the actual net wager at the applicable rate.

At defaults: a 10 wager burns 1, pays 18 on a win, and moves 9 into/out of the pool.

## 6. Claim snapshots and confirmations

`diamond_flip_claim_preview` returns a server-calculated Claim All quote with
identifier, gross balance, fee basis points, actual burned amount, net credit and
five-minute expiry. Repeated unchanged previews reuse the same quote.

`diamond_flip_claim` takes only the authenticated owner and quote identifier. It
locks the pool, quote, position and wallet consistently. It rejects changed gross
balances, changed fee revisions (including changes away and back), or expired
unaccepted quotes. It then consumes the entire gross liability, credits only net,
burns the fee, appends the journal, and completes the claim in one transaction.

Thus the quoted rate becomes the accepted claim snapshot only when confirmed and
locked against current state. No separate asynchronous claim queue is introduced.
A completed retry returns the original result even if rates later change or the
quote expires. Failed credits roll back burns, credits, liabilities and completion.
Claim ownership is checked in the database; browser-supplied gross/net/fee/user
values are ignored by the API. Partial claims were not added.

## 7. Exact rounding and permitted rates

All rates are integer basis points, representing 0.01 percentage-point increments.
Trader rates permit **0–99.00%**; claim rates permit **0–100.00%**. Negative,
fractional-basis-point, nonnumeric, non-finite and out-of-range settings are rejected.
Trader settings cannot make a valid wager's net amount zero.

All fees use integer arithmetic and **round down per transaction**. Default 10%
fees remain exact on wagers divisible by 10. Other rates can yield a fractional
mathematical fee; its fractional part remains in the wager/claim instead of being
burned or recorded as dust. No fractional spendable balance is introduced.

Examples: 12.50% of a 10 wager burns 1 and leaves net wager 9; 12.50% of a gross
110 profit claim burns 13 and credits 97. Default 10% of a 6-diamond claim burns
0 and credits 6. Splitting into separate claims is not offered; Claim All rounds
once on its gross balance. At a configured 100% claim fee, the explicitly shown
net credit is zero and the full gross claim is burned.

## 8–9. Ledger integration and global burns

Trader burns retain event `settlement`; provider claim burns use `profit_claim`.
Claim journal details include claim ID, gross amount, rate, actual fee and net.
Completed claim records and ledger rows are immutable. Position totals distinguish
gross claimed, net received and claim fees burned; displayed profit/loss includes
the actual net realized proceeds after fees.

Conservation remains exact:

- Claim: `gross = net wallet credit + burn` (100 = 90 + 10 at defaults).
- Loss: `wager = pool gain + burn` (10 = 9 + 1 at defaults).
- Win: `wager + pool contribution = payout + burn` (10 + 9 = 18 + 1).

Global `diamondFlipDiamondsBurned` includes both sources exactly once, with separate
`diamondFlipTraderDiamondsBurned` and `diamondFlipClaimDiamondsBurned` breakdowns.
The prior minted definition and withdrawal/Prediction burn sources are unchanged.
No referral commission or chat-leaderboard earning event is generated.

## 10. Profit-claim UI

Claim Profits opens a confirmation showing gross balance, current rate, exact burn,
and server-calculated net credit. Confirm Claim is explicit. Successful messaging
uses the stored backend result: “Successfully claimed 90 diamonds. 10 diamonds were
burned as the claim fee.” Uncertain network results retain the same claim ID for
safe recovery; a stale quote closes without a false success message and requires
another preview. History displays the recorded rate, gross, wallet delta and burn.
Wallet, claimable and gross/net/burn totals refresh after confirmation.

## 11. Validation

- `npm run typecheck`: passed.
- `npm run test:diamond-flip`: passed, both test files.
- Direct foundation execution: 6 named tests passed.
- Direct API/scheduler execution: 5 named tests passed.
- `node --experimental-strip-types --test tests/*.test.mjs`: all 51 files passed.
- `DIAMOND_FLIP_TEST_TARGET=disposable-local-postgres node scripts/test-diamond-flip-db.mjs`:
  11 scenario groups passed on actual isolated PostgreSQL 18.6, including 1,000 flips
  and 40 providers. The runner executes the actual migrations against a minimal
  existing-schema fixture; it does not substitute JavaScript models for SQL behavior.
- Production build with empty database credentials and participation disabled: passed.
  The pre-existing ManagementPage `<img>` optimization warning remains.
- `git diff --check`: passed.

Tests cover default and variable fees, immutable accepted rates, claims of 100 ->
90+10, round-down boundaries including 0/100% rates, stale fee/balance confirmations,
claim-credit rollback/retry, exactly-once burns, permissions, variable-rate risk
limits, six simultaneous claims and an admin fee-change race. Existing staking,
24-hour withdrawal, pause/expiry recovery, conservation and other financial tests
remain covered. The first expanded concurrency run exposed two fixture assumptions
(request ordering and subdiamond profits); both fixtures were corrected and rerun.

Full Supabase/PostgREST/Auth integration, PostgreSQL 17 staging, browser journeys,
and Netlify scheduled invocation were not executed. No production tests were run.

## 12–14. Preserved rules and remaining work

Deposits, liquidity withdrawals, compounding and mode changes remain **0% fee**.
The 24-hour minimum withdrawal cooldown, backing reservation and automatic release
remain intact. Claiming already segregated profits does not enter that queue.
Free/expired subscribers can still claim or withdraw; pauses do not block existing
financial recovery. Coin animation, ownership and launch behavior are preserved.

No fee-policy decision remains open. The branch remains **READY FOR ISOLATED
STAGING TESTS**, not approved for production. Review the two migration files and
follow [staging.md](staging.md) for the full-stack checks still required. Nothing
has been pushed, merged, deployed or applied to a real Supabase project.
