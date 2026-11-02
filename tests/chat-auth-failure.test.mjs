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
  if (specifier === '@google/genai') return { GoogleGenAI: class {} };
  return originalLoad.call(this, specifier, ...args);
};
require.extensions['.ts'] = (module, filename) => {
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  module._compile(compiled.outputText, filename);
};

test('a rejected bad_jwt stops chat before reservation, Gemini, or diamond reward operations', async (t) => {
  const originalFetch = globalThis.fetch; const originalWarn = console.warn;
  const oldEnv = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY, anon: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY };
  process.env.SUPABASE_URL = 'https://auth-project.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://auth-project.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'auth-project-public-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'auth-project-service-key';
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input)); requests.push({ url, init });
    if (url.pathname === '/auth/v1/user') return Response.json({ code: 'bad_jwt' }, { status: 403 });
    throw new Error(`No downstream side effect should execute: ${url.pathname}`);
  };
  console.warn = () => {};
  t.after(() => {
    globalThis.fetch = originalFetch; console.warn = originalWarn;
    for (const [key, value] of Object.entries({ SUPABASE_URL: oldEnv.url, SUPABASE_SERVICE_ROLE_KEY: oldEnv.key, NEXT_PUBLIC_SUPABASE_ANON_KEY: oldEnv.anon })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    Module._resolveFilename = originalResolve; Module._load = originalLoad; require.extensions['.ts'] = originalTsLoader;
    delete require.cache[require.resolve('../src/app/api/chat/route.ts')];
  });
  const { POST } = require('../src/app/api/chat/route.ts');
  const response = await POST(new Request('http://localhost/api/chat', {
    method: 'POST', headers: { Authorization: 'Bearer invalid-user-token', 'Content-Type': 'application/json' }, body: '{}',
  }));
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'SESSION_TOKEN_REJECTED');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url.pathname, '/auth/v1/user');
  assert.equal(new Headers(requests[0].init.headers).get('apikey'), 'auth-project-public-key');
});
