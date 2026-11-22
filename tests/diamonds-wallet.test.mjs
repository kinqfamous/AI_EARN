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

Object.assign(process.env, { SUPABASE_URL: 'http://local-supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'local-test-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'local-test-anon-key' });
const getDiamonds = require('../src/app/api/diamonds/route.ts').GET;

test('returns available plus reserved wallet balance even when a supplemental activity table is missing', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    Module._resolveFilename = originalResolve;
    Module._load = originalLoad;
    require.extensions['.ts'] = originalTsLoader;
  });
  let institutional = false, registryUnavailable = false, walletReads = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/rest/v1/rpc/platform_wallet_is_treasury') return registryUnavailable ? Response.json({}, { status: 503 }) : Response.json(institutional);
    if (url.pathname === '/auth/v1/user') return Response.json({ id: userId });
    if (url.pathname === '/rest/v1/diamond_wallets') { walletReads++; return Response.json([{ available_diamonds: '7', reserved_diamonds: '3' }]); }
    if (url.pathname === '/rest/v1/admin_reward_adjustments') return Response.json({ code: '42P01', message: 'table does not exist' }, { status: 404 });
    if (url.pathname === '/rest/v1/chat_reward_ledger' || url.pathname === '/rest/v1/chat_reward_requests' || url.pathname === '/rest/v1/referral_reward_ledger' || url.pathname === '/rest/v1/user_subscriptions') return Response.json([]);
    if (url.pathname === '/rest/v1/rpc/get_authoritative_chat_entitlements') return Response.json(null);
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  const request = new Request('http://localhost/api/diamonds', { headers: { Authorization: 'Bearer local-test-user-token' } });
  const response = await getDiamonds(request);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    availableDiamonds: '7', reservedDiamonds: '3', totalDiamonds: '10', activity: [], chatEntitlements: null, subscriptions: [],
  });
  const sectionRequest = section => new Request(`http://localhost/api/diamonds?section=${section}`, { headers: request.headers });
  assert.deepEqual(await (await getDiamonds(sectionRequest('balance'))).json(), {
    availableDiamonds: '7', reservedDiamonds: '3', totalDiamonds: '10',
  });
  assert.equal((await getDiamonds(sectionRequest('activity'))).status, 503);
  assert.equal((await getDiamonds(sectionRequest('plans'))).status, 200);
  institutional = true;
  assert.equal((await getDiamonds(new Request(request))).status, 401);
  assert.equal(walletReads, 2, 'institutional identity never reaches individual wallet data');
  institutional = false;
  registryUnavailable = true;
  assert.equal((await getDiamonds(new Request(request))).status, 401);
  assert.equal(walletReads, 2, 'registry failure denies ordinary wallet access');
});

test('admin adjustments credit the same wallet balance and completed withdrawals burn reserved diamonds', () => {
  const rewardsSql = readFileSync(path.join(root, 'supabase/migrations/202610300007_admin_moderator_rbac.sql'), 'utf8');
  const withdrawalsSql = readFileSync(path.join(root, 'supabase/migrations/202610300012_manual_withdrawal_payouts.sql'), 'utf8');
  assert.match(rewardsSql, /update public\.diamond_wallets set available_diamonds=available_diamonds\+p_delta/i);
  assert.match(withdrawalsSql, /update public\.diamond_wallets set reserved_diamonds=reserved_diamonds-v_request\.requested_diamonds,[\s\S]*burned_diamonds=burned_diamonds\+v_request\.requested_diamonds/i);
});
