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
const oldResolve = Module._resolveFilename;
const oldLoad = Module._load;
const oldTs = require.extensions['.ts'];
const originalContext = process.env.CONTEXT;
const originalFlag = process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED;
process.env.CONTEXT = 'production';
process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED = 'true';

let context = null;
let snapshotCalls = [];
Module._resolveFilename = function (specifier, ...args) {
  return oldResolve.call(this, specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.ts' : specifier, ...args);
};
Module._load = function (specifier, ...args) {
  if (specifier === 'server-only') return {};
  if (specifier === '@/lib/admin/auth') return {
    getManagementContext: async () => context,
    noStoreHeaders: () => ({ 'Cache-Control': 'no-store' }),
    adminRpc: async (name, params) => { snapshotCalls.push({ name, params }); return { asOf: '2026-12-02T00:00:00Z' }; },
  };
  if (specifier === '@/lib/admin/operations-reporting') return { isOperationsReportingEnabled: () => true };
  return oldLoad.call(this, specifier, ...args);
};
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);

test.after(() => {
  Module._resolveFilename = oldResolve;
  Module._load = oldLoad;
  require.extensions['.ts'] = oldTs;
  if (originalContext === undefined) delete process.env.CONTEXT; else process.env.CONTEXT = originalContext;
  if (originalFlag === undefined) delete process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED; else process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED = originalFlag;
});

const get = require('../src/app/api/admin/operations/chat-reliability/route.ts').GET;
const req = (query = '', token = 'fixture') => new Request(`http://localhost/api/admin/operations/chat-reliability${query}`, {
  headers: { Authorization: `Bearer ${token}` },
});

test('chat reliability endpoint is staff-only and validates membership/window filters', async () => {
  snapshotCalls = [];
  context = null;
  assert.equal((await get(req())).status, 403);
  assert.equal(snapshotCalls.length, 0);

  context = { role: 'moderator', userId: 'staff' };
  const badTier = await get(req('?tier=made-up'));
  assert.equal(badTier.status, 400);
  const badWindow = await get(req('?days=2'));
  assert.equal(badWindow.status, 400);
  assert.equal(snapshotCalls.length, 0);

  const response = await get(req('?days=30&tier=starter'));
  assert.equal(response.status, 200);
  assert.equal(snapshotCalls.length, 1);
  assert.equal(snapshotCalls[0].name, 'admin_chat_reliability_snapshot');
  assert.equal(snapshotCalls[0].params.p_tier, 'starter');
  assert.equal(snapshotCalls[0].params.p_defect_limit, 50);
  assert.equal(snapshotCalls[0].params.p_defect_offset, 0);
  assert.equal(Date.parse(snapshotCalls[0].params.p_since) > Date.now() - 31 * 86400000, true);
  assert.equal(response.headers.get('cache-control'), 'no-store');

  const pageTwo = await get(req('?days=30&page=2'));
  assert.equal(pageTwo.status, 200);
  assert.equal(snapshotCalls.at(-1).params.p_defect_offset, 100);
  assert.equal((await get(req('?page=2001'))).status, 400);

  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const custom = await get(req(`?from=${yesterday}&to=${today}&tier=free`));
  assert.equal(custom.status, 200);
  assert.equal(snapshotCalls.at(-1).params.p_tier, 'free');
  assert.equal(snapshotCalls.at(-1).params.p_since.slice(0, 10), yesterday);
  assert.equal(snapshotCalls.at(-1).params.p_until.slice(0, 10), today);
  assert.equal((await get(req('?from=2026-01-01'))).status, 400);
});
