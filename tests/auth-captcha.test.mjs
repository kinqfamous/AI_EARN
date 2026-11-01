import test from 'node:test';
import assert from 'node:assert/strict';
import { loginEmail, registerEmail } from '../src/lib/supabase/auth.ts';

function makeStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

function testSession() {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const accessToken = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: '00000000-0000-4000-8000-000000000001', exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000), role: 'authenticated' })}.signature`;
  return {
    access_token: accessToken, refresh_token: 'test-refresh', expires_in: 3600,
    token_type: 'bearer', user: {
      id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated',
      email: 'person@example.test', app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: {}, created_at: new Date().toISOString(),
    },
  };
}

async function withAuthEnvironment(fetchStub, run) {
  const original = {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    anon: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    publishable: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    fetch: globalThis.fetch,
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
  };
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://captcha-test.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'public-test-key';
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  globalThis.fetch = fetchStub;
  globalThis.localStorage = makeStorage();
  globalThis.sessionStorage = makeStorage();
  try { await run(); }
  finally {
    if (original.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = original.url;
    if (original.anon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = original.anon;
    if (original.publishable === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY; else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = original.publishable;
    globalThis.fetch = original.fetch;
    if (original.localStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = original.localStorage;
    if (original.sessionStorage === undefined) delete globalThis.sessionStorage; else globalThis.sessionStorage = original.sessionStorage;
  }
}

test('password login serializes captchaToken using Supabase Auth wire format', async () => {
  let submitted;
  await withAuthEnvironment(async (_url, init) => {
    submitted = JSON.parse(init.body);
    return Response.json(testSession());
  }, async () => {
    await loginEmail('person@example.test', 'test-password', 'fresh-login-captcha-token');
  });
  assert.deepEqual(submitted.gotrue_meta_security, { captcha_token: 'fresh-login-captcha-token' });
  assert.equal(Object.hasOwn(submitted, 'captcha_token'), false);
});

test('signup serializes captchaToken using Supabase Auth wire format', async () => {
  let submitted;
  await withAuthEnvironment(async (_url, init) => {
    submitted = JSON.parse(init.body);
    return Response.json({ user: { id: 'test-user' } });
  }, async () => {
    await registerEmail('person@example.test', 'test-password', 'test_user', 'fresh-signup-captcha-token', 'https://testing.example.test/auth/callback');
  });
  assert.deepEqual(submitted.gotrue_meta_security, { captcha_token: 'fresh-signup-captcha-token' });
  assert.equal(Object.hasOwn(submitted, 'captcha_token'), false);
});
