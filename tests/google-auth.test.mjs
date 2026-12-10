import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import Module from 'node:module';
import { resolve } from 'node:path';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const originalResolve = Module._resolveFilename;
const originalLoad = Module._load;
const originalTsLoader = require.extensions['.ts'];
Module._resolveFilename = (specifier, ...args) =>
  originalResolve.call(Module, specifier.startsWith('@/') ? resolve('src', specifier.slice(2)) + '.ts' : specifier, ...args);
Module._load = (specifier, ...args) => specifier === 'server-only' ? {} : originalLoad.call(Module, specifier, ...args);
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const route = require('../src/app/api/auth/google/route.ts');
const payments = require('../src/app/api/admin/payments/route.ts');
const { googleAuthConfig, googleAuthConfigStatus } = require('../src/lib/supabase/google-config.ts');
const { verifySupabaseAccessToken } = require('../src/lib/supabase/server-auth.ts');
const { getAuthCallbackUrl } = require('../src/lib/supabase/auth.ts');
Module._resolveFilename = originalResolve;
Module._load = originalLoad;
require.extensions['.ts'] = originalTsLoader;

const id = '00000000-0000-4000-8000-000000000001';
const project = 'https://mock-project.supabase.co';
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (method = 'oauth', aal = 'aal1') => `${encode({ alg: 'HS256' })}.${encode({ sub: id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 600, aal, amr: [{ method }] })}.test`;
const freshUser = {
  id, email: 'verified@example.test', email_confirmed_at: '2026-11-25T00:00:00Z', app_metadata: { provider: 'google', providers: ['google'] },
};

function mock(t) {
  const env = process.env;
  const fetch = globalThis.fetch;
  t.after(() => { process.env = env; globalThis.fetch = fetch; });
  process.env = {
    ...env, GOOGLE_AUTH_ENABLED: 'true', GOOGLE_AUTH_PRIVACY_POLICY_URL: 'https://example.test/privacy',
    TURNSTILE_SECRET_KEY: 'test-turnstile-key', NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'test-widget-key',
    NEXT_PUBLIC_SUPABASE_URL: project, SUPABASE_URL: project, SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-public-key', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '', AI_EARN_ADMIN_EMAIL: freshUser.email,
  };
  const state = { user: freshUser, oauthAvailable: true, account: 'PENDING', captcha: true, completion: 'READY|ATTRIBUTED', expectedReferralCode: 'EARN23456789', staffRole: null, calls: [] };
  globalThis.fetch = async (resource, init) => {
    const path = new URL(resource).pathname;
    state.calls.push(path);
    const headers = new Headers(init.headers);
    if (path.endsWith('/settings')) return Response.json({ external: { google: state.oauthAvailable } });
    if (path.endsWith('/user')) {
      assert.equal(headers.get('apikey'), 'test-public-key');
      return state.user ? Response.json(state.user) : Response.json({ code: 'session_not_found' }, { status: 401 });
    }
    if (path.endsWith('/google_account_state')) {
      assert.equal(headers.get('authorization'), 'Bearer test-service-key');
      assert.deepEqual(JSON.parse(init.body), { p_user_id: id });
      return Response.json(state.account);
    }
    if (path.endsWith('/platform_wallet_is_treasury') || path.endsWith('/admin_user_is_restricted')) return Response.json(false);
    if (path.endsWith('/admin_staff_roles')) return Response.json(state.staffRole ? [{ role: state.staffRole }] : []);
    if (path.endsWith('/siteverify')) {
      assert.equal(init.body.get('secret'), 'test-turnstile-key');
      assert.equal(init.body.get('response'), 'one-use-captcha');
      return Response.json({ success: state.captcha });
    }
    if (path.endsWith('/complete_google_onboarding')) {
      assert.equal(headers.get('authorization'), 'Bearer test-service-key');
      assert.deepEqual(JSON.parse(init.body), {
        p_user_id: id, p_username: 'ChosenName', p_referral_code: state.expectedReferralCode, p_terms_version: '2026-10-30',
      });
      return Response.json(state.completion);
    }
    throw new Error('Unexpected request to ' + path);
  };
  return state;
}
const url = 'https://aiearn.chat/api/auth/google';
const authRequest = body => new Request(url, {
  method: body ? 'POST' : 'GET',
  headers: { Authorization: `Bearer ${token()}` },
  body: body ? JSON.stringify(body) : undefined,
});
const valid = { username: 'ChosenName', referralCode: 'earn23456789', termsVersion: '2026-10-30', captchaToken: 'one-use-captcha' };

test('Google auth UI configuration is safely diagnosed and passed through the server layout', t => {
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = {
    ...original,
    GOOGLE_AUTH_ENABLED: ' true ',
    GOOGLE_AUTH_PRIVACY_POLICY_URL: 'https://testing--aiearnchat.netlify.app/privacy-policy',
    TURNSTILE_SECRET_KEY: 'private-turnstile-secret',
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'public-turnstile-site-key',
  };
  assert.deepEqual(googleAuthConfigStatus(), {
    enabled: true, enabledFlag: true, privacyPolicyUrlConfigured: true, privacyPolicyUrlValid: true,
    turnstileSiteKeyConfigured: true, turnstileSecretConfigured: true, missing: [],
  });
  assert.equal(googleAuthConfig().privacyPolicyUrl, 'https://testing--aiearnchat.netlify.app/privacy-policy');

  process.env.GOOGLE_AUTH_PRIVACY_POLICY_URL = 'http://testing--aiearnchat.netlify.app/privacy-policy';
  const invalid = googleAuthConfigStatus();
  assert.equal(invalid.enabled, false);
  assert.deepEqual(invalid.missing, ['GOOGLE_AUTH_PRIVACY_POLICY_URL (valid HTTPS URL required)']);
  assert.doesNotMatch(JSON.stringify(invalid), /private-turnstile-secret|public-turnstile-site-key|testing--aiearnchat/);

  const layout = readFileSync('src/app/layout.tsx', 'utf8');
  const app = readFileSync('src/components/App.tsx', 'utf8');
  assert.match(layout, /googlePrivacyPolicyUrl=\{googleConfig\?\.privacyPolicyUrl\}/);
  assert.match(app, /googleAuthEnabled=\{Boolean\(googlePrivacyPolicyUrl\)\}/);
  const buttonIndex = app.indexOf("{googleAuthEnabled && (register || path === '/login') && <div className=\"google-auth\">");
  const formIndex = app.indexOf('<form className="form" onSubmit={submit} noValidate={register}>');
  assert.ok(buttonIndex >= 0 && formIndex > buttonIndex, 'Google sign-in should appear above the email form on both supported auth routes');
  assert.match(app.slice(buttonIndex, formIndex), /Continue with Google[\s\S]*?or continue with email/);
});

test('OAuth redirect uses exact first-party staging and production callback origins', () => {
  assert.equal(getAuthCallbackUrl('/auth/callback/google', 'https://aiearn.chat'), 'https://aiearn.chat/auth/callback/google');
  assert.equal(getAuthCallbackUrl('/auth/callback/google', 'https://testing--aiearnchat.netlify.app'), 'https://testing--aiearnchat.netlify.app/auth/callback/google');
  assert.equal(getAuthCallbackUrl('/auth/callback/google', 'http://localhost:3000'), 'http://localhost:3000/auth/callback/google');
  assert.throws(() => getAuthCallbackUrl('/auth/callback/google', 'https://aiearn.chat.attacker.test'));
  assert.throws(() => getAuthCallbackUrl('/auth/callback/google?next=//attacker.test', 'https://aiearn.chat'));
});

test('Google availability logs missing configuration names without logging credentials', async t => {
  mock(t);
  process.env.GOOGLE_AUTH_ENABLED = 'false';
  const previousWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    const response = await route.GET(new Request(url));
    assert.equal(response.status, 503);
    assert.equal(warnings[0][0], '[google-auth-availability]');
    assert.deepEqual(warnings[0][1].configuration.missing, ['GOOGLE_AUTH_ENABLED']);
    assert.doesNotMatch(JSON.stringify(warnings), /test-turnstile-key|test-service-key|test-public-key|mock-project/);
  } finally { console.warn = previousWarn; }
});

test('Google endpoint checks rollout, provider configuration and verified sessions', async t => {
  const state = mock(t);
  assert.equal((await route.GET(new Request(url))).status, 200);
  state.oauthAvailable = false;
  assert.equal((await route.GET(new Request(url))).status, 503);
  assert.equal((await route.POST(new Request(url, { method: 'POST' }))).status, 401);
  const result = await route.GET(authRequest());
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), { code: 'PENDING', email: freshUser.email });
  state.user = null;
  assert.equal((await route.GET(authRequest())).status, 401);
  process.env.GOOGLE_AUTH_ENABLED = 'false';
  assert.equal((await route.GET(authRequest())).status, 503);
});

test('onboarding validates input and Turnstile before calling the service-only completion RPC', async t => {
  const state = mock(t);
  const expected = [
    [{ ...valid, username: 'x' }, 'INVALID_USERNAME', 400],
    [{ ...valid, termsVersion: 'old' }, 'TERMS_REQUIRED', 400],
    [{ ...valid, captchaToken: '' }, 'CAPTCHA_REQUIRED', 400],
  ];
  for (const [body, code, status] of expected) {
    const result = await route.POST(authRequest(body));
    assert.equal(result.status, status);
    assert.deepEqual(await result.json(), { code });
  }
  assert.ok(!state.calls.some(path => path.endsWith('/siteverify')));
  state.captcha = false;
  assert.equal((await route.POST(authRequest(valid))).status, 400);
  assert.ok(!state.calls.some(path => path.endsWith('/complete_google_onboarding')));
  state.captcha = true;
  state.expectedReferralCode = '../INVALID';
  state.completion = 'READY|INVALID_CODE';
  const invalidOptionalReferral = await route.POST(authRequest({ ...valid, referralCode: '../invalid' }));
  assert.equal(invalidOptionalReferral.status, 200);
  assert.deepEqual(await invalidOptionalReferral.json(), { code: 'READY', referralOutcome: 'INVALID_CODE' });
  state.expectedReferralCode = 'EARN23456789';
  state.completion = 'USERNAME_TAKEN';
  assert.equal((await route.POST(authRequest(valid))).status, 409);
  state.completion = 'READY|ATTRIBUTED';
  const result = await route.POST(authRequest({ ...valid, userId: 'attacker-chosen-id' }));
  assert.deepEqual(await result.json(), { code: 'READY', referralOutcome: 'ATTRIBUTED' });
  state.account = 'READY';
  const count = state.calls.filter(path => path.endsWith('/complete_google_onboarding')).length;
  state.completion = 'READY|ALREADY_ATTRIBUTED';
  assert.deepEqual(await (await route.POST(authRequest(valid))).json(), { code: 'READY', referralOutcome: 'ALREADY_ATTRIBUTED' });
  assert.equal(state.calls.filter(path => path.endsWith('/complete_google_onboarding')).length, count + 1);
});

test('the shared server verifier gates pending and restricted sessions without changing linked password login', async t => {
  const state = mock(t);
  const verify = (method = 'oauth') => verifySupabaseAccessToken(project, token(method), 'test-correlation-id', 'unit-test');
  assert.equal((await verify()).authCode, 'ONBOARDING_REQUIRED');
  assert.equal((await verify('password')).authCode, 'ONBOARDING_REQUIRED');
  state.account = 'ACCOUNT_RESTRICTED';
  assert.equal((await verify()).authCode, 'ACCOUNT_RESTRICTED');
  const denied = await route.POST(authRequest(valid));
  assert.deepEqual(await denied.json(), { code: 'ACCOUNT_RESTRICTED' });
  state.user = { ...freshUser, app_metadata: { provider: 'email', providers: ['email', 'google'] } };
  assert.equal((await verify('password')).ok, true);
  assert.equal((await verify()).ok, false);
  state.account = 'READY';
  const verified = await verify();
  assert.equal(verified.ok, true);
  assert.equal(verified.user.id, id);
  process.env.GOOGLE_AUTH_ENABLED = 'false';
  assert.equal((await verify()).ok, false);
  assert.equal((await verify('password')).ok, true);
});


test('Google OAuth requires the existing payment-review MFA step for administrators and moderators', async t => {
  const state = mock(t);
  const request = (aal) => new Request('https://aiearn.chat/api/admin/payments', {
    method: 'POST', headers: { Authorization: `Bearer ${token('oauth', aal)}` }, body: '{}',
  });
  state.account = 'READY';
  for (const role of ['super_admin', 'moderator']) {
    state.staffRole = role;
    const denied = await payments.POST(request('aal1'));
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { code: 'MFA_REQUIRED' });
    const elevated = await payments.POST(request('aal2'));
    assert.equal(elevated.status, 400);
    assert.deepEqual(await elevated.json(), { code: 'INVALID_PAYMENT_REVIEW' });
  }
  state.account = 'ACCOUNT_RESTRICTED';
  assert.equal((await payments.POST(request('aal2'))).status, 403);
});
