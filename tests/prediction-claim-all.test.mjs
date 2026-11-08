import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('claim-all endpoint and RPC remain user-scoped and atomically credit all completed wins once', async () => {
  const [route, sql, page] = await Promise.all([
    readFile(new URL('../src/app/api/earn-more/claim/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../supabase/migrations/202611080004_prediction_claim_all.sql', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/EarnMorePage.tsx', import.meta.url), 'utf8'),
  ]);
  assert.match(route, /claimAll === true/);
  assert.match(route, /p_user_id: userId/);
  assert.match(sql, /allocation\.user_id = p_user_id/);
  assert.match(sql, /round\.status = 'completed'/);
  assert.match(sql, /where id = allocation_id and claimed_at is null/);
  assert.match(sql, /prediction_wallet_ledger/);
  assert.match(sql, /revoke all on function public\.prediction_claim_all\(uuid\) from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.prediction_claim_all\(uuid\) to service_role/i);
  assert.match(page, /data\.unclaimedCount > 1/);
  assert.match(page, /claimAll: true/);
});
