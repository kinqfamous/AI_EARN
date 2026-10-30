import test from 'node:test';
import assert from 'node:assert/strict';
import { previousCompletedUtcDate, runReferralSettlement } from '../src/lib/referrals/settlement-worker.mjs';

test('settlement date is the preceding UTC calendar date', () => {
  assert.equal(previousCompletedUtcDate(new Date('2026-10-30T00:00:00.000Z')), '2026-10-29');
  assert.equal(previousCompletedUtcDate(new Date('2026-10-30T23:59:59.000Z')), '2026-10-29');
});

test('settlement RPC uses server credentials and returns only date and count', async () => {
  let request;
  const result = await runReferralSettlement({
    supabaseUrl: 'https://project.supabase.co/',
    serviceRoleKey: 'server-only-secret',
    now: new Date('2026-10-30T00:00:00.000Z'),
    fetchImpl: async (url, init) => {
      request = { url, init };
      return { ok: true, status: 200, json: async () => 7 };
    },
  });
  assert.equal(request.url, 'https://project.supabase.co/rest/v1/rpc/settle_referral_rewards');
  assert.equal(request.init.method, 'POST');
  assert.equal(request.init.headers.apikey, 'server-only-secret');
  assert.equal(request.init.headers.Authorization, 'Bearer server-only-secret');
  assert.deepEqual(JSON.parse(request.init.body), { p_settlement_date: '2026-10-29' });
  assert.deepEqual(result, { settlementDate: '2026-10-29', processedReferrers: 7, attempt: 1 });
  assert.equal(JSON.stringify(result).includes('server-only-secret'), false);
});

test('transient RPC failures retry with bounded backoff and keep the UTC date fixed', async () => {
  let calls = 0;
  const dates = [];
  const delays = [];
  const result = await runReferralSettlement({
    supabaseUrl: 'https://project.supabase.co',
    serviceRoleKey: 'secret',
    now: new Date('2026-10-30T00:00:00.000Z'),
    fetchImpl: async (_url, init) => {
      calls += 1;
      dates.push(JSON.parse(init.body).p_settlement_date);
      if (calls < 3) return { ok: false, status: 503, json: async () => null };
      return { ok: true, status: 200, json: async () => 2 };
    },
    sleepImpl: async (delay) => delays.push(delay),
  });
  assert.equal(calls, 3);
  assert.deepEqual(delays, [250, 500]);
  assert.deepEqual(dates, ['2026-10-29', '2026-10-29', '2026-10-29']);
  assert.deepEqual(result, { settlementDate: '2026-10-29', processedReferrers: 2, attempt: 3 });
});

test('non-transient authorization failures stop immediately and do not expose the key', async () => {
  let calls = 0;
  await assert.rejects(runReferralSettlement({
    supabaseUrl: 'https://project.supabase.co',
    serviceRoleKey: 'never-include-this',
    fetchImpl: async () => { calls += 1; return { ok: false, status: 401 }; },
    sleepImpl: async () => assert.fail('401 should not retry'),
  }), (error) => {
    assert.equal(error.message, 'Referral settlement RPC returned HTTP 401');
    assert.equal(error.message.includes('never-include-this'), false);
    return true;
  });
  assert.equal(calls, 1);
});

test('missing server credentials fail closed', async () => {
  await assert.rejects(runReferralSettlement({ supabaseUrl: 'https://project.supabase.co', serviceRoleKey: '' }), /requires Supabase URL and service role key/);
});
