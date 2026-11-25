import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import ts from 'typescript';
import { emptyProfile } from '../src/lib/careers/schema.ts';

const require = createRequire(import.meta.url);
const user = randomUUID();
const operation = randomUUID();
const lease = randomUUID();
const profile = { ...emptyProfile(), country: 'NG', title: 'Software Developer' };
const config = {
  state: 'live', revision: 1, registration_fee: 10, cv_fee: 10, scan_fee: 10,
  limits: [5, 10, 10, 20, 20, 20], jooble_enabled: true, himalayas_enabled: true,
  daily_provider_budget: 100, request_timeout_ms: 4500, pdf_bytes: 5242880, pdf_pages: 10,
};

test('Careers enables and runs both keyed providers through the paid scan lifecycle', async (t) => {
  const load = Module._load;
  const resolve = Module._resolveFilename;
  const loader = require.extensions['.ts'];
  const env = { ...process.env };
  t.after(() => {
    Module._load = load;
    Module._resolveFilename = resolve;
    if (loader) require.extensions['.ts'] = loader;
    else delete require.extensions['.ts'];
    for (const key of ['JOOBLE_NG_API_KEY', 'HIMALAYAS_API_KEY']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  });
  process.env.JOOBLE_NG_API_KEY = 'jooble-fixture-key';
  process.env.HIMALAYAS_API_KEY = 'himalayas-fixture-key';

  const calls = [];
  const providers = { jooble: false, himalayas: false };
  let isTrustedOrigin = true;
  let deploymentEnabled = true;
  let state = 'live';
  let aal2 = true;
  let signedIn = true;
  let quotaAllowed = true;
  let adminError = null;
  let persistedSettings = { ...config };
  const stubs = {
    'server-only': {},
    'next/cache': { revalidateTag() {} },
    '@/lib/admin/auth': {
      adminDbConfig: () => ({ url: 'https://careers-fixture.supabase.co', key: 'fixture-only', configured: true }),
      getManagementContext: async () => ({ userId: user, role: 'super_admin', aal2 }),
      isSuperAdmin: (context) => context?.role === 'super_admin',
      noStoreHeaders: () => ({ 'Cache-Control': 'no-store' }),
      adminRpc: async (name, args) => {
        calls.push({ name, args });
        if (name === 'careers_admin') {
          if (adminError) throw adminError;
          if (args.p_config) Object.assign(providers, {
            jooble: args.p_config.jooble_enabled, himalayas: args.p_config.himalayas_enabled,
          });
          if (args.p_config) persistedSettings = { ...args.p_config, revision: args.p_config.revision + 1 };
          return { settings: persistedSettings, stats: { state: persistedSettings.state, registrations: 0 }, operations: [], providers: [], reviews: [] };
        }
        if (name === 'careers_begin') return { id: operation, state: 'reserved', lease };
        if (name === 'careers_provider_request') return { allowed: quotaAllowed };
        if (name === 'careers_finish') return { id: operation, state: args.p_failed ? 'failed' : 'completed' };
        throw new Error('Unexpected RPC');
      },
    },
    '@/lib/public-api': { requireUser: async () => signedIn ? user : null },
    '@/lib/security/request-origin': { isAllowedMutationOrigin: () => isTrustedOrigin },
    '@/lib/supabase/server-auth': { requestCorrelationId: () => '11111111-1111-4111-8111-111111111111' },
    '@/lib/careers/ai': {},
    '@/lib/careers/server': {
      careersRead: async (_id, section) => ({ state, providers, requestTimeout: 4500,
        data: section === 'operation' ? null : profile }),
      operationsEnabled: () => deploymentEnabled,
      stagingAccess: () => false,
      requireCareerProfile: (data) => data,
    },
  };
  const root = path.resolve(import.meta.dirname, '../src');
  Module._resolveFilename = function (id, ...args) {
    return resolve.call(this, id.startsWith('@/') ? path.join(root, id.slice(2)) + '.ts' : id, ...args);
  };
  Module._load = function (id, ...args) {
    return Object.hasOwn(stubs, id) ? stubs[id] : load.call(this, id, ...args);
  };
  require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, filename);
  const admin = require('../src/app/api/admin/careers/route.ts');
  const careers = require('../src/app/api/careers/route.ts');

  const fetches = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    fetches.push(url.hostname);
    if (url.hostname === 'ng.jooble.org') {
      assert.equal(url.pathname, '/api/jooble-fixture-key');
      assert.equal(init.method, 'POST');
      return Response.json({ jobs: [{
        id: 5, title: 'Software developer', company: 'Example', location: 'Lagos',
        snippet: 'On-site role', link: 'https://ng.jooble.org/jdp/5', type: 'Full-time',
      }] });
    }
    assert.equal(url.href, 'https://himalayas.app/jobs/api/search?q=software+developer&country=NG');
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer himalayas-fixture-key');
    return Response.json({ jobs: [{
      guid: 'fixture', title: 'Software Developer', companyName: 'Remote Co', locationRestrictions: ['Nigeria'],
      applicationLink: 'https://himalayas.app/companies/remote/jobs/developer',
    }] });
  });
  const request = (route, payload) => new Request('https://aiearn.chat/api/' + route, payload === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const save = () => admin.POST(request('admin/careers', { settings: config, reason: 'Enable Careers providers' }));
  const scan = () => careers.POST(request('careers', {
    action: 'scan', id: operation, fee: 10,
    preferences: { ...profile.preferences, arrangements: ['on-site', 'remote'] },
  }));

  aal2 = false;
  assert.equal((await save()).status, 403);
  aal2 = true;
  const settings = await save();
  assert.equal(settings.status, 200);
  const saved = await settings.json();
  assert.deepEqual(saved.configuration, {
    jooble: { configured: true }, himalayas: { configured: true },
  });
  assert.equal(saved.settings.state, 'live');
  assert.equal(saved.settings.revision, 2);
  assert.ok(calls.some(({ name, args }) => name === 'careers_admin' && args.p_config.jooble_enabled && args.p_config.himalayas_enabled));
  const refreshed = await admin.GET(request('admin/careers'));
  assert.equal(refreshed.status, 200);
  assert.equal((await refreshed.json()).settings.state, 'live');

  const databaseFailure = Object.assign(new Error('internal database detail must not be returned'), { status: 404, databaseCode: 'PGRST202' });
  adminError = databaseFailure;
  const oldError = console.error;
  console.error = () => {};
  try {
    const failure = await admin.GET(request('admin/careers'));
    assert.equal(failure.status, 503);
    const body = await failure.json();
    assert.equal(body.code, 'CAREERS_ADMIN_RPC_UNAVAILABLE');
    assert.equal(body.requestId, '11111111-1111-4111-8111-111111111111');
    assert.doesNotMatch(JSON.stringify(body), /internal database detail/);
  } finally { console.error = oldError; adminError = null; }

  const available = await careers.GET(request('careers'));
  assert.deepEqual((await available.json()).providers, { jooble: true, himalayas: true });
  assert.equal((await scan()).status, 200);
  assert.deepEqual(fetches.sort(), ['himalayas.app', 'ng.jooble.org']);
  assert.equal(calls.find(x => x.name === 'careers_begin').args.p_fee, 10);
  const completion = calls.find(x => x.name === 'careers_finish').args;
  assert.equal(completion.p_lease, lease);
  assert.equal(completion.p_failed, false);
  assert.equal(completion.p_partial, false);
  assert.equal(completion.p_payload.length, 2);
  assert.equal(calls.find(x => x.args.p_provider === 'jooble' && x.args.p_store).args.p_cache_seconds, 0);
  assert.equal(calls.find(x => x.args.p_provider === 'himalayas' && x.args.p_store).args.p_cache_seconds, 600);

  quotaAllowed = false;
  assert.equal((await (await scan()).json()).state, 'failed');
  assert.equal(calls.at(-1).args.p_failed, true);
  assert.equal(fetches.length, 2);

  delete process.env.JOOBLE_NG_API_KEY;
  providers.himalayas = false;
  assert.deepEqual((await (await careers.GET(request('careers'))).json()).providers, { jooble: false, himalayas: false });
  const before = calls.length;
  const unavailable = await scan();
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).code, 'CAREERS_PROVIDERS_UNAVAILABLE');
  assert.equal(calls.length, before);
  isTrustedOrigin = false;
  assert.equal((await scan()).status, 403);
  isTrustedOrigin = true;
  signedIn = false;
  assert.equal((await scan()).status, 401);
  signedIn = true;
  for (const value of ['maintenance', 'coming_soon']) {
    state = value;
    assert.equal((await (await scan()).json()).code, 'CAREERS_UNAVAILABLE');
  }
  state = 'live';
  deploymentEnabled = false;
  assert.equal((await (await scan()).json()).code, 'CAREERS_UNAVAILABLE');
  assert.equal(calls.length, before);
});
