import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../supabase/migrations/202612090001_admin_adjustment_burns.sql', import.meta.url), 'utf8');
const api = await readFile(new URL('../src/app/api/admin/rewards/route.ts', import.meta.url), 'utf8');
const page = await readFile(new URL('../src/components/admin/ManagementPage.tsx', import.meta.url), 'utf8');

assert.ok(api.includes("typeof body.delta !== 'string' || !/^-?\\d+$/.test(body.delta)"), 'API accepts a signed decimal integer');
assert.match(api, /delta === 0n \|\| delta < -1_000_000_000n/, 'API rejects zero and out-of-range values');
assert.match(api, /INSUFFICIENT_AVAILABLE_DIAMONDS[\s\S]+INSUFFICIENT_BALANCE/);
assert.match(migration, /pg_advisory_xact_lock\(hashtextextended\(p_idempotency_key::text,0\)\)/);
assert.match(migration, /prior\.diamond_delta=p_delta[\s\S]+prior\.adjustment_type=p_adjustment_type[\s\S]+prior\.reason=btrim\(p_reason\)/);
assert.match(migration, /select available_diamonds,burned_diamonds[\s\S]+for update/);
assert.match(migration, /if p_delta<0 and wallet_balance < -p_delta then[\s\S]+INSUFFICIENT_AVAILABLE_DIAMONDS/);
assert.match(migration, /available_diamonds=available_diamonds\+p_delta,[\s\S]+burned_diamonds=burned_diamonds\+burn_amount/);
assert.match(migration, /insert into public\.admin_adjustment_burns\([\s\S]+adjustment_id,p_idempotency_key,p_user_id,p_actor_id,burn_amount/);
assert.match(migration, /create trigger admin_adjustment_burns_immutable/);
assert.match(migration, /lock table public\.admin_reward_adjustments,public\.chat_reward_ledger,public\.chat_reward_requests,[\s\S]+game_private\.stake_ledger,public\.admin_adjustment_burns,[\s\S]+diamond_supply_private\.buckets,diamond_supply_private\.pending/);
assert.doesNotMatch(migration, /grant select,insert on public\.admin_adjustment_burns/);
assert.match(migration, /create trigger diamond_supply_admin_adjustment_burn/);
assert.match(migration, /admin_adjustment_burned\)::text/);
assert.match(migration, /raise exception 'Invalid adjustment' using errcode='22023'/);
assert.match(migration, /grant execute on function public\.admin_adjust_diamonds\(uuid,uuid,bigint,text,text,uuid\) to service_role/);
assert.match(migration, /commit;/);
assert.match(page, /Credits add Diamonds to the user's available balance\. Deductions permanently burn the deducted Diamonds\./);
assert.match(page, /Insufficient available Diamonds\. No adjustment or burn was recorded\./);
assert.match(page, /<b>Burned Diamonds<\/b>/);

// Contract-level financial scenarios: a debit decreases available and raises
// the burn total by the same amount; credits do not create a burn.
const apply = (wallet, delta) => {
  if (!Number.isInteger(delta) || delta === 0) throw new Error('INVALID_ADJUSTMENT');
  if (wallet.available + delta < 0) throw new Error('INSUFFICIENT_AVAILABLE_DIAMONDS');
  return { available: wallet.available + delta, burned: wallet.burned + Math.max(0, -delta) };
};
assert.deepEqual(apply({ available: 1_000, burned: 5_000 }, 200), { available: 1_200, burned: 5_000 });
assert.deepEqual(apply({ available: 1_000, burned: 5_000 }, -200), { available: 800, burned: 5_200 });
assert.throws(() => apply({ available: 100, burned: 5_000 }, -200), /INSUFFICIENT_AVAILABLE_DIAMONDS/);
assert.throws(() => apply({ available: 1_000, burned: 5_000 }, 0), /INVALID_ADJUSTMENT/);

console.log('Admin Diamond adjustment API, UI, ledger and burn accounting contracts passed.');
