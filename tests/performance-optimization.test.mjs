import test from 'node:test';
import assert from 'node:assert/strict';
import { createReferralAttribution } from '../src/lib/client/referral-attribution.ts';

test('terminal referral attribution is cached across navigation without exposing owner identity', async () => {
  const calls = [];
  const attribution = createReferralAttribution(async (path, init) => {
    calls.push([path, init.headers.Authorization, JSON.parse(init.body)]);
    return Response.json({ attributed: true, reason: 'ATTRIBUTED' });
  }, async () => {});

  assert.equal((await attribution.submit('user-a', 'test-a', 'EARNTEST')).outcome, 'ATTRIBUTED');
  assert.equal((await attribution.submit('user-a', 'test-a-refreshed', 'EARNTEST')).outcome, 'ATTRIBUTED');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls, [['/api/referrals/attribute', 'Bearer test-a', { referralCode: 'EARNTEST' }]]);
});

test('transient failures retry internally and stop at the fixed attempt ceiling', async () => {
  let calls = 0;
  const attribution = createReferralAttribution(async () => { calls += 1; return Response.json({}, { status: 503 }); }, async () => {});

  const firstWave = await attribution.submit('user-b', 'test-b', 'EARNTEST');
  assert.deepEqual([firstWave.outcome, firstWave.attempts], ['TEMPORARY_FAILURE', 3]);
  const secondWave = await attribution.submit('user-b', 'test-b-refreshed', 'EARNTEST');
  assert.deepEqual([secondWave.outcome, secondWave.attempts], ['TEMPORARY_FAILURE', 5]);
  await attribution.submit('user-b', 'test-b', 'EARNTEST');
  assert.equal(calls, 5);
});
