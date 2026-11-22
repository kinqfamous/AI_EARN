import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const require = createRequire(import.meta.url);
let user = null, entryError = 'Prediction terms not accepted';
const calls = [];
const server = {
  gameUser: async () => user, gameEnabled: () => true, headers: {},
  uuidPattern: /^[0-9a-f-]{36}$/,
  gameRpc: async (name, args) => {
    calls.push({ name, args });
    if (name === 'prediction_enter' && entryError) throw new Error(entryError);
    return {};
  },
  fail: error => Response.json({ message: error.message }, { status: 400 }),
};
const originalLoad = Module._load, originalTs = require.extensions['.ts'];
Module._load = function (name, ...args) {
  if (name === '@/lib/fraud/automatic') return { monitorFraudAttempt: async (userId, attempt) => calls.push({ name: 'monitor', userId, attempt }) };
  if (name === '@/lib/earn-more/server') return server;
  if (name === '@/lib/admin/auth') return { getFinancialOperationBlockResponse: async () => null };
  return originalLoad.call(this, name, ...args);
};
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const terms = require('../src/app/api/earn-more/terms/route.ts');
const entries = require('../src/app/api/earn-more/entries/route.ts');
Module._load = originalLoad;
if (originalTs) require.extensions['.ts'] = originalTs; else delete require.extensions['.ts'];
const request = body => new Request('https://app.test/api/earn-more/terms', { method: 'POST', body: JSON.stringify(body) });

test('Predict Number acceptance requires authentication and explicit consent and uses its own authenticated RPC', async () => {
  calls.length = 0; user = null;
  assert.equal((await terms.POST(request({ version: 'predict-v1', accepted: true }))).status, 401);
  user = '11111111-1111-4111-8111-111111111111';
  assert.equal((await terms.POST(request({ version: 'predict-v1' }))).status, 400);
  assert.equal(calls.length, 0);
  for (let retry = 0; retry < 2; retry++) {
    assert.equal((await terms.POST(request({ version: 'predict-v1', accepted: true, userId: 'forged-user' }))).status, 200);
    assert.deepEqual(calls.at(-1), { name: 'prediction_accept_terms', args: { p_user_id: user, p_version: 'predict-v1' } });
  }
  assert.ok(calls.every(call => call.name === 'prediction_accept_terms'));
});

test('direct Predict Number participation surfaces backend terms rejection and ignores forged acceptance fields', async () => {
  calls.length = 0; entryError = 'Prediction terms not accepted';
  const body = { roundId: '22222222-2222-4222-8222-222222222222', entries: [{ number: 1, key: '33333333-3333-4333-8333-333333333333' }], termsAccepted: true, userId: 'forged-user' };
  const response = await entries.POST(request(body));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).message, 'Prediction terms not accepted');
  assert.deepEqual(calls, [{ name: 'prediction_enter', args: { p_user_id: user, p_round_id: body.roundId, p_numbers: [1], p_keys: [body.entries[0].key] } }]);
});


test('wager key conflicts emit only the authenticated account and validated entry references', async () => {
  calls.length = 0; entryError = 'Idempotency key conflict';
  const body = { roundId: '22222222-2222-4222-8222-222222222222', entries: [{ number: 1, key: '33333333-3333-4333-8333-333333333333', extra: 'ignore' }] };
  const response = await entries.POST(request(body));
  assert.equal(response.status,400);
  assert.deepEqual(calls.at(-1), { name: 'monitor', userId: user, attempt: {
    type: 'prediction_wager', ref: body.roundId, entries: [{ number: 1, key: body.entries[0].key }],
  } });
});
