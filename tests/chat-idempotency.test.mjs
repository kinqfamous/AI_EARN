import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const originalResolve = Module._resolveFilename;
const originalLoad = Module._load;
const originalTsLoader = require.extensions['.ts'];
const userId = '11111111-1111-4111-8111-111111111111';
const conversationId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const assistantMessageId = '44444444-4444-4444-8444-444444444444';
const secondUserId = '66666666-6666-4666-8666-666666666666';

test('concurrent identical chat requests invoke the AI provider once', async (t) => {
  let providerCalls = 0;
  let failProvider = false;
  let answerText = 'A single answer.';
  const providerInputs = [];
  const reservations = new Map();
  let completedRewards = 0;
  let completedUnrewardedChats = 0;
  let releasedReservations = 0;
  let blockSettlement;
  let settlementStarted;
  let historySaved;
  class FakeGoogleGenAI {
    constructor(options) {
      assert.equal(options.httpOptions.retryOptions.attempts, 1, 'only the bounded custom fetch wrapper retries');
      this.models = {
        generateContentStream: async ({ contents }) => {
          providerCalls += 1;
          providerInputs.push(contents);
          if (failProvider) throw Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 });
          return (async function* () { yield { text: answerText }; })();
        },
      };
    }
  }

  Module._resolveFilename = function (specifier, ...args) {
    return originalResolve.call(this, specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.ts' : specifier, ...args);
  };
  Module._load = function (specifier, ...args) {
    if (specifier === 'server-only') return {};
    if (specifier === '@google/genai') return { GoogleGenAI: FakeGoogleGenAI };
    return originalLoad.call(this, specifier, ...args);
  };
  require.extensions['.ts'] = (module, filename) => {
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    module._compile(compiled.outputText, filename);
  };
  process.env.SUPABASE_URL = 'http://local-supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-test-service-key';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'local-test-anon-key';
  process.env.GEMINI_API_KEY = 'local-test-gemini-key';

  t.after(() => {
    globalThis.fetch = originalFetch;
    Module._resolveFilename = originalResolve;
    Module._load = originalLoad;
    require.extensions['.ts'] = originalTsLoader;
    delete require.cache[require.resolve('../src/app/api/chat/route.ts')];
    delete require.cache[require.resolve('../src/app/api/diamonds/route.ts')];
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/rest/v1/rpc/platform_wallet_is_treasury') return Response.json(false);
    if (url.pathname === '/auth/v1/user') {
      const secondUser = new Headers(init.headers).get('Authorization') === 'Bearer second-local-test-user-token';
      return Response.json({ id: secondUser ? secondUserId : userId, email: secondUser ? 'second@example.test' : 'user@example.test', email_confirmed_at: new Date().toISOString() });
    }
    if (url.pathname === '/rest/v1/terms_acceptances') return Response.json([{ user_id: userId }]);
    if (url.pathname === '/rest/v1/rpc/admin_user_is_restricted') return Response.json(false);
    if (url.pathname === '/rest/v1/rpc/get_authoritative_chat_entitlements') {
      return Response.json({ code: '57014', message: 'Test database query timed out' }, { status: 500 });
    }
    if (url.pathname === '/rest/v1/admin_platform_settings') return Response.json([{ setting_value: { enabled: false } }]);
    if (url.pathname === '/rest/v1/rpc/reserve_eligible_chat_request') {
      const payload = JSON.parse(init.body);
      assert.ok([userId, secondUserId].includes(payload.p_user_id));
      const state = reservations.get(payload.p_chat_request_id);
      if (state === 'completed') return Response.json({ state });
      if (state) return Response.json({ state: 'in_progress' });
      if (payload.p_chat_request_id === 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee') {
        reservations.set(payload.p_chat_request_id, 'reserved-unrewarded');
        return Response.json({ state: 'reserved', claimed: true });
      }
      if (payload.p_chat_request_id === 'dddddddd-dddd-4ddd-8ddd-dddddddddddd') {
        return Response.json({ state: 'limit_reached', claimed: false, dailyLimit: 7, used: 7 });
      }
      reservations.set(payload.p_chat_request_id, 'reserved');
      return Response.json({ state: 'reserved', claimed: true });
    }
    if (url.pathname === '/rest/v1/rpc/release_eligible_chat_request') {
      releasedReservations += 1;
      reservations.delete(JSON.parse(init.body).p_chat_request_id);
      return Response.json(true);
    }
    if (url.pathname === '/rest/v1/chat_conversations' || url.pathname === '/rest/v1/chat_messages') {
      if (url.pathname === '/rest/v1/chat_messages' && JSON.parse(init.body).some(row => row.role === 'assistant')) historySaved?.();
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/rest/v1/rpc/complete_eligible_chat_reward') {
      settlementStarted?.();
      if (blockSettlement) await blockSettlement;
      const completedId = JSON.parse(init.body).p_chat_request_id;
      const earnsReward = reservations.get(completedId) !== 'reserved-unrewarded';
      reservations.set(completedId, 'completed');
      if (earnsReward) completedRewards += 1;
      else completedUnrewardedChats += 1;
      return Response.json(earnsReward ? '1' : '0');
    }
    throw new Error(`Unexpected Supabase path ${url.pathname}`);
  };

  const { POST } = require('../src/app/api/chat/route.ts');
  const { GET: readDashboard } = require('../src/app/api/diamonds/route.ts');
  const dashboardFailure = await readDashboard(new Request('http://localhost/api/diamonds?section=chat', {
    headers: { Authorization: 'Bearer local-test-user-token' },
  }));
  assert.equal(dashboardFailure.status, 503);
  assert.deepEqual(await dashboardFailure.json(), { code: 'CHAT_ALLOWANCE_UNAVAILABLE' });
  assert.ok(dashboardFailure.headers.get('x-correlation-id'));
  const timestamp = new Date().toISOString();
  const payload = {
    conversationId, chatRequestId: requestId, assistantMessageId,
    utcDate: timestamp.slice(0, 10), conversationTitle: 'Concurrency check',
    conversationCreatedAt: timestamp, userMessageCreatedAt: timestamp,
    messages: [{ role: 'user', content: 'Please answer once.' }],
  };
  const validationLogs = [];
  const originalWarn = console.warn;
  console.warn = (...args) => validationLogs.push(args);
  try {
    const invalidPrompt = await POST(new Request('http://localhost/api/chat', {
      method: 'POST', headers: { Authorization: 'Bearer local-test-user-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, chatRequestId: '55555555-5555-4555-8555-555555555555', messages: [{ role: 'user', content: 'X'.repeat(3_001) }] }),
    }));
    assert.equal(invalidPrompt.status, 400);
    assert.match((await invalidPrompt.json()).message, /at most 3000/);
    assert.equal(providerCalls, 0, 'invalid user prompt is rejected before Gemini');
    assert.deepEqual(validationLogs[0][1], {
      event: 'chat_request_invalid', requestId: validationLogs[0][1].requestId,
      route: '/api/chat', field: 'messages[0].content', inputLength: 3_001,
    });
    assert.equal(JSON.stringify(validationLogs).includes('X'.repeat(3_001)), false, 'validation logs never include message content');
  } finally { console.warn = originalWarn; }
  const makeRequest = () => new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { Authorization: 'Bearer local-test-user-token', 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const [first, replay] = await Promise.all([POST(makeRequest()), POST(makeRequest())]);
  assert.equal(providerCalls, 1);
  assert.deepEqual([first.status, replay.status].sort(), [200, 409]);
  const rejected = first.status === 409 ? first : replay;
  assert.equal((await rejected.json()).code, 'CHAT_REQUEST_IN_PROGRESS');
  const streamResponse = first.status === 200 ? first : replay;
  await streamResponse.text();
  assert.equal(providerCalls, 1);

  const makeUserRequest = (token, userConversationId, userChatRequestId, userAssistantId) => new Request('http://localhost/api/chat', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, conversationId: userConversationId, chatRequestId: userChatRequestId, assistantMessageId: userAssistantId }),
  });
  const [userOne, userTwo] = await Promise.all([
    POST(makeUserRequest('local-test-user-token', '77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888', '99999999-9999-4999-8999-999999999999')),
    POST(makeUserRequest('second-local-test-user-token', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')),
  ]);
  assert.equal(userOne.status, 200);
  assert.equal(userTwo.status, 200, 'a separate user request is not blocked by another user reservation');
  await Promise.all([userOne.text(), userTwo.text()]);
  assert.equal(providerCalls, 3, 'distinct users can generate concurrently');

  failProvider = true;
  const failedRequestId = '55555555-5555-4555-8555-555555555555';
  const failed = await POST(new Request('http://localhost/api/chat', {
    method: 'POST', headers: { Authorization: 'Bearer local-test-user-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, chatRequestId: failedRequestId }),
  }));
  assert.equal(failed.status, 429);
  assert.equal((await failed.json()).code, 'AI_RATE_LIMITED');
  assert.equal(releasedReservations, 1, 'provider failure releases the reservation');
  assert.equal(completedRewards, 3, 'provider failure does not complete or award a reward');

  failProvider = false;
  answerText = 'A'.repeat(3_500);
  const retry = await POST(new Request('http://localhost/api/chat', {
    method: 'POST', headers: { Authorization: 'Bearer local-test-user-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, chatRequestId: failedRequestId }),
  }));
  assert.equal(retry.status, 200, 'a failed request ID can be retried after release');
  await retry.text();
  assert.equal(completedRewards, 4, 'the successful retry completes the reward once');

  // Simulate the client transcript builder over 20 turns. Gemini replies may
  // exceed the user prompt limit and must remain valid model context.
  const transcript = [];
  const checkpoints = new Set([1, 5, 10, 20]);
  for (let turn = 1; turn <= 20; turn += 1) {
    const prompt = { role: 'user', content: `Follow-up ${turn}` };
    const context = [...transcript, prompt];
    let bounded = context.slice(-16);
    while (bounded.length > 1 && bounded.reduce((total, message) => total + message.content.length, 0) > 12_000) bounded = bounded.slice(1);
    const turnPayload = {
      ...payload,
      conversationId: '77777777-7777-4777-8777-777777777777',
      chatRequestId: `${String(turn).padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
      assistantMessageId: `${String(turn).padStart(8, '0')}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`,
      messages: bounded,
    };
    const response = await POST(new Request('http://localhost/api/chat', {
      method: 'POST', headers: { Authorization: 'Bearer local-test-user-token', 'Content-Type': 'application/json' },
      body: JSON.stringify(turnPayload),
    }));
    assert.equal(response.status, 200, `turn ${turn} should pass chat validation`);
    await response.text();
    transcript.push(prompt, { role: 'assistant', content: answerText });
    while (transcript.length > 1 && transcript.reduce((total, message) => total + message.content.length, 0) > 12_000) transcript.shift();
    if (checkpoints.has(turn)) assert.equal(completedRewards, 4 + turn, `${turn} consecutive turns complete exactly once each`);
  }
  assert.equal(providerInputs.at(-1).reduce((total, message) => total + message.parts[0].text.length, 0) <= 12_000, true);
  assert.equal(providerInputs.at(-1).some((message) => message.parts[0].text.length > 3_000), true, 'assistant context over 3,000 characters is accepted');

  const providerBefore = providerCalls;
  const exhausted = await POST(makeUserRequest('local-test-user-token', conversationId,
    'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', assistantMessageId));
  assert.equal(exhausted.status, 200);
  await exhausted.text();
  assert.equal(completedUnrewardedChats, 1, 'reward exhaustion does not remove the daily chat entitlement');
  assert.equal(providerCalls, providerBefore + 1);

  const beforeDailyLimit = providerCalls;
  const limited = await POST(makeUserRequest('local-test-user-token', conversationId,
    'dddddddd-dddd-4ddd-8ddd-dddddddddddd', assistantMessageId));
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).code, 'DAILY_CHAT_LIMIT');
  assert.equal(providerCalls, beforeDailyLimit, 'the API does not start generation without a reserved chat slot');

  const disconnectedId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const makeDisconnected = () => makeUserRequest('local-test-user-token', conversationId, disconnectedId, assistantMessageId);
  const settling = new Promise(resolve => { settlementStarted = resolve; });
  const persisted = new Promise(resolve => { historySaved = resolve; });
  let resume;
  blockSettlement = new Promise(resolve => { resume = resolve; });
  const answer = await POST(makeDisconnected());
  assert.equal(answer.status, 200);
  await settling;
  const creditsBefore = completedRewards;
  const cancellation = answer.body.cancel();
  resume();
  await Promise.all([cancellation, persisted]);
  assert.equal(completedRewards, creditsBefore + 1, 'a disconnect during settlement preserves the generated reply and credit');
  assert.equal(releasedReservations, 1, 'a settled reservation is never released on client disconnect');
  const providerBeforeReplay = providerCalls;
  const repeated = await POST(makeDisconnected());
  assert.equal(repeated.status, 409);
  assert.equal((await repeated.json()).code, 'CHAT_ALREADY_REWARDED');
  assert.equal(providerCalls, providerBeforeReplay);
  assert.equal(completedRewards, creditsBefore + 1);
});
