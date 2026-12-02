import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const userId = '51ee1dde-4780-447f-add8-2c035a668e9b';
const serviceKey = 'fixture-service-role-key';
const originalFetch = globalThis.fetch;
const oldResolve = Module._resolveFilename;
const oldLoad = Module._load;
const oldTs = require.extensions['.ts'];
const oldEnv = { ...process.env };
let reservationFailure = false;
let dailyLimitReached = false;
let combinedLimitReached = false;
let providerFailure = false;
let monitoringWriteFailure = false;
let reservationErrorMessage = null;
let settlementFailure = false;
let historyFailure = false;
let incompatibleReservationResponse = false;
let fixtureTier = 'free';
let fixtureDailyLimit = 7;
let fixtureRemaining = 0;
let providerCalls = 0;
const events = [];
const completed = [];
const released = [];

class FixtureGemini {
  models = { generateContentStream: async () => {
    providerCalls += 1;
    if (providerFailure) throw Object.assign(new Error('UNAVAILABLE'), { status: 503 });
    return (async function* () { yield { text: 'A valid reply.' }; })();
  } };
}

Module._resolveFilename = function (specifier, ...args) {
  return oldResolve.call(this, specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.ts' : specifier, ...args);
};
Module._load = function (specifier, ...args) {
  if (specifier === 'server-only') return {};
  if (specifier === '@google/genai') return { GoogleGenAI: FixtureGemini };
  if (specifier === '@/lib/fraud/automatic') return { monitorFraudAttempt: async () => {} };
  if (specifier === '@/lib/knowledge/server') return { knowledgeForChat: async () => ({
    context: '', topics: [], chars: 0, estimatedTokens: 0, durationMs: 0, status: 'skipped', cacheHit: false,
  }) };
  if (specifier === '@/lib/admin/auth') return {
    adminDbConfig: () => ({ configured: true, url: 'https://local.test', key: serviceKey }),
    adminDb: async (path, init = {}) => {
      if (historyFailure && String(path).startsWith('chat_messages') && String(init.body || '').includes('"status":"complete"')) throw new Error('fixture chat history failure');
      return undefined;
    },
    getVerifiedSession: async () => ({ userId }),
    getVerifiedSessionFailure: () => null,
    getUserOperationBlock: async () => null,
  };
  if (specifier === '@/lib/supabase/server-auth') return {
    requestCorrelationId: (request) => request.headers.get('x-correlation-id') || '00000000-0000-4000-8000-000000000001',
  };
  if (specifier === '@/lib/security/request-deadline') return { REQUEST_DEADLINES: { mutation: 1000 } };
  if (specifier === '@/lib/chat/gemini-fetch') return {
    createGeminiRetryFetch: () => async () => new Response('{}'),
    GeminiAttemptTimeoutError: class GeminiAttemptTimeoutError extends Error {},
  };
  return oldLoad.call(this, specifier, ...args);
};
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);
process.env.SUPABASE_URL = 'https://local.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = serviceKey;
process.env.GEMINI_API_KEY = 'fixture-key';

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  if (url.pathname.endsWith('/reserve_eligible_chat_request')) {
    if (combinedLimitReached) return Response.json({ state: 'combined_limit_reached', claimed: false, dailyLimit: fixtureDailyLimit,
      used: 2, remainingRewardSlots: 0, dailyDiamondPotential: 0, freeRollingCapReached: true,
      rollingRewardCapacityRemaining: 0, rollingRewardEligible: false,
      freeNextEligibleAt: '2026-12-03T00:00:00Z', membershipTier: fixtureTier });
    if (dailyLimitReached) return Response.json({ state: 'limit_reached', claimed: false, dailyLimit: fixtureDailyLimit, used: fixtureDailyLimit,
      membershipTier: fixtureTier, rollingRewardCapacityRemaining: fixtureRemaining, rollingRewardEligible: fixtureRemaining > 0 });
    if (reservationFailure || reservationErrorMessage) return Response.json({ code: 'P0001', message: reservationErrorMessage || 'Free rolling reward cap reached' }, { status: 400 });
    if (incompatibleReservationResponse) return Response.json({ state: 'reserved', claimed: false });
    return Response.json({ state: 'reserved', claimed: true, dailyLimit: fixtureDailyLimit, used: 1,
      membershipTier: fixtureTier, rollingRewardCapacityRemaining: fixtureRemaining, rollingRewardEligible: fixtureRemaining > 0 });
  }
  if (url.pathname.endsWith('/get_authoritative_chat_entitlements')) return Response.json({
    policyActive: true, isFreeFallback: true, activeSubscriptionCount: 0, activeSubscriptions: [],
    dailyChats: 1, dailyChatLimit: 7, freeRemainingThirtyDayCapacity: 0,
  });
  if (url.pathname.endsWith('/record_chat_reliability_event')) {
    if (monitoringWriteFailure) throw new Error('fixture monitoring database failure');
    events.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  }
  if (url.pathname.endsWith('/complete_eligible_chat_reward')) {
    if (settlementFailure) return Response.json({ code: 'XX000', message: 'fixture settlement failure' }, { status: 500 });
    completed.push(JSON.parse(init.body));
    return Response.json(fixtureRemaining > 0 ? '1' : '0');
  }
  if (url.pathname.endsWith('/release_eligible_chat_request')) {
    released.push(JSON.parse(init.body));
    return Response.json(true);
  }
  if (url.pathname.endsWith('/chat_conversations') || url.pathname.endsWith('/chat_messages')) return new Response(null, { status: 204 });
  throw new Error(`Unexpected fixture request ${url.pathname}`);
};

test.after(() => {
  globalThis.fetch = originalFetch;
  Module._resolveFilename = oldResolve;
  Module._load = oldLoad;
  require.extensions['.ts'] = oldTs;
  delete require.cache[require.resolve('../src/app/api/chat/route.ts')];
  process.env = oldEnv;
});

const { POST } = require('../src/app/api/chat/route.ts');
const stamp = new Date().toISOString();
let sequence = 0;
const id = () => `${String(++sequence).padStart(8, '0')}-3333-4333-8333-333333333333`;
const makeRequest = () => new Request('http://localhost/api/chat', {
  method: 'POST', headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json', 'X-Correlation-ID': id() },
  body: JSON.stringify({ conversationId: '22222222-2222-4222-8222-222222222222', chatRequestId: id(),
    assistantMessageId: id(), utcDate: stamp.slice(0, 10), conversationTitle: 'Fixture', conversationCreatedAt: stamp,
    userMessageCreatedAt: stamp, messages: [{ role: 'user', content: 'A private prompt that must never enter monitoring.' }] }),
});

test('exhausted reward capacity blocks the chat before AI and records anonymous monitoring', async () => {
  events.length = 0; providerCalls = 0; reservationFailure = false; providerFailure = false; combinedLimitReached = true; fixtureRemaining = 0;
  const request = makeRequest();
  const correlation = request.headers.get('x-correlation-id');
  const body = JSON.parse(await request.clone().text());
  const response = await POST(request);
  const bodyResult = await response.json();
  assert.equal(response.status, 429);
  assert.equal(bodyResult.code, 'COMBINED_CHAT_REWARD_LIMIT');
  assert.equal(providerCalls, 0);
  assert.equal(completed.length, 0);
  assert.equal(events.length, 1);
  const final = events.at(-1);
  assert.equal(final.p_correlation_id, correlation);
  assert.equal(final.p_chat_request_id, body.chatRequestId);
  assert.equal(final.p_membership_tier, 'free');
  assert.equal(final.p_daily_chat_limit, 7);
  assert.equal(final.p_daily_chats_used, 2);
  assert.equal(final.p_rolling_reward_capacity_remaining, 0);
  assert.equal(final.p_reward_eligible, false);
  assert.equal(final.p_reservation_outcome, 'combined_limit_reached');
  assert.equal(final.p_error_category, 'daily_limit');
  assert.equal(final.p_account_ref, createHmac('sha256', serviceKey).update(`aiearn-chat-monitor:v1:${userId}`).digest('hex').slice(0, 24));
  assert.equal(JSON.stringify(events).includes(userId), false);
  assert.equal(JSON.stringify(events).includes('A private prompt'), false);
  combinedLimitReached = false;
});

test('legacy reward-cap rejection with verified remaining daily allowance is reported as a potential access defect, without unsafe fallback', async () => {
  events.length = 0; providerCalls = 0; reservationFailure = true; dailyLimitReached = false; providerFailure = false; fixtureTier = 'free'; fixtureDailyLimit = 7;
  const response = await POST(makeRequest());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'CHAT_RESERVATION_UNAVAILABLE');
  assert.equal(providerCalls, 0);
  const event = events.at(-1);
  assert.equal(event.p_reservation_outcome, 'failed');
  assert.equal(event.p_daily_chats_used, 1);
  assert.equal(event.p_daily_chat_limit, 7);
  assert.equal(event.p_rolling_reward_capacity_remaining, 0);
  assert.equal(event.p_error_category, 'reward_access_defect');
});

test('AI failure after a successful reservation is logged and releases the reservation', async () => {
  events.length = 0; reservationFailure = false; dailyLimitReached = false; providerFailure = true; fixtureTier = 'free'; fixtureDailyLimit = 7;
  const response = await POST(makeRequest());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'AI_TEMPORARILY_UNAVAILABLE');
  assert.equal(released.length > 0, true);
  const event = events.at(-1);
  assert.equal(event.p_ai_provider_outcome, 'failed');
  assert.equal(event.p_reservation_release_outcome, 'released');
  assert.equal(event.p_error_category, 'ai_provider');
  assert.notEqual(event.p_error_category, 'reward_access_defect');
  providerFailure = false;
});

test('monitoring writes may fail without failing an otherwise successful rewarded chat', async () => {
  events.length = 0; reservationFailure = false; dailyLimitReached = false; providerFailure = false; fixtureRemaining = 5;
  monitoringWriteFailure = true;
  const response = await POST(makeRequest());
  assert.equal(response.status, 200);
  assert.match(await response.text(), /"diamondsCredited":1/);
  monitoringWriteFailure = false;
});

test('reservation infrastructure failure is not mislabeled as reward exhaustion', async () => {
  events.length = 0; reservationFailure = false; reservationErrorMessage = 'database unavailable'; dailyLimitReached = false;
  const response = await POST(makeRequest());
  assert.equal(response.status, 503);
  assert.equal(events.at(-1).p_error_category, 'reservation');
  assert.notEqual(events.at(-1).p_error_category, 'reward_access_defect');
  reservationErrorMessage = null;
});

test('incompatible reservation response is released and cannot award Diamonds', async () => {
  const completedBefore = completed.length;
  const providersBefore = providerCalls;
  incompatibleReservationResponse = true;
  const response = await POST(makeRequest());
  assert.equal(response.status, 503);
  assert.equal(providerCalls, providersBefore);
  assert.equal(completed.length, completedBefore);
  incompatibleReservationResponse = false;
});

test('Diamond settlement failure remains separate from successful AI generation', async () => {
  events.length = 0; reservationFailure = false; dailyLimitReached = false; providerFailure = false; fixtureRemaining = 5; settlementFailure = true;
  const response = await POST(makeRequest());
  assert.equal(response.status, 200);
  assert.match(await response.text(), /CHAT_COMPLETION_UNCONFIRMED/);
  assert.equal(events.at(-1).p_ai_provider_outcome, 'succeeded');
  assert.equal(events.at(-1).p_settlement_outcome, 'failed');
  assert.equal(events.at(-1).p_error_category, 'settlement');
  settlementFailure = false;
});

test('chat history failure remains separate from provider and settlement outcomes', async () => {
  events.length = 0; reservationFailure = false; dailyLimitReached = false; providerFailure = false; settlementFailure = false; historyFailure = true;
  const response = await POST(makeRequest());
  assert.equal(response.status, 200);
  assert.match(await response.text(), /"historySaved":false/);
  assert.equal(events.at(-1).p_ai_provider_outcome, 'succeeded');
  assert.equal(events.at(-1).p_settlement_outcome, 'rewarded');
  assert.equal(events.at(-1).p_error_category, 'chat_history');
  historyFailure = false;
});

for (const tier of ['free', 'starter', 'basic', 'pro', 'business', 'elite']) {
  test(`${tier} reward exhaustion blocks the chat before provider generation`, async () => {
    events.length = 0; completed.length = 0; reservationFailure = false; dailyLimitReached = false; combinedLimitReached = true; providerFailure = false; fixtureTier = tier; fixtureDailyLimit = 12;
    const providersBefore = providerCalls;
    const response = await POST(makeRequest());
    assert.equal(response.status, 429);
    const body = await response.json();
    assert.equal(body.code, 'COMBINED_CHAT_REWARD_LIMIT');
    assert.equal(body.nextEligibleAt, '2026-12-03T00:00:00Z');
    assert.equal(providerCalls, providersBefore);
    const event = events.at(-1);
    assert.equal(event.p_membership_tier, tier);
    assert.equal(event.p_reservation_outcome, 'combined_limit_reached');
    assert.equal(event.p_rolling_reward_capacity_remaining, 0);
    assert.equal(completed.length, 0);
    combinedLimitReached = false;
  });
}

test('legitimate daily-limit rejection stays a normal policy response and is marked separately from failures', async () => {
  events.length = 0; providerCalls = 0; reservationFailure = false; dailyLimitReached = true; providerFailure = false; fixtureRemaining = 50;
  fixtureTier = 'starter'; fixtureDailyLimit = 16;
  const response = await POST(makeRequest());
  assert.equal(response.status, 429);
  assert.equal((await response.json()).code, 'DAILY_CHAT_LIMIT');
  assert.equal(providerCalls, 0);
  const event = events.at(-1);
  assert.equal(event.p_reservation_outcome, 'limit_reached');
  assert.equal(event.p_error_category, 'daily_limit');
  assert.equal(event.p_daily_chats_used, 16);
  assert.equal(event.p_rolling_reward_capacity_remaining, 50);
  assert.equal(event.p_reward_eligible, true);
  dailyLimitReached = false;
  fixtureRemaining = 0;
});

test('normal eligible chat can settle a reward when the reservation confirms capacity', async () => {
  events.length = 0; reservationFailure = false; dailyLimitReached = false; providerFailure = false; fixtureRemaining = 5;
  const response = await POST(makeRequest());
  assert.equal(response.status, 200);
  assert.match(await response.text(), /"diamondsCredited":1/);
  assert.equal(events.at(-1).p_reward_eligible, true);
  fixtureRemaining = 0;
});

test('stacked active memberships use their combined daily allowance in the reservation result', async () => {
  events.length = 0; reservationFailure = false; dailyLimitReached = false; providerFailure = false; fixtureTier = 'starter+basic'; fixtureDailyLimit = 27;
  const response = await POST(makeRequest());
  assert.equal(response.status, 200);
  assert.equal(events.find((event) => event.p_phase === 'reserved').p_membership_tier, 'starter+basic');
  assert.equal(events.find((event) => event.p_phase === 'reserved').p_daily_chat_limit, 27);
  fixtureTier = 'free'; fixtureDailyLimit = 7;
});
