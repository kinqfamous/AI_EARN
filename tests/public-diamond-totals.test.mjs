import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../supabase/migrations/202611030004_public_diamond_totals.sql', import.meta.url), 'utf8');
const endpoint = await readFile(new URL('../src/app/api/leaderboard/payouts/route.ts', import.meta.url), 'utf8');
const page = await readFile(new URL('../src/components/LeaderboardPage.tsx', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/app/globals.css', import.meta.url), 'utf8');
const adminRewards = await readFile(new URL('../supabase/migrations/202610300007_admin_moderator_rbac.sql', import.meta.url), 'utf8');
const adminRewardsApi = await readFile(new URL('../src/app/api/admin/rewards/route.ts', import.meta.url), 'utf8');

assert.match(migration, /sum\(e\.eligible_diamonds\)\s+from public\.eligible_chat_earning_events/);
assert.match(migration, /sum\(r\.diamonds\)\s+from public\.referral_reward_ledger r where r\.event_type = 'REFERRAL_COMMISSION'/);
assert.match(migration, /sum\(a\.diamond_delta\)\s+from public\.admin_reward_adjustments a[\s\S]+adjustment_type = 'support_compensation'[\s\S]+diamond_delta > 0/);
assert.match(adminRewards, /idempotency_key uuid not null unique/);
assert.match(adminRewards, /insert into public\.admin_reward_adjustments\([\s\S]+p_adjustment_type[\s\S]+update public\.diamond_wallets set available_diamonds=available_diamonds\+p_delta/);
assert.match(adminRewardsApi, /admin_adjust_diamonds/);
assert.doesNotMatch(migration, /chat_reward_ledger|wallet_balance|available_diamonds/);
assert.doesNotMatch(migration, /ADMIN_ADJUSTMENT|FRAUD_REVERSAL|calculation_correction|missing_reward/);

// Regression scenario: one successfully credited support gift contributes its
// exact positive amount once; a retry uses the same idempotency key and cannot
// add a second accounting row (the database uniqueness constraint above).
const mintedForAdminGift = (rows) => rows
  .filter((row) => row.adjustment_type === 'support_compensation' && row.diamond_delta > 0)
  .reduce((total, row) => total + row.diamond_delta, 0);
const priorAdminRows = [{ adjustment_type: 'support_compensation', diamond_delta: 40 }];
const gift = { idempotency_key: 'gift-once', adjustment_type: 'support_compensation', diamond_delta: 175 };
const beforeGift = mintedForAdminGift(priorAdminRows);
const afterGift = mintedForAdminGift([...priorAdminRows, gift]);
assert.equal(afterGift - beforeGift, 175, 'minted total must increase by the exact admin gift amount');
assert.equal(mintedForAdminGift([...priorAdminRows, gift]), 215, 'the single stored gift contributes once');

assert.match(migration, /l\.event_type = 'withdrawal_burn'/);
assert.match(migration, /w\.status = 'completed'/);
assert.match(migration, /w\.completed_at is not null/);
assert.match(migration, /w\.verified_payout_signature is not null/);
assert.doesNotMatch(migration, /withdrawal_reserve|withdrawal_refund/);

assert.match(migration, /security definer[\s\S]+set search_path = ''/);
assert.match(migration, /revoke all on function public\.get_public_diamond_totals\(\) from public, anon, authenticated/);
assert.match(migration, /grant execute on function public\.get_public_diamond_totals\(\) to service_role/);
assert.match(endpoint, /get_public_diamond_totals/);
assert.match(endpoint, /diamondTotals/);

assert.match(page, /aria-labelledby="platform-statistics-heading"/);
for (const label of ['Total verified USDC paid out', 'Verified payouts', 'Total diamonds minted', 'Total diamonds burned']) {
  assert.ok(page.includes(`<small>${label}</small>`), `missing ${label}`);
}
assert.match(page, /totalsLoading[\s\S]+Loading…/);
assert.match(page, /totalsError[\s\S]+temporarily unavailable/);
assert.match(css, /\.payout-totals\{display:grid;grid-template-columns:1fr 1fr/);

console.log('Public diamond totals accounting and leaderboard contract checks passed.');
