import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { networkEvidenceHeader, publicNetworkAddress, signNetworkEvidence, verifiedNetworkEvidence } from '../src/lib/fraud/network.ts';

const key = '1234abcd'.repeat(8);
const ip = '1.2.3.4';
const auth = 'Bearer verified-fixture';
const url = 'https://local.invalid/api/activity/heartbeat';
const userId = '11111111-1111-4111-8111-111111111111';

test('IP identifiers normalize exact IPv4, mapped IPv4 and IPv6 without grouping provider prefixes', () => {
  assert.equal(publicNetworkAddress(ip), ip);
  assert.equal(publicNetworkAddress('::ffff:1.2.3.4'), ip);
  assert.equal(publicNetworkAddress('::FFFF:0102:0304'), ip);
  assert.equal(publicNetworkAddress('2606:4700:0000:0000:0000:0000:0000:1111'), '2606:4700::1111');
  assert.equal(publicNetworkAddress('2606:4700:0:1:2:3:4:5'), '2606:4700:0:1:2:3:4:5');
  assert.notEqual(signNetworkEvidence(key, ip, auth, 1), signNetworkEvidence(key, '1.2.3.5', auth, 1));
  assert.equal(publicNetworkAddress('::ffff:1.2.3.4', '1.2.3.0/24'), null);
  assert.equal(publicNetworkAddress('2606:4700::1111', '2606:4700::/32'), null);
  assert.equal(publicNetworkAddress(ip, 'bad configuration'), null);
  for (const value of ['127.0.0.1', '100.64.0.1', '10.0.0.1', '192.0.2.1', '2001:db8::1', 'fe80::1', '::', '::1', 'unknown', '1.2.3.4, 9.8.7.6', '01.2.3.4']) {
    assert.equal(publicNetworkAddress(value), null, value);
  }
});

test('Netlify deploy registers the trusted fraud-network edge function on the heartbeat route', () => {
  const config = readFileSync('netlify.toml', 'utf8');
  assert.match(config, /\[\[edge_functions\]\][\s\S]*?function\s*=\s*"fraud-network"[\s\S]*?path\s*=\s*"\/api\/activity\/heartbeat"/);
  assert.match(readFileSync('netlify/edge-functions/fraud-network.ts', 'utf8'), /context\.ip/);
});

test('network observation requires recent edge attestation bound to the exact authorization header', () => {
  const now = Date.now();
  const signed = signNetworkEvidence(key, ip, auth, now);
  const req = (evidence, authorization = auth, target = url) => new Request(target, {
    method: 'POST', headers: { [networkEvidenceHeader]: evidence, Authorization: authorization, 'X-Forwarded-For': ip, 'X-Nf-Client-Connection-Ip': ip },
  });
  assert.match(verifiedNetworkEvidence(req(signed), key, now), /^[a-f0-9]{64}$/);
  assert.equal(verifiedNetworkEvidence(req(signed), key, now + 61_000), null);
  assert.equal(verifiedNetworkEvidence(req(signed, 'Bearer someone-else'), key, now), null);
  assert.equal(verifiedNetworkEvidence(req(signed, auth, 'https://local.invalid/api/chat'), key, now), null);
  for (const evidence of ['', ip, signed.replace(/.$/, signed.endsWith('0') ? '1' : '0'), `${signed}, ${signed}`]) {
    assert.equal(verifiedNetworkEvidence(req(evidence), key, now), null);
  }
});

test('Netlify context drives verified heartbeat monitoring and database failure preserves valid activity', async t => {
  const require = createRequire(import.meta.url);
  const resolve = Module._resolveFilename, load = Module._load, tsLoader = require.extensions['.ts'];
  const oldEnv = { ...process.env }, oldNetlify = globalThis.Netlify;
  const symbol = Symbol.for('@next/request-context'), oldRuntime = globalThis[symbol];
  const settings = { FRAUD_MONITORING_ENABLED: 'true', FRAUD_NETWORK_HMAC_KEY: key };
  Object.assign(process.env, settings);
  globalThis.Netlify = { env: { get: name => settings[name] } };
  const recorded = [];
  let outage = false, background;
  const oldWarn = console.warn;
  console.warn = () => {};
  Module._resolveFilename = function (specifier, ...args) {
    return resolve.call(this, specifier.startsWith('@/') ? path.resolve('src', specifier.slice(2)) + '.ts' : specifier, ...args);
  };
  Module._load = function (specifier, ...args) {
    if (specifier === 'server-only') return {};
    if (specifier === '@/lib/admin/auth') return {
      getVerifiedSession: async request => request.headers.get('authorization') === auth ? { userId } : null,
      noStoreHeaders: () => ({}),
      adminRpc: async (name, payload) => recorded.push({ name, payload }),
      adminDb: async (name, init) => {
        recorded.push({ name, payload: JSON.parse(init.body) });
        if (outage) throw new Error('Database outage');

      },
    };
    return load.call(this, specifier, ...args);
  };
  require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, filename);
  t.after(() => {
    Module._resolveFilename = resolve; Module._load = load; require.extensions['.ts'] = tsLoader;
    process.env = oldEnv; globalThis.Netlify = oldNetlify; globalThis[symbol] = oldRuntime; console.warn = oldWarn;
  });
  const heartbeat = require('../src/app/api/activity/heartbeat/route.ts').POST;
  const edge = require('../netlify/edge-functions/fraud-network.ts').default;
  const req = (authorization = auth) => new Request(url, { method: 'POST', headers: {
    Authorization: authorization, [networkEvidenceHeader]: 'untrusted', 'X-Forwarded-For': '4.3.2.1', 'X-Nf-Client-Connection-Ip': '4.3.2.1',
  }, body: JSON.stringify({ userId: 'somebody-else' }) });
  assert.equal((await heartbeat(req('wrong'))).status, 401);
  assert.equal(recorded.length, 0);
  assert.equal((await heartbeat(req())).status, 204);
  assert.equal(recorded.find(row => row.name === 'rpc/fraud_process_activity').payload.p_network_key, null);
  recorded.length = 0;
  globalThis[symbol] = { get: () => ({ waitUntil(work) { background = work; } }) };
  const result = await edge(req(), { ip, next: heartbeat });
  await background;
  assert.equal(result.status, 204);
  assert.equal(result.headers.has(networkEvidenceHeader), false);
  const trusted = recorded.find(row => row.name === 'rpc/fraud_process_activity').payload;
  assert.deepEqual(trusted, { p_user_id: userId, p_network_key: signNetworkEvidence(key, ip, auth).split('.')[1], p_window_hours: 168 });
  assert.equal(recorded.filter(row => row.name.startsWith('rpc/fraud_')).length, 1);
  settings.FRAUD_NETWORK_EXCLUDED_CIDRS = '1.2.3.0/24';
  recorded.length = 0;
  outage = true;
  assert.equal((await edge(req(), { ip, next: heartbeat })).status, 204);
  await background;
  assert.equal(recorded.find(row => row.name === 'rpc/fraud_process_activity').payload.p_network_key, null);
});
