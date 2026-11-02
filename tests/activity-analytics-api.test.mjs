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
let authorized = false;
const rpcCalls = [];
const metrics = { dailyActiveUsers: 2, onlineUsers: 1, freeUsersActiveToday: 1, paidUsersActiveToday: 1 };

Module._resolveFilename = function (specifier, ...args) {
  return originalResolve.call(this, specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.ts' : specifier, ...args);
};
Module._load = function (specifier, ...args) {
  if (specifier === 'server-only') return {};
  if (specifier === '@/lib/admin/auth') return {
    getManagementContext: async () => authorized ? { userId, role: 'super_admin' } : null,
    getVerifiedSession: async (request) => request.headers.has('authorization') ? { userId } : null,
    adminRpc: async (name, args) => { rpcCalls.push([name, args]); return name === 'admin_user_activity_metrics' ? metrics : undefined; },
    noStoreHeaders: () => ({ 'Cache-Control': 'no-store' }),
  };
  return originalLoad.call(this, specifier, ...args);
};
require.extensions['.ts'] = (module, filename) => {
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  module._compile(compiled.outputText, filename);
};

test('activity heartbeat only records the server-verified user, not a client-supplied identity', async (t) => {
  t.after(() => {
    Module._resolveFilename = originalResolve; Module._load = originalLoad; require.extensions['.ts'] = originalTsLoader;
    delete require.cache[require.resolve('../src/app/api/activity/heartbeat/route.ts')];
    delete require.cache[require.resolve('../src/app/api/admin/analytics/route.ts')];
  });
  const heartbeat = require('../src/app/api/activity/heartbeat/route.ts').POST;
  const analytics = require('../src/app/api/admin/analytics/route.ts').GET;
  const noSession = await heartbeat(new Request('http://localhost/api/activity/heartbeat', { method: 'POST', body: JSON.stringify({ userId }) }));
  assert.equal(noSession.status, 401);
  assert.equal(rpcCalls.length, 0, 'unauthenticated callers cannot create activity records');
  const recorded = await heartbeat(new Request('http://localhost/api/activity/heartbeat', { method: 'POST', headers: { Authorization: 'Bearer valid-user-token' }, body: JSON.stringify({ userId: '22222222-2222-4222-8222-222222222222' }) }));
  assert.equal(recorded.status, 204);
  assert.deepEqual(rpcCalls[0], ['record_authenticated_user_activity', { p_user_id: userId }]);

  authorized = false;
  const denied = await analytics(new Request('http://localhost/api/admin/analytics'));
  assert.equal(denied.status, 403);
  assert.equal(rpcCalls.length, 1, 'non-staff requests cannot query metrics');
  authorized = true;
  const allowed = await analytics(new Request('http://localhost/api/admin/analytics'));
  assert.equal(allowed.status, 200);
  assert.deepEqual(await allowed.json(), metrics);
  assert.equal(rpcCalls[1][0], 'admin_user_activity_metrics');
  metrics.paidUsersActiveToday = 0;
  const invalid = await analytics(new Request('http://localhost/api/admin/analytics'));
  assert.equal(invalid.status, 503, 'inconsistent or unavailable analytics are not returned as zero counts');
});
