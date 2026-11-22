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
let managementContext = null;
Module._resolveFilename = function (specifier, ...args) {
  return originalResolve.call(this, specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.ts' : specifier, ...args);
};
Module._load = function (specifier, ...args) {
  if (specifier === 'server-only') return {};
  if (specifier === '@/lib/admin/auth') return {
    getManagementContext: async () => managementContext,
    isSuperAdmin: context => context?.role === 'super_admin',
    noStoreHeaders: () => ({ 'Cache-Control': 'no-store' }),
  };
  return originalLoad.call(this, specifier, ...args);
};
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);

const indexnow = require('../src/lib/indexnow.ts');
const key = indexnow.INDEXNOW_KEY;

test('local Netlify IndexNow plugin includes its required manifest', () => {
  const manifest = readFileSync(path.join(root, 'netlify/plugins/indexnow/manifest.yml'), 'utf8');
  assert.match(manifest, /^name:\s+aiearn-indexnow-deploy-notifier\s*$/m);
});

test('IndexNow validates canonical public URLs only', () => {
  for (const allowed of ['/', '/roadmap']) {
    assert.equal(indexnow.canonicalPublicIndexNowUrl(allowed), `https://aiearn.chat${allowed}`);
  }
  assert.equal(indexnow.canonicalPublicIndexNowUrl('/docs/diamond-rewards'), null, 'documentation is not eligible until explicitly listed as public');
  assert.equal(indexnow.canonicalPublicIndexNowUrl('/docs/diamond-rewards', ['/docs/diamond-rewards']), 'https://aiearn.chat/docs/diamond-rewards');
  for (const rejected of ['/api/foo', '/login', '/register', '/dashboard', '/admin', '/withdraw', '/earn-more/game', '//evil.test/x', 'https://evil.test/', 'https://aiearn.chat/roadmap', '/roadmap?x=1', '/docs/%2fadmin', '/docs/-bad']) {
    assert.equal(indexnow.canonicalPublicIndexNowUrl(rejected), null, rejected);
  }
});

test('IndexNow sends an allowlisted batch and deduplicates the same publishing event', async () => {
  indexnow.resetIndexNowStateForTests();
  const requests = [];
  const fetcher = async (url, init) => {
    requests.push({ url, init });
    return new Response(null, { status: 202 });
  };
  const first = await indexnow.submitIndexNow({ paths: ['/', '/roadmap', '/admin', '/', 'https://bad.test'], eventId: 'deploy-test-0001', fetcher, now: () => 1000, log: () => {} });
  assert.equal(first.submitted.length, 2);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.indexnow.org/indexnow');
  const payload = JSON.parse(requests[0].init.body);
  assert.equal(payload.host, 'aiearn.chat');
  assert.equal(payload.key, key);
  assert.equal(payload.keyLocation, `https://aiearn.chat${indexnow.INDEXNOW_KEY_PATH}`);
  assert.deepEqual(payload.urlList, ['https://aiearn.chat/', 'https://aiearn.chat/roadmap']);
  const duplicate = await indexnow.submitIndexNow({ paths: ['/', '/roadmap'], eventId: 'deploy-test-0001', fetcher, now: () => 1100, log: () => {} });
  assert.equal(duplicate.submitted.length, 0);
  assert.equal(requests.length, 1);
});

test('IndexNow retries bounded upstream errors and returns failures without throwing', async () => {
  indexnow.resetIndexNowStateForTests();
  let calls = 0;
  const retry = await indexnow.submitIndexNow({ paths: ['/'], eventId: 'retry-test-0001', fetcher: async () => (++calls === 1 ? new Response(null, { status: 503 }) : new Response(null, { status: 200 })), now: () => 1000, log: () => {} });
  assert.equal(calls, 2);
  assert.deepEqual(retry.submitted, ['/']);

  indexnow.resetIndexNowStateForTests();
  calls = 0;
  const failure = await indexnow.submitIndexNow({ paths: ['/roadmap'], eventId: 'failure-test-001', fetcher: async () => { calls++; return new Response(null, { status: 503 }); }, now: () => 1000, log: () => {} });
  assert.equal(calls, 2);
  assert.deepEqual(failure.submitted, []);
  assert.deepEqual(failure.skipped, ['/roadmap']);
});

test('IndexNow applies a bounded per-instance request rate limit', async () => {
  indexnow.resetIndexNowStateForTests();
  let calls = 0;
  const fetcher = async () => { calls++; return new Response(null, { status: 202 }); };
  for (let i = 0; i < 9; i++) {
    await indexnow.submitIndexNow({ paths: ['/'], eventId: `rate-test-${String(i).padStart(4, '0')}`, fetcher, now: () => 1000, log: () => {} });
  }
  assert.equal(calls, 8);
  indexnow.resetIndexNowStateForTests();
});

test('initial submission endpoint requires primary admin MFA and only exposes the fixed seed action', async () => {
  const api = require('../src/app/api/admin/indexnow/route.ts');
  const originalSubmit = indexnow.submitIndexNow;
  const calls = [];
  indexnow.submitIndexNow = async options => { calls.push(options); return { submitted: ['/', '/roadmap'], skipped: [], status: 202 }; };
  const originalDeployToken = process.env.INDEXNOW_DEPLOY_TOKEN;
  delete process.env.INDEXNOW_DEPLOY_TOKEN;
  try {
    managementContext = null;
    const anonymous = await api.POST(new Request('https://aiearn.chat/api/admin/indexnow', { method: 'POST', body: JSON.stringify({ action: 'submit_existing_public_urls', confirm: true }) }));
    assert.equal(anonymous.status, 403);
    assert.equal(calls.length, 0);

    managementContext = { role: 'super_admin', aal2: false };
    const noMfa = await api.POST(new Request('https://aiearn.chat/api/admin/indexnow', { method: 'POST', body: JSON.stringify({ action: 'submit_existing_public_urls', confirm: true }) }));
    assert.equal(noMfa.status, 403);
    assert.equal(calls.length, 0);

    managementContext = { role: 'super_admin', aal2: true };
    const seeded = await api.POST(new Request('https://aiearn.chat/api/admin/indexnow', { method: 'POST', body: JSON.stringify({ action: 'submit_existing_public_urls', confirm: true }) }));
    assert.equal(seeded.status, 200);
    assert.deepEqual(calls[0].paths, ['/', '/roadmap']);

    const arbitrary = await api.POST(new Request('https://aiearn.chat/api/admin/indexnow', { method: 'POST', body: JSON.stringify({ action: 'submit_existing_public_urls', confirm: true, paths: ['/admin'] }) }));
    assert.equal(arbitrary.status, 400);
  } finally {
    indexnow.submitIndexNow = originalSubmit;
    managementContext = null;
    if (originalDeployToken === undefined) delete process.env.INDEXNOW_DEPLOY_TOKEN;
    else process.env.INDEXNOW_DEPLOY_TOKEN = originalDeployToken;
  }
});

test('verification key is a root UTF-8 text asset and Netlify serves it directly', () => {
  const contents = readFileSync(path.join(root, 'public', `${key}.txt`), 'utf8');
  assert.equal(contents.trim(), key);
  assert.match(readFileSync(path.join(root, 'netlify.toml'), 'utf8'), new RegExp(`for = "/${key}\\.txt"`));
});

test.after(() => {
  Module._resolveFilename = originalResolve;
  Module._load = originalLoad;
  require.extensions['.ts'] = originalTsLoader;
});
