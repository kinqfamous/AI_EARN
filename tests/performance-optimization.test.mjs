import test from 'node:test';
import assert from 'node:assert/strict';
import { createReferralAttribution } from '../src/lib/client/referral-attribution.ts';

test('referral navigation shares an active submission and stops after terminal confirmation', async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls = [];
  let respond;
  globalThis.fetch = (path, init) => {
    calls.push([path, init.headers.Authorization]);
    return new Promise(resolve => { respond = resolve; });
  };
  const referral = createReferralAttribution();
  const active = referral.submit('user-a', 'test-a', 'EARNTEST');
  assert.equal(referral.submit('user-a', 'test-a', 'EARNTEST'), active);
  assert.equal(calls.length, 1);
  respond(Response.json({ attributed: true }));
  await active;
  await referral.submit('user-a', 'test-a-refreshed', 'EARNTEST');
  assert.equal(calls.length, 1);
  referral.reset();
  const nextUser = referral.submit('user-b', 'test-b', 'EARNTEST');
  respond(Response.json({ reason: 'ALREADY_ATTRIBUTED' }));
  await nextUser;
  assert.deepEqual(calls, [
    ['/api/referrals/attribute', 'Bearer test-a'],
    ['/api/referrals/attribute', 'Bearer test-b'],
  ]);
});

test('referral retry survives a transient response and isolates different authorization contexts', async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const pending = [];
  globalThis.fetch = () => new Promise(resolve => pending.push(resolve));
  const referral = createReferralAttribution();
  const first = referral.submit('user-a', 'old-token', 'EARNTEST');
  const newToken = referral.submit('user-a', 'new-token', 'EARNTEST');
  assert.equal(pending.length, 2);
  pending.shift()(Response.json({ reason: 'ACCOUNT_NOT_VERIFIED' }));
  pending.shift()(Response.json({}, { status: 503 }));
  await Promise.all([first, newToken]);
  const retry = referral.submit('user-a', 'new-token', 'EARNTEST');
  assert.equal(pending.length, 1);
  pending.shift()(Response.json({ reason: 'ATTRIBUTION_LOCKED' }));
  await retry;
  await referral.submit('user-a', 'new-token', 'EARNTEST');
  assert.equal(pending.length, 0);
});
