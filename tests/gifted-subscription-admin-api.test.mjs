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
const originalLoad = Module._load;
const originalTs = require.extensions['.ts'];
Module._load = function (name, ...args) {
  if (name === '@/lib/admin/auth') return {
    adminRpc: async (name, args) => { calls.push({ name, args }); return { state: 'active', giftId: 'gift-id' }; },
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
const route = require('../src/app/api/admin/subscriptions/gifts/route.ts');
Module._load = originalLoad;
if (originalTs) require.extensions['.ts'] = originalTs;
else delete require.extensions['.ts'];

const validContext = { userId: '11111111-1111-4111-8111-111111111111', role: 'super_admin', aal2: true };
const issueBody = {
  recipientUserId: '22222222-2222-4222-8222-222222222222',
  planId: 'starter', reason: 'Approved customer recovery grant',
  idempotencyKey: '33333333-3333-4333-8333-333333333333',
};
const request = (method, body) => new Request('https://aiearn.test/api/admin/subscriptions/gifts', {
  method, headers: { 'content-type': 'application/json', origin: 'https://aiearn.test' }, body: JSON.stringify(body),
});

test('gift issuance requires same-origin, super-admin, MFA, and validated server-side fields', async () => {
  calls.length = 0;
  context = null;
  assert.equal((await route.POST(request('POST', issueBody))).status, 403);
  context = { ...validContext, role: 'moderator' };
  assert.equal((await route.POST(request('POST', issueBody))).status, 403);
  context = { ...validContext, aal2: false };
  assert.equal((await route.POST(request('POST', issueBody))).status, 403);
  context = validContext;
  originAllowed = false;
  assert.equal((await route.POST(request('POST', issueBody))).status, 403);
  originAllowed = true;
  assert.equal((await route.POST(request('POST', { ...issueBody, planId: 'free' }))).status, 400);
  assert.equal(calls.length, 0);

  const response = await route.POST(request('POST', issueBody));
  assert.equal(response.status, 201);
  assert.deepEqual(calls[0], {
    name: 'admin_issue_gifted_subscription',
    args: {
      p_actor_user_id: validContext.userId,
      p_recipient_user_id: issueBody.recipientUserId,
      p_plan_id: issueBody.planId,
      p_reason: issueBody.reason,
      p_idempotency_key: issueBody.idempotencyKey,
    },
  });
});

test('gift revocation is protected by the same admin and MFA checks', async () => {
  calls.length = 0;
  context = { ...validContext, aal2: false };
  const body = { giftId: '44444444-4444-4444-8444-444444444444', reason: 'Customer request verified' };
  assert.equal((await route.DELETE(request('DELETE', body))).status, 403);
  assert.equal(calls.length, 0);
  context = validContext;
  assert.equal((await route.DELETE(request('DELETE', body))).status, 200);
  assert.equal(calls[0].name, 'admin_revoke_gifted_subscription');
  assert.equal(calls[0].args.p_actor_user_id, validContext.userId);
  assert.equal(calls[0].args.p_gift_id, body.giftId);
});
