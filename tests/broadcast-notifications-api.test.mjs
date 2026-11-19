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
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  module._compile(compiled.outputText, filename);
};

process.env.SUPABASE_URL = 'http://broadcast-test.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key';
process.env.AI_EARN_ADMIN_EMAIL = 'admin@example.test';
const adminPost = require('../src/app/api/admin/notifications/route.ts').POST;
const feedGet = require('../src/app/api/notifications/route.ts').GET;
const feedPatch = require('../src/app/api/notifications/route.ts').PATCH;
const adminId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const broadcastId = '33333333-3333-4333-8333-333333333333';
const jwt = (aal = 'aal2') => `header.${Buffer.from(JSON.stringify({ aal, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.signature`;

test('broadcast API requires Super Admin MFA, confirms count, and forwards idempotency', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; Module._resolveFilename = originalResolve; Module._load = originalLoad; require.extensions['.ts'] = originalTsLoader; });
  let role = 'super_admin'; const rpcCalls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/rest/v1/rpc/platform_wallet_is_treasury') return Response.json(false);
    if (url.pathname === '/auth/v1/user') return Response.json({ id: adminId, email: 'admin@example.test', email_confirmed_at: '2026-10-01T00:00:00Z' });
    if (url.pathname === '/rest/v1/admin_staff_roles') return Response.json([{ role }]);
    if (url.pathname === '/rest/v1/rpc/admin_user_is_restricted') return Response.json(false);
    if (url.pathname === '/rest/v1/rpc/admin_preview_broadcast_notification') return Response.json(4);
    if (url.pathname === '/rest/v1/rpc/admin_send_broadcast_notification') { rpcCalls.push(JSON.parse(String(init.body))); return Response.json({ notificationId: broadcastId, recipientCount: 4, duplicate: true }); }
    if (url.pathname === '/rest/v1/rpc/admin_send_user_notification') { rpcCalls.push(JSON.parse(String(init.body))); return Response.json(broadcastId); }
    throw new Error(`Unexpected request ${url.pathname}`);
  };
  const headers = { Authorization: `Bearer ${jwt()}`, 'Content-Type': 'application/json' };
  const preview = await require('../src/app/api/admin/notifications/route.ts').GET(new Request('http://localhost/api/admin/notifications', { headers }));
  assert.equal((await preview.json()).recipientCount, 4);

  const body = { recipientType: 'all', title: 'Service update', message: 'We have an update.', idempotencyKey: broadcastId, expectedRecipientCount: 4 };
  const withoutMfa = await adminPost(new Request('http://localhost/api/admin/notifications', { method: 'POST', headers: { ...headers, Authorization: `Bearer ${jwt('aal1')}` }, body: JSON.stringify(body) }));
  assert.equal(withoutMfa.status, 403);
  assert.equal((await withoutMfa.json()).code, 'MFA_REQUIRED');

  role = 'moderator';
  const moderator = await adminPost(new Request('http://localhost/api/admin/notifications', { method: 'POST', headers, body: JSON.stringify(body) }));
  assert.equal(moderator.status, 403);
  assert.equal(rpcCalls.length, 0);
  role = 'super_admin';
  const sent = await adminPost(new Request('http://localhost/api/admin/notifications', { method: 'POST', headers, body: JSON.stringify(body) }));
  assert.equal(sent.status, 200, 'database idempotent replay is returned without creating another broadcast');
  assert.equal((await sent.json()).duplicate, true);
  assert.equal(rpcCalls[0].p_expected_recipient_count, 4);
  assert.equal(rpcCalls[0].p_idempotency_key, broadcastId);
  const privateResponse = await adminPost(new Request('http://localhost/api/admin/notifications', { method: 'POST', headers, body: JSON.stringify({ recipientType: 'specific', userId, title: 'Private', message: 'Private message' }) }));
  assert.equal(privateResponse.status, 201);
  assert.equal((await privateResponse.json()).notificationId, broadcastId);
});

test('notification feed combines private items and snapshotted broadcasts; reads are recipient-scoped', async (t) => {
  const originalFetch = globalThis.fetch; const requests = [];
  t.after(() => { globalThis.fetch = originalFetch; Module._resolveFilename = originalResolve; Module._load = originalLoad; require.extensions['.ts'] = originalTsLoader; });
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/rest/v1/rpc/platform_wallet_is_treasury') return Response.json(false); requests.push({ url, init });
    if (url.pathname === '/auth/v1/user') return Response.json({ id: userId });
    if (url.pathname.includes('/account_settings')) return Response.json([{ product_notifications: true }]);
    if (url.pathname.includes('/user_notifications')) return Response.json([{ id: '44444444-4444-4444-8444-444444444444', title: 'Private', message: 'For you', created_at: '2026-11-01T00:00:00Z', read_at: null }]);
    if (url.pathname.includes('/broadcast_notification_recipients')) return Response.json([{ broadcast_id: broadcastId, read_at: null, broadcast_notifications: { id: broadcastId, title: 'Everyone', message: 'Hello', created_at: '2026-11-02T00:00:00Z' } }]);
    if (url.pathname.endsWith('/rpc/admin_mark_broadcast_notification_read')) return Response.json(true);
    throw new Error(`Unexpected request ${url.pathname}`);
  };
  const headers = { Authorization: 'Bearer user-session-token' };
  const response = await feedGet(new Request('http://localhost/api/notifications', { headers }));
  const feed = await response.json();
  const items = feed.notifications;
  assert.equal(feed.announcements.length, 1, 'ticker data comes from the existing user-scoped broadcast query');
  assert.equal(feed.announcements[0].id, `broadcast:${broadcastId}`);
  assert.equal(items.length, 2);
  assert.equal(items[0].id, `broadcast:${broadcastId}`);
  assert.equal(items[1].id, '44444444-4444-4444-8444-444444444444');

  const marked = await feedPatch(new Request('http://localhost/api/notifications', { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: `broadcast:${broadcastId}` }) }));
  assert.equal((await marked.json()).markedRead, true);
  const rpc = requests.find(({ url }) => url.pathname.endsWith('/rpc/admin_mark_broadcast_notification_read'));
  assert.ok(rpc);
  assert.deepEqual(JSON.parse(String(rpc.init.body)), { p_user_id: userId, p_broadcast_id: broadcastId });
});
