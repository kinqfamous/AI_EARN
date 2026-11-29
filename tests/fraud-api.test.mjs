import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

test('fraud API authorizes staff, records only monitoring actions and isolates monitoring failures', async t => {
  const require = createRequire(import.meta.url), oldLoad = Module._load, oldResolve = Module._resolveFilename, oldTs = require.extensions['.ts'];
  const actor = '11111111-1111-4111-8111-111111111111', user = '22222222-2222-4222-8222-222222222222';
  let context = null, unavailable = false, databaseCode;
  const calls = [];
  let batchUsers = [], ruleResult;
  const auth = {
    getManagementContext: async () => context, noStoreHeaders: () => ({ 'Cache-Control': 'no-store' }),
    adminRpc: async (name, args) => {
      calls.push({ name, args });
      assert.ok(['fraud_sample_activity','fraud_save_assessment','fraud_dashboard','fraud_compare_accounts','fraud_case_details','fraud_dashboard_page','fraud_shared_ip_page','fraud_independent_page','fraud_review_case','fraud_assign_case','fraud_account_batch'].includes(name), `Unauthorized RPC: ${name}`);
      if (unavailable) throw Object.assign(new Error('Private upstream diagnostic: fixture-secret'), { databaseCode, status: 403 });
      if (name === 'fraud_sample_activity') return { userId: user, sampledAt: new Date().toISOString(), truncated: true, events: [], accounts: [{ userId: user, createdAt: new Date().toISOString(), rewards: [], sharedWithdrawalIds: [], referralIds: [] }] };
      if (name === 'fraud_account_batch') return batchUsers;
      if (name === 'fraud_save_assessment') return { rules: ruleResult };
      if (name === 'fraud_dashboard_page') return { mode: 'monitoring_only', cases: [], page: args.p_page, pageSize: 20, totalCases: 0, unreadAlerts: 0, openCases: 0, highRiskCases: 0 };
      return { mode: 'monitoring_only', cases: [], changed: true };
    },
  };
  Module._resolveFilename = function(specifier, ...args) { return oldResolve.call(this, specifier.startsWith('@/') ? path.resolve('src', specifier.slice(2)) + '.ts' : specifier, ...args); };
  Module._load = function(specifier, ...args) { if (specifier === 'server-only') return {}; if (specifier === '@/lib/admin/auth') return auth; return oldLoad.call(this, specifier, ...args); };
  require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(readFileSync(filename,'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
  t.after(() => { Module._load = oldLoad; Module._resolveFilename = oldResolve; require.extensions['.ts'] = oldTs; });
  const route = require('../src/app/api/admin/fraud/route.ts');
  const req = (body, query = '') => new Request(`http://localhost/api/admin/fraud${query}`, body ? { method: 'POST', body: JSON.stringify(body) } : {});
  assert.equal((await route.GET(req())).status, 403);
  assert.equal((await route.POST(req({ action: 'inspect', userId: user }))).status, 403);
  assert.equal(calls.length, 0);
  context = { userId: actor, role: 'moderator' };
  const pageTwo = await route.GET(req(null, '?page=2'));
  assert.equal(pageTwo.status, 200);
  assert.equal((await pageTwo.json()).page, 2);
  assert.equal(calls.at(-1).name, 'fraud_dashboard_page');
  assert.equal(calls.at(-1).args.p_page, 2);
  assert.equal(calls.length, 1);
  assert.equal((await route.GET(req(null, '?page=-1'))).status, 400);
  assert.equal((await route.POST(req({ action: 'inspect', userId: user }))).status, 403);
  assert.equal((await route.POST(req({ action: 'assign', caseId: user, reviewerId: actor, note: 'Attempted self assignment', expectedVersion: 1 }))).status, 403);
  for (const action of ['suspend','ban','captcha','hold','freeze','adjust_balance','approve_withdrawal']) {
    assert.equal((await route.POST(req({ action, userId: user, score: 100 }))).status, 400);
  }
  assert.equal(calls.length, 1);
  const review = { action: 'review', caseId: user, status: 'dismissed', note: 'Shared family wallet is legitimate', expectedVersion: 1 };
  assert.equal((await route.POST(req(review))).status, 200);
  assert.equal(calls.at(-1).name, 'fraud_review_case');
  context = { userId: actor, role: 'super_admin' };
  assert.equal((await route.POST(req({ action: 'assign', caseId: user, reviewerId: actor, note: 'Authorized staff assignment', expectedVersion: 1 }))).status, 200);
  assert.equal((await route.POST(req({ action: 'inspect', userId: user, score: 100, actionEndpoint: '/api/admin/enforce' }))).status, 200);
  assert.equal(calls.at(-1).name, 'fraud_save_assessment');
  assert.equal(calls.at(-1).args.p_assessment.score, 0, 'client-supplied risk is ignored');
  assert.equal((await route.GET(req(null, '?type=shared_ip'))).status, 200);
  assert.equal(calls.at(-1).name, 'fraud_shared_ip_page');
  assert.equal((await route.GET(req(null, '?type=rule'))).status, 200);
  assert.equal(calls.at(-1).name, 'fraud_independent_page');
  const comparison = await route.POST(req({ action: 'compare', firstUserId: actor, secondUserId: user }));
  assert.equal(comparison.status, 200);
  assert.equal(calls.at(-1).name, 'fraud_compare_accounts');
  assert.equal((await route.GET(req(null, `?caseId=${user}&accountPage=1`))).status, 200);
  assert.equal(calls.at(-1).args.p_account_page, 1);
  const batch = await route.POST(req({ action: 'scan_batch', after: null }));
  assert.equal(batch.status, 200);
  assert.deepEqual(await batch.json(), { inspected: 0, ruleMatches: 0, newRuleAlerts: 0, ruleErrors: 0, missingRuleCoverage: 0, lastUserId: null, done: true });
  assert.equal(calls.at(-1).name, 'fraud_account_batch');
  batchUsers = [{ user_id: user }];
  const oldCoverage = await route.POST(req({ action: 'scan_batch', after: null }));
  assert.equal((await oldCoverage.json()).missingRuleCoverage, 1);
  ruleResult = { evaluated: 6, matches: 2, alerts: 1, errors: ['55P03'] };
  const withCoverage = await route.POST(req({ action: 'scan_batch', after: null }));
  assert.deepEqual(await withCoverage.json(), { inspected: 1, ruleMatches: 2, newRuleAlerts: 1, ruleErrors: 1, missingRuleCoverage: 0, lastUserId: user, done: true });
  unavailable = true;
  const originalError = console.error, diagnostics = []; console.error = (...values) => diagnostics.push(values);
  try {
    assert.equal((await route.GET(req())).status, 503);
    databaseCode = '42501';
    const permissions = await route.GET(req());
    assert.equal(permissions.status, 503);
    const failure = await permissions.json();
    assert.equal(failure.code, 'FRAUD_MONITORING_PERMISSIONS_REQUIRED');
    assert.match(failure.requestId, /^[0-9a-f-]{36}$/);
    const inspection = await route.POST(req({ action: 'inspect', userId: user }));
    assert.equal(inspection.status, 503);
    assert.equal((await inspection.json()).code, 'FRAUD_MONITORING_PERMISSIONS_REQUIRED');
    databaseCode = 'PGRST202';
    assert.equal((await (await route.GET(req())).json()).code, 'FRAUD_MONITORING_MIGRATION_REQUIRED');
    assert.ok(diagnostics.some(row => row[1].databaseCode === '42501' && row[1].operation === 'inspect'));
    assert.equal(JSON.stringify(diagnostics).includes('fixture-secret'), false);
  }
  finally { console.error = originalError; }
  assert.equal((await route.POST(req({ ...review, status: 'suspended' }))).status, 400);
});
