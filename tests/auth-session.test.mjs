import test from 'node:test';
import assert from 'node:assert/strict';
import { getAccessToken, getSupabaseBrowserClient, loginEmail, logout, refreshAuthSession, refreshRejectedAccessToken, verifyAuthSession } from '../src/lib/supabase/auth.ts';

function makeStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

function jwt(expiresIn = 3600) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: '00000000-0000-4000-8000-000000000001', exp: Math.floor(Date.now() / 1000) + expiresIn, iat: Math.floor(Date.now() / 1000), role: 'authenticated' })}.signature`;
}

function session(expiresIn = 3600, refreshToken = 'refresh-initial') {
  return {
    access_token: jwt(expiresIn), refresh_token: refreshToken, expires_in: expiresIn,
    token_type: 'bearer', user: {
      id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated',
      email: 'person@example.test', app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: {}, created_at: new Date().toISOString(),
    },
  };
}

test('SDK login persists one session and concurrent refresh requests share the SDK lock', async () => {
  const original = {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    anon: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    fetch: globalThis.fetch,
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
  };
  const local = makeStorage();
  const sessionStore = makeStorage();
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://session-test.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'public-test-key';
  globalThis.localStorage = local;
  globalThis.sessionStorage = sessionStore;
  const requests = [];
  let refreshCalls = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    requests.push({ url, init });
    if (url.includes('grant_type=password')) return Response.json(session(1));
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: '00000000-0000-4000-8000-000000000001', email: 'person@example.test' });
    if (url.includes('grant_type=refresh_token')) {
      refreshCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return Response.json(session(3600, `refresh-${refreshCalls}`));
    }
    if (url.includes('/logout')) return Response.json({});
    throw new Error(`Unexpected request ${url}`);
  };

  try {
    assert.equal(getSupabaseBrowserClient(), getSupabaseBrowserClient(), 'the browser application uses one Supabase client');
    const signedIn = await loginEmail('person@example.test', 'password', 'turnstile-token');
    assert.ok(signedIn?.access_token);
    assert.equal(requests.filter(({ url }) => url.includes('grant_type=password')).length, 1);
    assert.ok(local.getItem('sb-session-test-auth-token'));
    assert.equal(sessionStore.getItem('sb-session-test-auth-token'), null);
    assert.equal((await verifyAuthSession())?.user.id, signedIn.user.id, 'navigation can confirm the stored session against Supabase Auth');

    const [first, second] = await Promise.all([refreshAuthSession(), refreshAuthSession()]);
    assert.ok(first?.refresh_token.startsWith('refresh-'));
    assert.equal(first?.access_token, second?.access_token);
    assert.equal(refreshCalls, 1);
    assert.equal(getAccessToken(), first.access_token);

    let limitedAttempts = 0;
    globalThis.fetch = async (input) => {
      if (String(input).includes('grant_type=password')) {
        limitedAttempts += 1;
        return Response.json({ message: 'Too many requests' }, { status: 429 });
      }
      return Response.json({});
    };
    await assert.rejects(loginEmail('person@example.test', 'password', 'turnstile-token'), /Wait before trying again/);
    assert.equal(limitedAttempts, 1);

    const storageKey = 'sb-session-test-auth-token';
    const beforeRateRefresh = JSON.parse(local.getItem(storageKey));
    beforeRateRefresh.expires_at = Math.floor(Date.now() / 1000) + 5;
    local.setItem(storageKey, JSON.stringify(beforeRateRefresh));
    let rateRefreshAttempts = 0;
    globalThis.fetch = async (input) => {
      if (String(input).includes('grant_type=refresh_token')) {
        rateRefreshAttempts += 1;
        return Response.json({ message: 'Too many requests' }, { status: 429 });
      }
      return Response.json({});
    };
    const afterRateLimit = await refreshAuthSession();
    assert.ok(afterRateLimit?.access_token);
    assert.equal(rateRefreshAttempts, 1, 'a refresh 429 must not start an automatic retry loop');
    assert.ok(getAccessToken(), 'a refresh 429 must not clear the stored session');

    const persisted = JSON.parse(local.getItem(storageKey));
    persisted.expires_at = Math.floor(Date.now() / 1000) - 1;
    persisted.refresh_token = 'refresh-for-network-test';
    local.setItem(storageKey, JSON.stringify(persisted));
    let temporaryFailures = 0;
    globalThis.fetch = async (input) => {
      if (String(input).includes('grant_type=refresh_token')) {
        temporaryFailures += 1;
        return temporaryFailures === 1
          ? Response.json({ message: 'Temporary auth outage' }, { status: 503 })
          : Response.json(session(3600, 'refresh-after-outage'));
      }
      return Response.json({});
    };
    await refreshAuthSession();
    assert.equal(temporaryFailures, 2, 'the SDK should recover from the transient failure');
    assert.ok(getAccessToken(), 'temporary refresh failure must keep the stored session available');
    assert.ok(local.getItem(storageKey), 'temporary refresh failure must not clear persisted session data');

    let forcedRefreshAttempts = 0;
    globalThis.fetch = async (input) => {
      if (String(input).includes('grant_type=refresh_token')) { forcedRefreshAttempts += 1; return Response.json(session(3600, 'refresh-forced')); }
      return String(input).includes('/logout') ? Response.json({}) : Response.json({});
    };
    const forced = await refreshRejectedAccessToken();
    assert.equal(forcedRefreshAttempts, 1, 'a rejected access token triggers one forced SDK refresh');
    assert.equal(getAccessToken(), forced?.access_token);
    let finishLogout;
    let logoutStarted;
    const logoutStartedPromise = new Promise(resolve => { logoutStarted = resolve; });
    const logoutHold = new Promise(resolve => { finishLogout = resolve; });
    globalThis.fetch = async (input) => {
      if (String(input).includes('/logout')) { logoutStarted(); await logoutHold; return Response.json({}); }
      return Response.json({});
    };
    const logoutPromise = logout();
    await logoutStartedPromise;
    assert.equal(getAccessToken(), null, 'logout notifies the application immediately while Supabase revocation is pending');
    finishLogout();
    await logoutPromise;
    assert.equal(getAccessToken(), null);
    assert.equal(local.getItem('sb-session-test-auth-token'), null);

    globalThis.fetch = async (input) => String(input).includes('grant_type=password')
      ? Response.json(session(3600, 'remember-off')) : Response.json({});
    await loginEmail('person@example.test', 'password', 'turnstile-token', false);
    assert.equal(local.getItem('sb-session-test-auth-token'), null, 'Remember Me off never persists a session across browser restarts');
    assert.ok(sessionStore.getItem('sb-session-test-auth-token'), 'Remember Me off keeps the Supabase session for this browser tab');
    await logout();
    assert.equal(sessionStore.getItem('sb-session-test-auth-token'), null);

    globalThis.fetch = async (input) => String(input).includes('grant_type=password')
      ? Response.json(session(3600, 'revoked-user-session'))
      : Response.json({ code: 'session_not_found' }, { status: 401 });
    await loginEmail('person@example.test', 'password', 'turnstile-token');
    assert.equal(await verifyAuthSession(), null, 'a Supabase-revoked user session is not treated as authenticated for navigation');
    assert.equal(getAccessToken(), null);

    globalThis.fetch = async (input) => String(input).includes('grant_type=password')
      ? Response.json(session(3600, 'refresh-to-revoke'))
      : String(input).includes('grant_type=refresh_token')
        ? Response.json({ code: 'refresh_token_not_found', message: 'Refresh token not found' }, { status: 400 })
        : Response.json({});
    await loginEmail('person@example.test', 'password', 'turnstile-token');
    const invalidRefresh = await refreshRejectedAccessToken();
    assert.equal(invalidRefresh, null);
    assert.equal(getAccessToken(), null, 'a confirmed revoked refresh token clears this browser session');
    assert.equal(local.getItem('sb-session-test-auth-token'), null);
  } finally {
    globalThis.fetch = original.fetch;
    if (original.localStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = original.localStorage;
    if (original.sessionStorage === undefined) delete globalThis.sessionStorage; else globalThis.sessionStorage = original.sessionStorage;
    if (original.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = original.url;
    if (original.anon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = original.anon;
  }
});
