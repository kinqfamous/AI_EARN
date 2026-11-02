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

const projectRef = 'aiearntestproject';
const jwt = (payload, header = { alg: 'HS256' }) => `${Buffer.from(JSON.stringify(header)).toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
const auth = require('../src/lib/supabase/server-auth.ts');

test('request correlation ids are accepted only in UUID form', () => {
  assert.equal(auth.requestCorrelationId(new Request('http://localhost/api/chat', { headers: { 'x-correlation-id': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } })), 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.match(auth.requestCorrelationId(new Request('http://localhost/api/chat', { headers: { 'x-correlation-id': 'not-safe' } })), /^[0-9a-f-]{36}$/i);
});

test('route diagnostics name the API endpoint without retaining record ids', () => {
  assert.equal(auth.routeOperation(new Request('https://example.test/api/payments/11111111-1111-4111-8111-111111111111/check')),
    'api:/api/payments/:id/check');
});

test('user validation uses the public API key and preserves the bearer user token', async (t) => {
  const env = { ...process.env };
  const originalFetch = globalThis.fetch;
  t.after(() => { process.env = env; globalThis.fetch = originalFetch; Module._resolveFilename = originalResolve; Module._load = originalLoad; require.extensions['.ts'] = originalTsLoader; });
  process.env.SUPABASE_URL = `https://${projectRef}.supabase.co`;
  process.env.NEXT_PUBLIC_SUPABASE_URL = `https://${projectRef}.supabase.co`;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = jwt({ role: 'anon', ref: projectRef });
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = '';
  process.env.SUPABASE_SERVICE_ROLE_KEY = jwt({ role: 'service_role', ref: projectRef });
  const userToken = jwt({ role: 'authenticated', iss: `https://${projectRef}.supabase.co/auth/v1` }, { alg: 'ES256', kid: 'redacted-test-key-id' });
  let request;
  globalThis.fetch = async (input, init) => { request = { url: String(input), headers: new Headers(init.headers) }; return Response.json({ id: 'user-123' }); };
  const result = await auth.verifySupabaseAccessToken(`https://${projectRef}.supabase.co`, userToken, 'correlation-test-id', 'unit_test');
  assert.equal(result.ok, true);
  assert.equal(request.url, `https://${projectRef}.supabase.co/auth/v1/user`);
  assert.equal(request.headers.get('apikey'), process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  assert.equal(request.headers.get('authorization'), `Bearer ${userToken}`);
  assert.notEqual(request.headers.get('apikey'), process.env.SUPABASE_SERVICE_ROLE_KEY);
});

test('a configured browser/server project mismatch fails closed without sending a token', async (t) => {
  const env = { ...process.env };
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const logs = [];
  t.after(() => { process.env = env; globalThis.fetch = originalFetch; console.warn = originalWarn; Module._resolveFilename = originalResolve; Module._load = originalLoad; require.extensions['.ts'] = originalTsLoader; });
  process.env.SUPABASE_URL = `https://${projectRef}.supabase.co`;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://differentproject.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = jwt({ role: 'anon', ref: projectRef });
  let fetchCalled = false;
  globalThis.fetch = async () => { fetchCalled = true; throw new Error('must not call Auth for mismatched project'); };
  console.warn = (...args) => logs.push(args);
  const rawToken = jwt({ role: 'authenticated', iss: `https://${projectRef}.supabase.co/auth/v1` }, { alg: 'ES256' });
  const result = await auth.verifySupabaseAccessToken(`https://${projectRef}.supabase.co`, rawToken, 'corr-12345678-1234-1234-1234-123456789012', 'unit_test');
  assert.equal(result.ok, false);
  assert.equal(result.authCode, 'SERVER_BROWSER_PROJECT_MISMATCH');
  assert.equal(fetchCalled, false);
  const diagnostic = JSON.stringify(logs);
  assert.match(diagnostic, /corr-12345678/);
  assert.match(diagnostic, /SERVER_BROWSER_PROJECT_MISMATCH/);
  assert.doesNotMatch(diagnostic, new RegExp(rawToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('a user JWT issued for another Supabase project fails closed before Auth validation', async (t) => {
  const env = { ...process.env };
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const logs = [];
  t.after(() => { process.env = env; globalThis.fetch = originalFetch; console.warn = originalWarn; Module._resolveFilename = originalResolve; Module._load = originalLoad; require.extensions['.ts'] = originalTsLoader; });
  process.env.SUPABASE_URL = `https://${projectRef}.supabase.co`;
  process.env.NEXT_PUBLIC_SUPABASE_URL = `https://${projectRef}.supabase.co`;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = jwt({ role: 'anon', ref: projectRef });
  let fetchCalled = false;
  globalThis.fetch = async () => { fetchCalled = true; throw new Error('must not call Auth for mismatched token project'); };
  console.warn = (...args) => logs.push(args);
  const token = jwt({ role: 'authenticated', ref: 'otherproject', iss: 'https://otherproject.supabase.co/auth/v1', session_id: 'sensitive-session-id' }, { alg: 'ES256', kid: 'test-kid' });
  const result = await auth.verifySupabaseAccessToken(`https://${projectRef}.supabase.co`, token, 'corr-project-mismatch', 'unit_test');
  assert.equal(result.authCode, 'TOKEN_PROJECT_MISMATCH');
  assert.equal(fetchCalled, false);
  const diagnostic = JSON.stringify(logs);
  assert.match(diagnostic, /sessionFingerprint/);
  assert.doesNotMatch(diagnostic, /sensitive-session-id/);
});

test('bad_jwt diagnostics include only safe metadata and a correlation id', async (t) => {
  const env = { ...process.env };
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const logs = [];
  t.after(() => { process.env = env; globalThis.fetch = originalFetch; console.warn = originalWarn; Module._resolveFilename = originalResolve; Module._load = originalLoad; require.extensions['.ts'] = originalTsLoader; });
  process.env.SUPABASE_URL = `https://${projectRef}.supabase.co`;
  process.env.NEXT_PUBLIC_SUPABASE_URL = `https://${projectRef}.supabase.co`;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = jwt({ role: 'anon', ref: projectRef });
  process.env.SUPABASE_SERVICE_ROLE_KEY = jwt({ role: 'service_role', ref: projectRef });
  const rawToken = jwt({ role: 'authenticated', iss: `https://${projectRef}.supabase.co/auth/v1`, session_id: 'session-id-test' }, { alg: 'ES256', kid: 'redacted-test-key-id' });
  globalThis.fetch = async () => Response.json({ code: 'bad_jwt', msg: 'invalid JWT' }, { status: 403 });
  console.warn = (...args) => logs.push(args);
  const result = await auth.verifySupabaseAccessToken(`https://${projectRef}.supabase.co`, rawToken, 'corr-98765432-1234-1234-1234-123456789012', 'unit_test');
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
  assert.equal(result.authCode, 'bad_jwt');
  const diagnostic = JSON.stringify(logs);
  assert.match(diagnostic, /ES256/);
  assert.match(diagnostic, /redacted-test-key-id/);
  assert.match(diagnostic, /corr-98765432/);
  assert.match(diagnostic, /sessionFingerprint/);
  assert.doesNotMatch(diagnostic, /session-id-test/);
  assert.doesNotMatch(diagnostic, /signature|rawToken|authenticated.*eyJ/);
  assert.doesNotMatch(diagnostic, new RegExp(rawToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('simultaneous user validations remain isolated per bearer token', async (t) => {
  const env = { ...process.env };
  const originalFetch = globalThis.fetch;
  t.after(() => { process.env = env; globalThis.fetch = originalFetch; Module._resolveFilename = originalResolve; Module._load = originalLoad; require.extensions['.ts'] = originalTsLoader; });
  process.env.SUPABASE_URL = `https://${projectRef}.supabase.co`;
  process.env.NEXT_PUBLIC_SUPABASE_URL = `https://${projectRef}.supabase.co`;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'public-test-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-test-key';
  globalThis.fetch = async (_input, init) => {
    const token = new Headers(init.headers).get('authorization').slice('Bearer '.length);
    await new Promise((resolve) => setTimeout(resolve, token.endsWith('A') ? 5 : 0));
    return Response.json({ id: token.endsWith('A') ? 'user-A' : 'user-B' });
  };
  const [first, second] = await Promise.all([
    auth.verifySupabaseAccessToken(`https://${projectRef}.supabase.co`, 'opaque-token-A', 'corr-user-a', 'parallel_test'),
    auth.verifySupabaseAccessToken(`https://${projectRef}.supabase.co`, 'opaque-token-B', 'corr-user-b', 'parallel_test'),
  ]);
  assert.equal(first.user.id, 'user-A');
  assert.equal(second.user.id, 'user-B');
});
