import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  createReferralAttribution, readReferralAttributionState, referralAttributionResult,
  saveReferralAttributionState,
} from '../src/lib/client/referral-attribution.ts';

const userId = 'referred-user';
const code = 'EARN23456789';
const noWait = async () => {};

test('authoritative RPC reasons remain structured internally without a UI result', async () => {
  const expected = [
    'ATTRIBUTED', 'ALREADY_ATTRIBUTED', 'INVALID_CODE', 'SELF_REFERRAL',
    'REFERRER_LIMIT_REACHED', 'ATTRIBUTION_LOCKED',
  ];
  for (const reason of expected) {
    const attribution = createReferralAttribution(async () => Response.json({ attributed: reason === 'ATTRIBUTED', reason }), noWait);
    assert.equal((await attribution.submit(userId, 'verified-token', code)).outcome, reason);
  }
  assert.equal(referralAttributionResult('ATTRIBUTION_UNAVAILABLE').outcome, 'TEMPORARY_FAILURE');
});

test('a lost response retries the same authenticated code and resolves a committed attribution idempotently', async () => {
  let calls = 0;
  const bodies = [];
  const attribution = createReferralAttribution(async (_url, init) => {
    calls += 1;
    bodies.push({ authorization: init.headers.Authorization, body: JSON.parse(init.body) });
    if (calls === 1) throw new Error('response lost after database commit');
    return Response.json({ attributed: false, reason: 'ALREADY_ATTRIBUTED' });
  }, noWait);

  const result = await attribution.submit(userId, 'verified-token', code);
  assert.equal(result.outcome, 'ALREADY_ATTRIBUTED');
  assert.equal(result.attempts, 2);
  assert.equal(calls, 2);
  assert.deepEqual(bodies, [1, 2].map(() => ({ authorization: 'Bearer verified-token', body: { referralCode: code } })));
  assert.equal((await attribution.submit(userId, 'verified-token', code)).outcome, 'ALREADY_ATTRIBUTED');
  assert.equal(calls, 2, 'terminal outcomes are cached and do not submit again');
});

test('permanent rejections stop immediately and transient failures use a bounded retry budget', async () => {
  let permanentCalls = 0;
  const permanent = createReferralAttribution(async () => { permanentCalls += 1; return Response.json({ reason: 'INVALID_CODE' }); }, noWait);
  assert.equal((await permanent.submit(userId, 'token', code)).outcome, 'INVALID_CODE');
  assert.equal(permanentCalls, 1);

  let transientCalls = 0;
  const transient = createReferralAttribution(async () => { transientCalls += 1; throw new Error('offline'); }, noWait);
  const firstWave = await transient.submit('temporary-user', 'token', code);
  assert.deepEqual([firstWave.outcome, firstWave.attempts], ['TEMPORARY_FAILURE', 3]);
  const secondWave = await transient.submit('temporary-user', 'token', code);
  assert.deepEqual([secondWave.outcome, secondWave.attempts], ['TEMPORARY_FAILURE', 5]);
  await transient.submit('temporary-user', 'token', code);
  assert.equal(transientCalls, 5, 'transient retries stop at the configured total attempt limit');
});

test('concurrent calls share one in-flight operation and attribution to another referrer remains terminal', async () => {
  let calls = 0;
  let release;
  const response = new Promise(resolve => { release = resolve; });
  const attribution = createReferralAttribution(async () => { calls += 1; return response; }, noWait);
  const first = attribution.submit(userId, 'verified-token', code);
  const second = attribution.submit(userId, 'verified-token', code);
  assert.equal(calls, 1);
  release(Response.json({ attributed: false, reason: 'ATTRIBUTION_LOCKED' }));
  assert.equal((await first).outcome, 'ATTRIBUTION_LOCKED');
  assert.equal((await second).outcome, 'ATTRIBUTION_LOCKED');
});

test('legacy success-notification storage is removed; only internal outcome state remains', () => {
  class MemoryStorage {
    values = new Map();
    getItem(key) { return this.values.get(key) ?? null; }
    setItem(key, value) { this.values.set(key, String(value)); }
    removeItem(key) { this.values.delete(key); }
  }
  const oldLocal = globalThis.localStorage;
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  try {
    storage.setItem(`aiearn-referral-result:${userId}`, JSON.stringify({ code, outcome: 'already_recorded', reason: 'ALREADY_ATTRIBUTED' }));
    saveReferralAttributionState(userId, code, { outcome: 'ALREADY_ATTRIBUTED', reason: 'ALREADY_ATTRIBUTED', attempts: 1 });
    assert.equal(storage.getItem(`aiearn-referral-result:${userId}`), null);
    assert.equal(readReferralAttributionState(userId, code).outcome, 'ALREADY_ATTRIBUTED');
    assert.doesNotMatch(storage.getItem(`aiearn-referral-attribution-state:${userId}`), /Referral confirmed|already been recorded/);
  } finally {
    if (oldLocal === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = oldLocal;
  }
});

test('email and Google attribution stay silent while authenticated background processing remains wired', () => {
  const app = readFileSync('src/components/App.tsx', 'utf8');
  const helper = readFileSync('src/lib/client/referral-attribution.ts', 'utf8');
  const auth = readFileSync('src/lib/supabase/auth.ts', 'utf8');
  const route = readFileSync('src/app/api/referrals/attribute/route.ts', 'utf8');
  const googleUi = readFileSync('src/components/GoogleOnboarding.tsx', 'utf8');
  const googleRoute = readFileSync('src/app/api/auth/google/route.ts', 'utf8');
  const migration = readFileSync('supabase/migrations/202612040002_google_referral_attribution_outcomes.sql', 'utf8');
  assert.doesNotMatch(app, /ReferralAttributionNotice|Referral confirmed|Your referral has already been recorded|Referral not recorded/);
  assert.doesNotMatch(app, /setReferralNotice|referralNotice/);
  assert.doesNotMatch(googleUi, /INVALID_REFERRAL:|This referral code could not be applied|Referral (?:successfully )?recorded|Referral attribution failed/i);
  assert.match(auth, /metadata\.referral_code = referralCode\.trim\(\)\.toUpperCase\(\)/);
  assert.match(app, /attribution\.submit\(session\.user\.id, session\.access_token, referralCode\)/);
  assert.match(app, /authSessionRevision/);
  assert.match(helper, /Authorization: `Bearer \$\{token\}`/);
  assert.match(helper, /JSON\.stringify\(\{ referralCode: code \}\)/);
  assert.match(helper, /maxAttempts = 5/);
  assert.match(helper, /ALREADY_ATTRIBUTED/);
  assert.doesNotMatch(helper, /referrerUserId|referredUserId/);
  assert.match(helper, /localStorage\.removeItem\(legacyNoticeStorageKey\(userId\)\)/);
  assert.doesNotMatch(helper, /localStorage\.setItem\(legacyNoticeStorageKey/);
  assert.match(route, /getVerifiedSession\(request\)/);
  assert.match(route, /commit_referral_attribution/);
  assert.match(googleUi, /onComplete\(referralCode\.trim\(\)\.toUpperCase\(\), result\.referralOutcome/);
  assert.match(googleRoute, /referralOutcome: outcome/);
  assert.match(migration, /commit_referral_attribution/);
});
