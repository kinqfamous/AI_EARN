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
Module._resolveFilename = function (specifier, ...args) {
  return originalResolve.call(this, specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.ts' : specifier, ...args);
};
Module._load = function (specifier, ...args) {
  if (specifier === 'server-only') return {};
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
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'local-test-anon-key';
const reviewPayment = require('../src/app/api/admin/payments/route.ts').POST;
const adminAccess = require('../src/app/api/admin/access/route.ts').GET;
const userId = '11111111-1111-4111-8111-111111111111';
const jwt = (aal) => `header.${Buffer.from(JSON.stringify({ aal, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.signature`;

test('payment review endpoint rejects unauthenticated users and non-staff role claims', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    Module._resolveFilename = originalResolve;
    Module._load = originalLoad;
    require.extensions['.ts'] = originalTsLoader;
  });

  let roleRows = [];
  let userValidationCalls = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/rest/v1/rpc/platform_wallet_is_treasury') return Response.json(false);
    if (url.pathname === '/auth/v1/user') {
      userValidationCalls += 1;
      if (new Headers(init.headers).get('Authorization') === 'Bearer revoked-session-token') return Response.json({ message: 'Invalid session' }, { status: 401 });
      return Response.json({ id: userId, email: 'user@example.test', email_confirmed_at: '2026-10-30T00:00:00Z' });
    }
    if (url.pathname === '/rest/v1/terms_acceptances') return Response.json([{ user_id: userId }]);
    if (url.pathname === '/rest/v1/admin_staff_roles') return Response.json(roleRows);
    if (url.pathname === '/rest/v1/rpc/admin_user_is_restricted') return Response.json(false);
    throw new Error(`Unexpected request: ${url.pathname}`);
  };

  const payload = { signature: '5'.repeat(88), approve: true, reason: 'approve verified payment', role: 'super_admin', actor_id: userId };
  const anonymous = await reviewPayment(new Request('http://localhost/api/admin/payments', { method: 'POST', body: JSON.stringify(payload) }));
  assert.equal(anonymous.status, 403);
  assert.equal((await anonymous.json()).code, 'ADMIN_REQUIRED');

  const normalUser = await reviewPayment(new Request('http://localhost/api/admin/payments', {
    method: 'POST', headers: { Authorization: `Bearer ${jwt('aal2')}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }));
  assert.equal(normalUser.status, 403);
  assert.equal((await normalUser.json()).code, 'ADMIN_REQUIRED');

  roleRows = [{ role: 'moderator' }];
  const moderatorWithoutMfa = await reviewPayment(new Request('http://localhost/api/admin/payments', {
    method: 'POST', headers: { Authorization: `Bearer ${jwt('aal1')}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }));
  assert.equal(moderatorWithoutMfa.status, 403);
  assert.equal((await moderatorWithoutMfa.json()).code, 'MFA_REQUIRED');

  const revoked = await reviewPayment(new Request('http://localhost/api/admin/payments', {
    method: 'POST', headers: { Authorization: 'Bearer revoked-session-token', 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }));
  assert.equal(revoked.status, 403);
  assert.equal((await revoked.json()).code, 'ADMIN_REQUIRED');

  userValidationCalls = 0;
  const accessResponse = await adminAccess(new Request('http://localhost/api/admin/access', {
    headers: { Authorization: `Bearer ${jwt('aal1')}` },
  }));
  assert.equal(accessResponse.status, 200);
  assert.equal(userValidationCalls, 1, 'admin access must reuse the per-request session verification');
});
