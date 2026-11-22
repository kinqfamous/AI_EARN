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
  return originalResolve.call(this, typeof specifier === 'string' && specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.ts' : specifier, ...args);
};
Module._load = function (specifier, ...args) { return specifier === 'server-only' ? {} : originalLoad.call(this, specifier, ...args); };
require.extensions['.ts'] = (module, filename) => {
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  module._compile(compiled.outputText, filename);
};
process.env.SUPABASE_URL = 'http://local-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-test-service-key';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'local-test-anon-key';
process.env.AI_EARN_ADMIN_EMAIL = 'admin@example.test';
const feedback = require('../src/app/api/feedback/route.ts');
const adminFeedback = require('../src/app/api/admin/feedback/route.ts');
const userId = '11111111-1111-4111-8111-111111111111';
const jwt = () => `header.${Buffer.from(JSON.stringify({ aal: 'aal1', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.signature`;
const request = (path, { method = 'GET', body, token = true } = {}) => new Request(`http://localhost${path}`, {
  method, headers: { ...(token ? { Authorization: `Bearer ${jwt()}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
});

test('private feedback APIs enforce account and super-admin authorization, validation, idempotency and rate limits', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    Module._resolveFilename = originalResolve;
    Module._load = originalLoad;
    require.extensions['.ts'] = originalTsLoader;
  });
  let role = 'super_admin';
  let submitted = { id: 'feedback-id', createdAt: '2026-11-19T00:00:00Z', status: 'submitted', duplicate: false };
  let rpcCalls = [];
  let historyUserFilter = '';
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const auth = new Headers(init.headers).get('Authorization') || '';
    if (url.pathname === '/auth/v1/user') return Response.json({ id: userId, email: role === 'super_admin' ? 'admin@example.test' : 'user@example.test', email_confirmed_at: '2026-11-01T00:00:00Z' });
    if (url.pathname === '/rest/v1/rpc/platform_wallet_is_treasury') return Response.json(false);
    if (url.pathname === '/rest/v1/admin_staff_roles') return Response.json([{ role }]);
    if (url.pathname === '/rest/v1/rpc/admin_user_is_restricted') return Response.json(false);
    if (url.pathname === '/rest/v1/rpc/submit_private_feedback') {
      assert.equal(auth, 'Bearer local-test-service-key'); rpcCalls.push([url.pathname, JSON.parse(init.body)]);
      if (submitted instanceof Error) return Response.json({ message: submitted.message, code: 'P0001' }, { status: 400 });
      return Response.json(submitted);
    }
    if (url.pathname === '/rest/v1/feedback_submissions') {
      historyUserFilter = url.searchParams.get('user_id') || '';
      assert.match(auth, /^Bearer header\./);
      return Response.json([{ id: 'mine', user_id: userId, description: 'My private text' }]);
    }
    if (url.pathname === '/rest/v1/rpc/admin_feedback_queue' || url.pathname === '/rest/v1/rpc/admin_update_feedback') {
      rpcCalls.push([url.pathname, JSON.parse(init.body)]);
      return Response.json(url.pathname.endsWith('queue') ? { items: [], total: 0 } : { id: 'feedback-id', status: 'resolved' });
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  };

  const anonymous = await feedback.POST(request('/api/feedback', { method: 'POST', token: false, body: {} }));
  assert.equal(anonymous.status, 401);
  const invalid = await feedback.POST(request('/api/feedback', { method: 'POST', body: { requestKey: 'bad', category: 'experience', description: 'x', rating: 8 } }));
  assert.equal(invalid.status, 400);
  for (const body of [
    { requestKey: '11111111-1111-4111-8111-111111111111', category: 'experience', description: 'An enjoyable experience in this application.', rating: 5 },
    { requestKey: '22222222-2222-4222-8222-222222222222', category: 'suggestion', title: null, description: 'Please add keyboard shortcuts.' },
    { requestKey: '33333333-3333-4333-8333-333333333333', category: 'issue', title: 'Chat issue', description: 'The chat page is blank.', affectedArea: 'Chat' },
  ]) {
    const result = await feedback.POST(request('/api/feedback', { method: 'POST', body }));
    assert.equal(result.status, 201);
  }
  assert.equal(rpcCalls.filter(([name]) => name.endsWith('submit_private_feedback')).length, 3);
  submitted = { ...submitted, duplicate: true };
  const duplicate = await feedback.POST(request('/api/feedback', { method: 'POST', body: { requestKey: '44444444-4444-4444-8444-444444444444', category: 'suggestion', description: 'Use a compact layout.' } }));
  assert.equal(duplicate.status, 200);
  submitted = new Error('Feedback rate limit exceeded');
  const limited = await feedback.POST(request('/api/feedback', { method: 'POST', body: { requestKey: '55555555-5555-4555-8555-555555555555', category: 'suggestion', description: 'Add search filters.' } }));
  assert.equal(limited.status, 429);

  const history = await feedback.GET(request('/api/feedback?page=0'));
  assert.equal(history.status, 200);
  assert.equal(historyUserFilter, `eq.${userId}`);
  assert.deepEqual((await history.json()).items.map((item) => item.id), ['mine']);

  role = 'moderator';
  const moderator = await adminFeedback.GET(request('/api/admin/feedback'));
  assert.equal(moderator.status, 403);
  role = 'super_admin';
  const queue = await adminFeedback.GET(request('/api/admin/feedback?category=issue&status=submitted&page=0'));
  assert.equal(queue.status, 200);
  assert.equal(rpcCalls.at(-1)[1].p_actor_id, userId);
  const update = await adminFeedback.POST(request('/api/admin/feedback', { method: 'POST', body: { feedbackId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', status: 'resolved', note: 'Confirmed and fixed.' } }));
  assert.equal(update.status, 200);
  assert.equal(rpcCalls.at(-1)[0], '/rest/v1/rpc/admin_update_feedback');
});
