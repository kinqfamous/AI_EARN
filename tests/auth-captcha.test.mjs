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
    await registerEmail('person@example.test', 'test-password', 'test_user', 'fresh-signup-captcha-token', 'https://testing--aiearnchat.netlify.app/auth/callback');
  });
  assert.deepEqual(submitted.gotrue_meta_security, { captcha_token: 'fresh-signup-captcha-token' });
  assert.equal(Object.hasOwn(submitted, 'captcha_token'), false);
});

test('password reset requires a token and serializes a fresh token on each deliberate retry', async () => {
  const { requestPasswordReset } = await import('../src/lib/supabase/auth.ts');
  const originalWindow = globalThis.window;
  globalThis.window = { location: { origin: 'https://testing.example.test' } };
  const requests = [];
  let failure = true;
  try {
    await withAuthEnvironment(async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(init.body) });
      return failure
        ? Response.json({ code: 'captcha_failed', msg: 'captcha verification process failed' }, { status: 400, headers: { 'x-supabase-api-version': '2024-01-01' } })
        : Response.json({});
    }, async () => {
      await assert.rejects(requestPasswordReset('person@example.test', ''), /Complete the security check/);
      await assert.rejects(requestPasswordReset('person@example.test', '   '), /Complete the security check/);
      assert.equal(requests.length, 0);
      await assert.rejects(requestPasswordReset('person@example.test', 'rejected-reset-token'), /fresh Turnstile challenge/);
      assert.equal(requests.length, 1, 'CAPTCHA errors do not trigger an automatic token replay');
      failure = false;
      await requestPasswordReset('person@example.test', 'fresh-reset-token');
      assert.equal(requests.length, 2);
      assert.deepEqual(requests.map(r => r.body.gotrue_meta_security), [
        { captcha_token: 'rejected-reset-token' }, { captcha_token: 'fresh-reset-token' },
      ]);
      assert.match(requests[1].url, /\/auth\/v1\/recover\?/);
      const redirect = new URL(new URL(requests[1].url).searchParams.get('redirect_to'));
      assert.equal(redirect.origin, 'https://testing.example.test');
      assert.equal(redirect.pathname, '/auth/callback');
      assert.equal(redirect.searchParams.get('next'), '/reset-password');
      assert.equal(requests[1].body.code_challenge_method, 's256');
      assert.ok(requests[1].body.code_challenge, 'recovery uses SDK-managed PKCE');
      assert.equal(Object.hasOwn(requests[1].body, 'captcha_token'), false);
    });
  } finally {
    if (originalWindow === undefined) delete globalThis.window; else globalThis.window = originalWindow;
  }
});

test('recovery reports network, rate-limit and delivery errors safely without leaking provider messages', async () => {
  const { requestPasswordReset } = await import('../src/lib/supabase/auth.ts');
  const originalWindow = globalThis.window;
  globalThis.window = { location: { origin: 'https://testing.example.test' } };
  let response;
  try {
    await withAuthEnvironment(async () => response, async () => {
      for (const [code, status, expected] of [
        ['over_email_send_rate_limit', 429, /Password reset email delivery is temporarily rate-limited/],
        ['over_request_rate_limit', 429, /Too many password reset requests from this network/],
        ['unknown_limit', 429, /Too many password reset requests/],
        ['unexpected_failure', 500, /Password reset is temporarily unavailable/],
        ['email_send_failed', 422, /email delivery is temporarily unavailable/],
        ['user_not_found', 400, /reset request could not be completed/],
        ['email_not_confirmed', 400, /reset request could not be completed/],
        ['unknown', 400, /request could not be completed/],
      ]) {
        response = Response.json({ code, msg: 'PRIVATE PROVIDER DETAILS' }, { status, headers: { 'x-supabase-api-version': '2024-01-01' } });
        await assert.rejects(requestPasswordReset('person@example.test', 'fresh-token'), error => {
          assert.match(error.message, expected);
          assert.doesNotMatch(error.message, /PRIVATE|user_not_found|email_not_confirmed/);
          return true;
        });
      }
      globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
      await assert.rejects(requestPasswordReset('person@example.test', 'network-token'), /Check your connection/);
    });
  } finally {
    if (originalWindow === undefined) delete globalThis.window; else globalThis.window = originalWindow;
  }
});

test('a recovery callback without this browser’s PKCE verifier requires a new link', async () => {
  const { exchangeCallbackCode } = await import('../src/lib/supabase/auth.ts');
  let requests = 0;
  await withAuthEnvironment(async () => { requests++; throw new Error('must not contact Auth without verifier'); }, async () => {
    await assert.rejects(exchangeCallbackCode('isolated-code-without-verifier'), /Request a new link in this browser/);
    assert.equal(requests, 0);
  });
});
