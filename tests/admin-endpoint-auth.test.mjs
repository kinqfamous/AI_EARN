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
const operationsOverview = require('../src/app/api/admin/operations/route.ts').GET;
const operationsRecords = require('../src/app/api/admin/operations/records/route.ts').GET;
const verifiedReferrals = require('../src/app/api/admin/operations/verified-referrals/route.ts').GET;
const referralCounts = require('../src/app/api/admin/operations/referral-counts/route.ts').GET;
const promotionRoutes = require('../src/app/api/admin/promotions/route.ts');
const publishPlan = require('../src/app/api/admin/plans/route.ts').POST;
const userId = '11111111-1111-4111-8111-111111111111';
const jwt = (aal) => `header.${Buffer.from(JSON.stringify({ aal, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.signature`;


test('operations overview and records endpoints reject unauthenticated direct requests', async () => {
  const overview = await operationsOverview(new Request('http://localhost/api/admin/operations'));
  assert.equal(overview.status, 403);
  assert.equal((await overview.json()).code, 'STAFF_REQUIRED');

  const records = await operationsRecords(new Request('http://localhost/api/admin/operations/records?resource=users'));
  assert.equal(records.status, 403);
  assert.equal((await records.json()).code, 'STAFF_REQUIRED');

  const leaderboard = await verifiedReferrals(new Request('http://localhost/api/admin/operations/verified-referrals?period=all_time'));
  assert.equal(leaderboard.status, 403);
  assert.equal((await leaderboard.json()).code, 'STAFF_REQUIRED');

  const referralCountResponse = await referralCounts(new Request('http://localhost/api/admin/operations/referral-counts?period=all_time'));
  assert.equal(referralCountResponse.status, 403);
  assert.equal((await referralCountResponse.json()).code, 'STAFF_REQUIRED');
});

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
  let reportingRpcCalls = 0;
  let verifiedLeaderboardRpc = null;
  let referralCountRpc = null;
  const originalContext = process.env.CONTEXT;
  const originalReportingFlag = process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED;
  t.after(() => {
    if (originalContext === undefined) delete process.env.CONTEXT; else process.env.CONTEXT = originalContext;
    if (originalReportingFlag === undefined) delete process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED; else process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED = originalReportingFlag;
  });
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/rest/v1/rpc/platform_wallet_is_treasury') return Response.json(false);
    if (url.pathname === '/rest/v1/rpc/admin_operations_snapshot') { reportingRpcCalls += 1; return Response.json({}); }
    if (url.pathname === '/rest/v1/rpc/admin_verified_referrals_leaderboard') { verifiedLeaderboardRpc = JSON.parse(init.body); return Response.json({ period: verifiedLeaderboardRpc.p_period, items: [], total: 0 }); }
    if (url.pathname === '/rest/v1/rpc/admin_referral_count_leaderboard') { referralCountRpc = JSON.parse(init.body); return Response.json({ period: referralCountRpc.p_period, summary: {}, items: [], total: 0 }); }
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

  const unprivilegedOperations = await operationsOverview(new Request('http://localhost/api/admin/operations', {
    headers: { Authorization: `Bearer ${jwt('aal2')}` },
  }));
  assert.equal(unprivilegedOperations.status, 403);
  assert.equal((await unprivilegedOperations.json()).code, 'STAFF_REQUIRED');
  const unprivilegedRecords = await operationsRecords(new Request('http://localhost/api/admin/operations/records?resource=users', {
    headers: { Authorization: `Bearer ${jwt('aal2')}` },
  }));
  assert.equal(unprivilegedRecords.status, 403);
  assert.equal((await unprivilegedRecords.json()).code, 'STAFF_REQUIRED');

  roleRows = [{ role: 'moderator' }];
  process.env.CONTEXT = 'deploy-preview';
  process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED = 'true';
  const stagingOverview = await operationsOverview(new Request('http://localhost/api/admin/operations', {
    headers: { Authorization: `Bearer ${jwt('aal2')}` },
  }));
  assert.equal(stagingOverview.status, 503);
  assert.equal((await stagingOverview.json()).code, 'OPERATIONS_REPORTING_DISABLED');
  const stagingRecords = await operationsRecords(new Request('http://localhost/api/admin/operations/records?resource=users', {
    headers: { Authorization: `Bearer ${jwt('aal2')}` },
  }));
  assert.equal(stagingRecords.status, 503);
  assert.equal((await stagingRecords.json()).code, 'OPERATIONS_REPORTING_DISABLED');
  const stagingLeaderboard = await verifiedReferrals(new Request('http://localhost/api/admin/operations/verified-referrals?period=daily', {
    headers: { Authorization: `Bearer ${jwt('aal2')}` },
  }));
  assert.equal(stagingLeaderboard.status, 503);
  assert.equal((await stagingLeaderboard.json()).code, 'OPERATIONS_REPORTING_DISABLED');
  const stagingReferralCounts = await referralCounts(new Request('http://localhost/api/admin/operations/referral-counts?period=daily', {
    headers: { Authorization: `Bearer ${jwt('aal2')}` },
  }));
  assert.equal(stagingReferralCounts.status, 503);
  assert.equal((await stagingReferralCounts.json()).code, 'OPERATIONS_REPORTING_DISABLED');
  assert.equal(reportingRpcCalls, 0, 'deploy previews must not call reporting RPCs on the shared production database');
  assert.equal(verifiedLeaderboardRpc, null);
  assert.equal(referralCountRpc, null);
  if (originalContext === undefined) delete process.env.CONTEXT; else process.env.CONTEXT = originalContext;
  if (originalReportingFlag === undefined) delete process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED; else process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED = originalReportingFlag;

  process.env.CONTEXT = 'production';
  process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED = 'true';
  roleRows = [{ role: 'moderator' }];
  const leaderboardResponse = await verifiedReferrals(new Request('http://localhost/api/admin/operations/verified-referrals?period=weekly&q=alice&page=2', {
    headers: { Authorization: `Bearer ${jwt('aal2')}` },
  }));
  assert.equal(leaderboardResponse.status, 200, JSON.stringify(await leaderboardResponse.clone().json()));
  assert.equal((await leaderboardResponse.json()).period, 'weekly');
  assert.deepEqual(verifiedLeaderboardRpc, { p_period: 'weekly', p_search: 'alice', p_limit: 25, p_offset: 50 });
  const referralCountResponse = await referralCounts(new Request('http://localhost/api/admin/operations/referral-counts?period=daily&page=2', {
    headers: { Authorization: `Bearer ${jwt('aal2')}` },
  }));
  assert.equal(referralCountResponse.status, 200);
  assert.equal((await referralCountResponse.json()).period, 'daily');
  assert.deepEqual(referralCountRpc, { p_period: 'daily', p_limit: 25, p_offset: 50 });
  const invalidLeaderboard = await verifiedReferrals(new Request('http://localhost/api/admin/operations/verified-referrals?period=quarterly', {
    headers: { Authorization: `Bearer ${jwt('aal2')}` },
  }));
  assert.equal(invalidLeaderboard.status, 400);
  assert.equal(verifiedLeaderboardRpc.p_period, 'weekly', 'invalid filters must not call the reporting RPC');
  const invalidReferralCountPeriod = await referralCounts(new Request('http://localhost/api/admin/operations/referral-counts?period=quarterly', {
    headers: { Authorization: `Bearer ${jwt('aal2')}` },
  }));
  assert.equal(invalidReferralCountPeriod.status, 400);
  assert.equal(referralCountRpc.p_period, 'daily', 'invalid filters must not call the referral count RPC');
  if (originalContext === undefined) delete process.env.CONTEXT; else process.env.CONTEXT = originalContext;
  if (originalReportingFlag === undefined) delete process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED; else process.env.AI_EARN_OPERATIONS_REPORTING_ENABLED = originalReportingFlag;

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

test('promotion and plan mutations preserve validation messages and omit internal database diagnostics', async (t) => {
  const originalFetch = globalThis.fetch;
  const originalAdminEmail = process.env.AI_EARN_ADMIN_EMAIL;
  process.env.AI_EARN_ADMIN_EMAIL = 'admin@example.test';
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalAdminEmail === undefined) delete process.env.AI_EARN_ADMIN_EMAIL;
    else process.env.AI_EARN_ADMIN_EMAIL = originalAdminEmail;
  });
  const dbDiagnostic = 'duplicate key value violates unique constraint "fixture_internal_constraint"';
  let rpcResult = { status: 409, body: { code: '23505', message: dbDiagnostic } };
  globalThis.fetch = async (input) => {
    const pathname = new URL(String(input)).pathname;
    if (pathname === '/auth/v1/user') {
      return Response.json({ id: userId, email: 'admin@example.test', email_confirmed_at: '2026-10-30T00:00:00Z' });
    }
    if (pathname === '/rest/v1/admin_staff_roles') return Response.json([{ role: 'super_admin' }]);
    if (pathname === '/rest/v1/terms_acceptances') return Response.json([{ user_id: userId }]);
    if (pathname === '/rest/v1/rpc/admin_user_is_restricted') return Response.json(false);
    if (pathname === '/rest/v1/rpc/platform_wallet_is_treasury') return Response.json(false);
    if (pathname === '/rest/v1/rpc/admin_upsert_subscription_promotion' ||
        pathname === '/rest/v1/rpc/admin_delete_subscription_promotion' ||
        pathname === '/rest/v1/rpc/admin_publish_membership_plan_version') {
      return Response.json(rpcResult.body, { status: rpcResult.status });
    }
    throw new Error(`Unexpected fixture request: ${pathname}`);
  };
  const call = (method, payload) => promotionRoutes[method](new Request('http://localhost/api/admin/promotions', {
    method, headers: { Authorization: `Bearer ${jwt('aal2')}` }, body: JSON.stringify(payload),
  }));
  const publish = () => publishPlan(new Request('http://localhost/api/admin/plans', {
    method: 'POST', headers: { Authorization: `Bearer ${jwt('aal2')}` },
    body: JSON.stringify({
      planId: 'basic', reason: 'Fixture price change',
      priceUsdc: 5, dailyChatLimit: 10, diamondsPerChat: 2, monthlyCap: 600,
    }),
  }));

  for (const [method, payload, fallback] of [
    ['POST', { name: 'Fixture' }, 'PROMOTION_SAVE_FAILED'],
    ['PATCH', { id: userId, payload: { name: 'Fixture' } }, 'PROMOTION_SAVE_FAILED'],
    ['DELETE', { id: userId }, 'PROMOTION_DELETE_FAILED'],
  ]) {
    const response = await call(method, payload);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { code: fallback });
  }
  const failedPlan = await publish();
  assert.equal(failedPlan.status, 400);
  assert.deepEqual(await failedPlan.json(), { code: 'PLAN_SETTINGS_SAVE_FAILED' });

  rpcResult = { status: 400, body: { code: 'P0001', message: 'Select paid plans only' } };
  assert.deepEqual(await (await call('POST', { name: 'Fixture' })).json(), { code: 'Select paid plans only' });
  rpcResult = { status: 400, body: { code: 'P0001', message: 'Price publication cannot change reward settings' } };
  assert.deepEqual(await (await publish()).json(), { code: 'Price publication cannot change reward settings' });
  rpcResult = { status: 200, body: userId };
  const created = await call('POST', { name: 'Fixture' });
  assert.equal(created.status, 201);
  assert.deepEqual(await created.json(), { id: userId });
  rpcResult = { status: 200, body: 2 };
  const published = await publish();
  assert.equal(published.status, 200);
  assert.deepEqual(await published.json(), { version: 2 });
});
