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
    for (const key of ['JOOBLE_NG_API_KEY', 'HIMALAYAS_API_KEY', 'CAREERS_INVENTORY_DAILY_ENABLED', 'CAREERS_INVENTORY_SCHEDULER_SECRET']) {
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
  let role = 'super_admin';
  let signedIn = true;
  let quotaAllowed = true;
  let adminError = null;
  let claimed = false;
  let persistedSettings = { ...config };
  const stubs = {
    'server-only': {},
    'next/cache': { revalidateTag() {} },
    '@/lib/admin/auth': {
      adminDbConfig: () => ({ url: 'https://careers-fixture.supabase.co', key: 'fixture-only', configured: true }),
      getManagementContext: async () => ({ userId: user, role, aal2 }),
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
        if (name === 'careers_available_jobs') return { enabled: true, jobs: [], remaining: 2 };
        if (name === 'careers_daily_inventory_claim') {
          if (claimed) return { skipped:'already_attempted' };
          claimed=true;
          return { lease, timeout:4500, day:'2026-11-28', providers:['jooble','himalayas'] };
        }
        if (name === 'careers_daily_inventory_result') return null;
        if (name === 'careers_available_refresh') {
          if(args.p_actor===null)return { published:args.p_error?0:args.p_jobs.length };

          return args.p_lease ? { new: args.p_jobs?.length ?? 0 } : { lease, timeout: 4500 };
        }
        if (name === 'careers_begin') return { id: operation, state: 'reserved', lease };
        if (name === 'careers_provider_request') return { allowed: quotaAllowed };
        if (name === 'careers_stock_himalayas') return args.p_jobs.length;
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
  const browsing = require('../src/app/api/careers/available/route.ts');
  const daily = require('../src/app/api/internal/careers-inventory/route.ts');

  const fetches = [];
  let himalayasFailure;
  let dailyMode = false;
  const dailyTerms = [];
  const dailyRemoteTerms = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    fetches.push(url.hostname);
    if (url.hostname === 'ng.jooble.org') {
      assert.equal(url.pathname, '/api/jooble-fixture-key');
      assert.equal(init.method, 'POST');
      if(dailyMode){
        const body=JSON.parse(init.body);
        assert.equal(body.location,'Nigeria');
        assert.equal(body.ResultOnPage,20);
        dailyTerms.push(body.keywords);
        return new Response(`{"jobs":[
          {"id":6396957922987319850,"title":"Sales Representative","location":"Lagos","link":"https://ng.jooble.org/jdp/6396957922987319850"},
          {"id":6396957922987319851,"title":"Logistics Coordinator","location":"Lagos","link":"https://ng.jooble.org/jdp/6396957922987319851"}
        ]}`);
      }
      return Response.json({ jobs: [{
        id: 5, title: 'Software developer', company: 'Example', location: 'Lagos',
        snippet: 'On-site role', link: 'https://ng.jooble.org/jdp/5', type: 'Full-time',
      }] });
    }
    assert.equal(new Headers(init.headers).get('Authorization'), process.env.HIMALAYAS_API_KEY ? 'Bearer himalayas-fixture-key' : null);
    if(dailyMode){
      if(url.pathname==='/jobs/api')return new Response(null,{status:401});
      assert.equal(url.pathname,'/jobs/api/search');
      const term=url.searchParams.get('q');
      dailyRemoteTerms.push(term);
      return Response.json({jobs:[{guid:term,title:term,companyName:'Remote Co',locationRestrictions:[],
        applicationLink:`https://himalayas.app/companies/remote/jobs/${term.replaceAll(' ','-')}`}]});
    }
    assert.equal(url.href,'https://himalayas.app/jobs/api/search?q=software+developer&country=NG');
    if (himalayasFailure) return new Response(null, { status: himalayasFailure });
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
    jooble: { configured: true, keyRequired: true, apiKeyConfigured: true },
    himalayas: { configured: true, keyRequired: false, apiKeyConfigured: true },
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

  adminError = Object.assign(new Error('ON CONFLICT DO UPDATE command cannot affect row a second time'), {
    status: 400, databaseCode: '21000', databaseDetails: 'Key (provider)=(jooble) appears more than once.',
    databaseHint: 'Ensure the input rows are unique before updating.',
  });
  const logged = [];
  console.error = (...args) => logged.push(args);
  try {
    const failure = await save();
    assert.equal(failure.status, 503);
    const body = await failure.json();
    assert.equal(body.code, 'CAREERS_ADMIN_SAVE_FAILED');
    assert.doesNotMatch(JSON.stringify(body), /ON CONFLICT|jooble|unique before updating/);
    assert.equal(logged[0][1].databaseCode, '21000');
    assert.match(logged[0][1].databaseMessage, /cannot affect row a second time/);
    assert.match(logged[0][1].databaseDetails, /provider/);
    assert.match(logged[0][1].databaseHint, /input rows are unique/);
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

  const browse = () => browsing.POST(request('careers/available', {}));
  const readBrowse = () => browsing.GET(request('careers/available'));
  assert.equal((await readBrowse()).status, 405);
  assert.equal((await browse()).status, 200);
  assert.equal(calls.at(-1).args.p_allocate, true);
  assert.equal(calls.at(-1).args.p_user, user);
  assert.deepEqual(Object.keys(calls.at(-1).args).sort(), ['p_allocate','p_testing','p_user']);
  assert.equal(fetches.length, 2, 'free browsing must make no provider or AI calls');
  isTrustedOrigin = false;
  assert.equal((await browse()).status, 403);
  isTrustedOrigin = true;
  signedIn = false;
  assert.equal((await browse()).status, 401);
  signedIn = true;

  const refresh = () => admin.POST(request('admin/careers', {
    refresh: { provider: 'himalayas', country: 'NG', term: 'software developer' },
    reason: 'Refresh fixture inventory',
  }));
  aal2 = false;
  assert.equal((await refresh()).status, 403);
  aal2 = true;
  role = 'moderator';
  assert.equal((await refresh()).status, 403);
  role = 'super_admin';
  delete process.env.HIMALAYAS_API_KEY;
  assert.equal((await refresh()).status, 200);
  assert.equal(fetches.length, 3);
  assert.equal((await (await admin.GET(request('admin/careers'))).json()).configuration.himalayas.configured, true,
    'Himalayas refresh remains available without its optional rate-limit key');
  assert.equal(calls.find(x => x.name === 'careers_available_refresh' && x.args.p_lease).args.p_jobs.length, 1);
  quotaAllowed = false;
  assert.equal((await refresh()).status, 429);
  assert.equal(fetches.length, 3, 'provider quota must block the manual request');

  quotaAllowed = false;
  assert.equal((await (await scan()).json()).state, 'failed');
  assert.equal(calls.at(-1).args.p_failed, true);
  assert.equal(fetches.length, 3);

  delete process.env.JOOBLE_NG_API_KEY;
  providers.himalayas = false;
  assert.deepEqual((await (await careers.GET(request('careers'))).json()).providers, { jooble: false, himalayas: false });
  const before = calls.length;
  const unavailable = await scan();
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).code, 'CAREERS_PROVIDER_KEY_MISSING');
  providers.jooble = false;
  assert.equal((await (await scan()).json()).code, 'CAREERS_PROVIDERS_DISABLED');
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
  assert.equal((await (await scan()).json()).code, 'CAREERS_DEPLOYMENT_DISABLED');
  assert.equal((await (await browse()).json()).code, 'CAREERS_DEPLOYMENT_DISABLED');
  assert.equal(calls.length, before);

  deploymentEnabled = true;
  quotaAllowed = true;
  providers.himalayas = true;
  himalayasFailure = 401;
  const rejected = await refresh();
  assert.equal(rejected.status, 502);
  assert.equal((await rejected.json()).code, 'CAREERS_PROVIDER_AUTH');
  const failedScan = await scan();
  assert.deepEqual(await failedScan.json(), { id: operation, state: 'failed', scanError: 'CAREERS_PROVIDER_AUTH' });
  assert.equal(calls.at(-1).args.p_failed, true);

  process.env.CAREERS_INVENTORY_DAILY_ENABLED='true';
  process.env.JOOBLE_NG_API_KEY = 'jooble-fixture-key';
  process.env.CAREERS_INVENTORY_SCHEDULER_SECRET='synthetic-careers-scheduler-secret';
  const dailyRequest=secret=>new Request('https://aiearn.chat/api/internal/careers-inventory',{
    method:'POST',headers:{'X-Careers-Scheduler-Secret':secret},
  });
  const beforeDaily=calls.length;
  const beforeFetches=fetches.length;
  assert.equal((await daily.POST(dailyRequest('invalid'))).status,401);
  assert.equal(calls.length,beforeDaily);
  dailyMode=true;
  const run=await daily.POST(dailyRequest(process.env.CAREERS_INVENTORY_SCHEDULER_SECRET));
  assert.deepEqual(await run.json(),{day:'2026-11-28',providers:2,published:4,publicationFailures:0});
  assert.equal(fetches.length-beforeFetches,6);
  assert.deepEqual(dailyTerms.sort(),['entry level','logistics','sales representative']);
  assert.deepEqual(dailyRemoteTerms.sort(),['administrative assistant','sales']);
  const joobleBatch=calls.find(({name,args})=>name==='careers_available_refresh'&&args.p_actor===null&&args.p_provider==='jooble');
  assert.deepEqual(joobleBatch.args.p_jobs.map(({job})=>job.id),['6396957922987319850','6396957922987319851']);
  assert.ok(calls.some(({name,args})=>name==='careers_daily_inventory_result'&&
    args.p_provider==='himalayas'&&args.p_error==='CAREERS_PROVIDER_AUTH'));
  const repeat=await daily.POST(dailyRequest(process.env.CAREERS_INVENTORY_SCHEDULER_SECRET));
  assert.deepEqual(await repeat.json(),{skipped:'already_attempted'});
  assert.equal(fetches.length-beforeFetches,6);
});
