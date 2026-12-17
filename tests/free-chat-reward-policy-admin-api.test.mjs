import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const calls = [];
let context = null;
let originAllowed = true;
let rpcError = null;
const originalLoad = Module._load;
const originalTs = require.extensions['.ts'];
Module._load = function (name, ...args) {
  if (name === '@/lib/admin/auth') return {
    adminRpc: async (name, args) => {
      calls.push({ name, args });
      if (rpcError) throw rpcError;
      return name === 'admin_get_free_chat_reward_policy'
        ? { enabled: false, policyVersion: 1, effectiveAt: null, history: [] }
        : { enabled: true, policyVersion: 1, effectiveAt: '2026-12-16T00:00:00Z', duplicate: false };
    },
    getManagementContext: async () => context,
    isSuperAdmin: value => value?.role === 'super_admin',
    noStoreHeaders: () => ({ 'Cache-Control': 'no-store' }),
  };
  if (name === '@/lib/security/request-origin') return { isAllowedMutationOrigin: () => originAllowed };
  return originalLoad.call(this, name, ...args);
};
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const route = require('../src/app/api/admin/subscriptions/free-chat-reward-policy/route.ts');
Module._load = originalLoad;
if (originalTs) require.extensions['.ts'] = originalTs;
else delete require.extensions['.ts'];

const validContext = { userId: '11111111-1111-4111-8111-111111111111', role: 'super_admin', aal2: true };
const validAction = {
  action: 'activate', reason: 'Approved Free chat policy activation',
  operationId: '22222222-2222-4222-8222-222222222222', confirmed: true,
};
const request = (method, body) => new Request('https://aiearn.test/api/admin/subscriptions/free-chat-reward-policy', {
  method,
  headers: { 'content-type': 'application/json', origin: 'https://aiearn.test', host: 'aiearn.test' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

test('policy status is readable only by an authenticated Super Admin and fails closed', async () => {
  calls.length = 0;
  context = null;
  assert.equal((await route.GET(request('GET'))).status, 401);
  context = { ...validContext, role: 'moderator' };
  assert.equal((await route.GET(request('GET'))).status, 403);
  assert.equal(calls.length, 0);
  context = validContext;
  const response = await route.GET(request('GET'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(calls[0], {
    name: 'admin_get_free_chat_reward_policy',
    args: { p_actor_user_id: validContext.userId },
  });
  rpcError = new Error('database unavailable');
  assert.equal((await route.GET(request('GET'))).status, 503);
  rpcError = null;
});

test('policy activation and deactivation enforce origin, Super Admin, MFA, reason, confirmation, and UUID validation', async () => {
  calls.length = 0;
  context = validContext;
  originAllowed = false;
  assert.equal((await route.POST(request('POST', validAction))).status, 403);
  originAllowed = true;
  context = null;
  assert.equal((await route.POST(request('POST', validAction))).status, 401);
  context = { ...validContext, role: 'moderator' };
  assert.equal((await route.POST(request('POST', validAction))).status, 403);
  context = { ...validContext, aal2: false };
  assert.equal((await route.POST(request('POST', validAction))).status, 403);
  context = validContext;

  for (const invalid of [
    { ...validAction, action: 'toggle' },
    { ...validAction, reason: 'short' },
    { ...validAction, reason: 'x'.repeat(1001) },
    { ...validAction, operationId: 'not-a-uuid' },
    { ...validAction, confirmed: false },
    { ...validAction, action: 'deactivate', reason: '' },
  ]) assert.equal((await route.POST(request('POST', invalid))).status, 400);
  assert.equal(calls.length, 0);
});

test('the server derives the actor, accepts no client timestamp, and sends the retry key to the existing RPC', async () => {
  calls.length = 0;
  context = validContext;
  const body = {
    ...validAction,
    actorUserId: '99999999-9999-4999-8999-999999999999',
    effectiveAt: '1900-01-01T00:00:00Z',
  };
  assert.equal((await route.POST(request('POST', body))).status, 200);
  assert.equal((await route.POST(request('POST', body))).status, 200);
  assert.deepEqual(calls, [1, 2].map(() => ({
    name: 'configure_free_chat_reward_policy',
    args: {
      p_actor_user_id: validContext.userId,
      p_enabled: true,
      p_reason: validAction.reason,
      p_operation_id: validAction.operationId,
    },
  })));

  const deactivation = { ...validAction, action: 'deactivate', operationId: '33333333-3333-4333-8333-333333333333' };
  assert.equal((await route.POST(request('POST', deactivation))).status, 200);
  assert.equal(calls.at(-1).args.p_enabled, false);
});

test('database transition conflicts return a safe conflict response', async () => {
  context = validContext;
  rpcError = new Error('Policy operation idempotency conflict');
  const response = await route.POST(request('POST', validAction));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'POLICY_ACTION_CONFLICT');
  rpcError = null;
});
