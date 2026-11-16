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
const token = 'local-test-user-token';

test('private settings persist and reload for the authenticated account', async (t) => {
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
  const originalFetch = globalThis.fetch;
  let stored = null;
  const paths = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/rest/v1/rpc/platform_wallet_is_treasury') return Response.json(false);
    paths.push(`${init.method ?? 'GET'} ${url.pathname}`);
    if (url.pathname === '/auth/v1/user') {
      assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${token}`);
      return Response.json({ id: userId, email: 'user@example.test', email_confirmed_at: new Date().toISOString() });
    }
    if (url.pathname === '/rest/v1/account_settings' && init.method === 'POST') {
      const row = JSON.parse(init.body);
      assert.equal(row.user_id, userId);
      stored = row;
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/rest/v1/account_settings' && !init.method) {
      return Response.json(stored ? [{
        solana_wallet_address: stored.solana_wallet_address,
        product_notifications: stored.product_notifications,
        email_updates: stored.email_updates,
      }] : []);
    }
    throw new Error(`Unexpected Supabase request ${init.method ?? 'GET'} ${url.pathname}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    Module._resolveFilename = originalResolve;
    Module._load = originalLoad;
    require.extensions['.ts'] = originalTsLoader;
    delete require.cache[require.resolve('../src/app/api/profile/settings/route.ts')];
  });

  const { GET, PUT } = require('../src/app/api/profile/settings/route.ts');
  const makeRequest = (method, body) => new Request('http://localhost/api/profile/settings', {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const initial = await GET(makeRequest('GET'));
  assert.deepEqual(await initial.json(), { walletAddress: '', productNotifications: true, emailUpdates: true });

  const saved = await PUT(makeRequest('PUT', {
    walletAddress: '11111111111111111111111111111111', productNotifications: false, emailUpdates: true,
  }));
  assert.equal(saved.status, 200);

  // A separate GET represents a page reload or the same account on another device.
  const reloaded = await GET(makeRequest('GET'));
  assert.deepEqual(await reloaded.json(), {
    walletAddress: '11111111111111111111111111111111', productNotifications: false, emailUpdates: true,
  });
  const beforeInvalid = paths.length;
  const invalid = await PUT(makeRequest('PUT', { walletAddress: 'not-a-solana-address', productNotifications: true, emailUpdates: true }));
  assert.equal(invalid.status, 400);
  assert.equal(paths.length, beforeInvalid + 1, 'Invalid input should only call Auth, not mutate the account settings row');
  assert.equal(stored.product_notifications, false);
});
