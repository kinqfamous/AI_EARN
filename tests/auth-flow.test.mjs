import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loginEmail, registerEmail } from '../src/lib/supabase/auth.ts';

function makeStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

function authError(code, message, status) {
  return Response.json({ code, msg: message }, { status, headers: { 'x-supabase-api-version': '2024-01-01' } });
}

test('signup and login use separate requests and preserve Supabase error distinctions', async () => {
  const original = {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    anon: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    publishable: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    fetch: globalThis.fetch,
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    warn: console.warn,
  };
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://auth-flow-test.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'public-test-key';
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  globalThis.localStorage = makeStorage();
  globalThis.sessionStorage = makeStorage();
  console.warn = () => {};

  const requests = [];
  let response = Response.json({ user: { id: 'test-user', email: 'person@example.test' }, session: null });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    requests.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    return response;
  };

  try {
    const signup = await registerEmail('person@example.test', 'Valid-password-1', 'test_user', 'signup-captcha', 'https://testing--aiearnchat.netlify.app/auth/callback');
    assert.equal(signup.session, null, 'email confirmation flow returns no session before confirmation');
    assert.equal(signup.access_token, undefined);
    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /\/auth\/v1\/signup(?:\?|$)/);
    assert.equal(requests.some(({ url }) => url.includes('grant_type=password')), false, 'signup never invokes password login');
    assert.equal(requests[0].body.captcha_token, undefined, 'captcha token is carried via the SDK captcha option, not manually renamed');
    assert.equal(requests[0].body.gotrue_meta_security.captcha_token, 'signup-captcha');

    response = authError('over_email_send_rate_limit', 'email rate limit exceeded', 429);
    await assert.rejects(registerEmail('person@example.test', 'Valid-password-1', 'test_user', 'signup-captcha-2', 'https://testing--aiearnchat.netlify.app/auth/callback'), /Signup email delivery is temporarily rate-limited/);
    assert.equal(requests.length, 2, 'one signup invocation produces one Auth request even on 429');
    assert.match(requests[1].url, /\/auth\/v1\/signup(?:\?|$)/);
    assert.equal(requests.some(({ url }) => url.includes('grant_type=password')), false, 'rate-limited signup does not trigger a login retry');

    response = authError('email_exists', 'User already registered', 400);
    await assert.rejects(registerEmail('person@example.test', 'Valid-password-1', 'test_user', 'signup-captcha-3', 'https://testing--aiearnchat.netlify.app/auth/callback'), /Account creation could not be completed/);
    assert.equal(requests.length, 3, 'failed signup is not automatically retried');

    response = Response.json({ user: { id: 'test-user', email: 'person@example.test' }, session: null });
    const retry = await registerEmail('person@example.test', 'Valid-password-1', 'test_user', 'fresh-signup-captcha', 'https://testing--aiearnchat.netlify.app/auth/callback');
    assert.equal(retry.session, null);
    assert.equal(requests.length, 4, 'a deliberate retry with a fresh CAPTCHA sends exactly one new request');
    assert.equal(requests[3].body.gotrue_meta_security.captcha_token, 'fresh-signup-captcha');

    response = authError('over_request_rate_limit', 'too many requests', 429);
    await assert.rejects(registerEmail('person@example.test', 'Valid-password-1', 'test_user', 'signup-captcha-4', 'https://testing--aiearnchat.netlify.app/auth/callback'), /Too many signup requests from this network/);
    assert.equal(requests.length, 5, 'IP request limiting does not cause an automatic signup retry');

    response = authError('invalid_credentials', 'Invalid login credentials', 400);
    await assert.rejects(loginEmail('person@example.test', 'wrong-password', 'login-captcha'), /Email or password is incorrect/);
    assert.equal(requests.length, 6);
    assert.match(requests[5].url, /\/auth\/v1\/token\?grant_type=password/);

    response = authError('email_not_confirmed', 'Email not confirmed', 400);
    await assert.rejects(loginEmail('person@example.test', 'password', 'login-captcha'), /confirm your email before logging in/);

    response = authError('captcha_failed', 'captcha verification process failed', 400);
    await assert.rejects(registerEmail('person@example.test', 'password', 'test_user', 'bad-captcha', 'https://testing--aiearnchat.netlify.app/auth/callback'), /could not verify the security check/);

    response = authError('over_request_rate_limit', 'Too many requests', 429);
    await assert.rejects(loginEmail('person@example.test', 'password', 'login-captcha'), /Too many login requests from this network/);

    const app = readFileSync(new URL('../src/components/App.tsx', import.meta.url), 'utf8');
    const submitStart = app.indexOf('const submit = async');
    const signupStart = app.indexOf('if (register) {', submitStart);
    const signupEnd = app.indexOf('if (!enteredPassword)', signupStart);
    const signupBranch = app.slice(signupStart, signupEnd);
    assert.match(signupBranch, /registerEmail\(/);
    assert.doesNotMatch(signupBranch, /loginEmail\(/, 'a failed signup cannot automatically fall through to password login');
    assert.match(signupBranch, /else \{ sessionStorage\.setItem\('aiearn-pending-confirmation-email'/, 'confirmation-required signups save the address and go to email verification');
    assert.match(signupBranch, /goto\('\/verify-email'\)/, 'confirmation-required signups go to email verification');
    assert.match(signupBranch, /finally \{ finishCaptchaAttempt\(\); setBusy\(false\); \}/, 'signup releases the in-flight guard and re-enables the submit button after success or failure');
    assert.match(app, /if \(authAttemptInFlightRef\.current\) return;/, 'duplicate form submissions are rejected while an Auth request is in flight');
  } finally {
    console.warn = original.warn;
    globalThis.fetch = original.fetch;
    if (original.localStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = original.localStorage;
    if (original.sessionStorage === undefined) delete globalThis.sessionStorage; else globalThis.sessionStorage = original.sessionStorage;
    if (original.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = original.url;
    if (original.anon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = original.anon;
    if (original.publishable === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY; else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = original.publishable;
  }
});
