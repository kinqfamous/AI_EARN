// Run against a loopback Next.js dev server configured with test-only Google Auth settings.
// AUTH_BROWSER_MODULE=/path/to/playwright/index.mjs AUTH_TEST_ORIGIN=http://127.0.0.1:4327 node tests/google-auth.browser.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

const { chromium } = await import(process.env.AUTH_BROWSER_MODULE || 'playwright');
const origin = process.env.AUTH_TEST_ORIGIN || 'http://127.0.0.1:4327';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const browser = await chromium.launch({ headless: true });
const referral = 'EARN23456789';
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

async function setup(t, { mobile = false, dark = false, linked = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: mobile ? 320 : 1280, height: 900 }, isMobile: mobile, hasTouch: mobile,
  });
  t.after(() => context.close());
  if (dark) await context.addInitScript(() => localStorage.setItem('aiearn-theme', 'dark'));
  const page = await context.newPage();
  const user = {
    id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated',
    email: 'verified@example.test', email_confirmed_at: '2026-11-25T00:00:00Z',
    created_at: '2026-11-25T00:00:00Z', user_metadata: linked ? { username: 'original_account' } : {},
    app_metadata: { provider: linked ? 'email' : 'google', providers: linked ? ['email', 'google'] : ['google'] },
  };
  const now = Math.floor(Date.now() / 1000);
  const token = `${encode({ alg: 'HS256' })}.${encode({
    sub: user.id, role: 'authenticated', exp: now + 3600, iat: now, amr: [{ method: 'oauth', timestamp: now }],
  })}.test`;
  const state = { account: linked ? 'READY' : 'PENDING', available: true, response: 'code', authorize: [], exchange: [], submissions: [], protectedTokens: [] };
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'x-supabase-api-version': '2024-01-01' };
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname === 'challenges.cloudflare.com') {
      return route.fulfill({ contentType: 'text/javascript', body: `
        window.turnstile = {
          render(container, options) { container.textContent = 'Test security check'; window.__solve = options.callback; return 'test-widget'; },
          remove() {}
        };` });
    }
    if (url.pathname === '/auth/v1/authorize') {
      state.authorize.push(url);
      const target = new URL(url.searchParams.get('redirect_to'));
      if (state.response === 'cancel') target.search = '?error=access_denied&error_description=private-provider-detail';
      else target.searchParams.set('code', state.response === 'expired' ? 'expired-test-code' : 'test-code');
      return route.fulfill({ status: 302, headers: { location: target.href } });
    }
    if (url.pathname.startsWith('/auth/v1/')) {
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors });
      if (url.pathname.endsWith('/user')) return route.fulfill({ json: user, headers: cors });
      if (url.pathname.endsWith('/token')) {
        state.exchange.push(request.postDataJSON());
        if (state.response === 'expired') {
          return route.fulfill({ status: 400, json: { code: 'flow_state_expired', msg: 'private-provider-detail' }, headers: cors });
        }
        return route.fulfill({ json: {
          access_token: token, refresh_token: 'test-refresh-token', expires_in: 3600, token_type: 'bearer', user,
        }, headers: cors });
      }
      return route.fulfill({ json: {}, headers: cors });
    }
    if (url.origin === origin && url.pathname === '/api/auth/google') {
      const bearer = request.headers().authorization;
      if (!bearer) {
        return route.fulfill({ status: state.available ? 200 : 503, json: { code: state.available ? 'AVAILABLE' : 'GOOGLE_AUTH_UNAVAILABLE' } });
      }
      assert.equal(bearer, `Bearer ${token}`);
      if (request.method() === 'POST') {
        const submission = request.postDataJSON();
        state.submissions.push(submission);
        if (submission.username === 'AlreadyTaken') return route.fulfill({ status: 409, json: { code: 'USERNAME_TAKEN' } });
        if (submission.referralCode !== referral) return route.fulfill({ status: 400, json: { code: 'INVALID_REFERRAL' } });
        state.account = 'READY';
        return route.fulfill({ json: { code: 'READY' } });
      }
      const status = state.account === 'ACCOUNT_RESTRICTED' ? 403 : 200;
      return route.fulfill({ status, json: { code: state.account, email: user.email } });
    }
    if (url.origin === origin && url.pathname.startsWith('/api/')) {
      if (request.headers().authorization) state.protectedTokens.push(request.headers().authorization);
      if (url.pathname === '/api/leaderboard/me') return route.fulfill({ json: { username: 'original_account' } });
      return route.fulfill({ json: {} });
    }
    if (url.origin === origin) return route.continue();
    return route.abort();
  });
  return { page, state, token };
}

test.after(() => browser.close());

test('new Google registration on a 320px dark screen preserves referral and resumes after reload', async t => {
  const { page, state } = await setup(t, { mobile: true, dark: true });
  await page.goto(`${origin}/register?ref=${referral}`);
  const googleButton = page.getByRole('button', { name: 'Continue with Google' });
  await googleButton.waitFor();
  assert.equal(await googleButton.evaluate(node => Boolean(node.compareDocumentPosition(document.querySelector('form')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
  await page.getByText('or continue with email').waitFor();
  assert.equal(await page.locator('html').evaluate(node => node.classList.contains('dark-mode')), true);
  assert.equal(await googleButton.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(19, 19, 20)');
  assert.ok(await page.getByLabel('Confirm password').isVisible());
  await page.getByRole('button', { name: 'Continue with Google' }).evaluate(button => { button.click(); button.click(); });
  await page.waitForURL('**/auth/onboarding');
  await page.getByRole('heading', { name: 'Complete your profile' }).waitFor();
  assert.equal(state.authorize.length, 1);
  assert.equal(state.exchange.length, 1);
  const authUrl = state.authorize[0];
  assert.equal(authUrl.searchParams.get('provider'), 'google');
  assert.equal(authUrl.searchParams.get('scopes'), 'openid email profile');
  assert.equal(authUrl.searchParams.get('redirect_to'), `${origin}/auth/callback/google`);
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 's256');
  assert.equal(authUrl.searchParams.get('code_challenge'), createHash('sha256').update(state.exchange[0].code_verifier).digest('base64url'));
  assert.equal(await page.getByLabel('Verified Google email').inputValue(), 'verified@example.test');
  assert.equal(await page.getByLabel('Verified Google email').getAttribute('readonly'), '');
  assert.equal(await page.getByLabel('Referral code (optional)').inputValue(), referral);
  assert.equal(await page.locator('input[type="password"]').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

  await page.goto(`${origin}/dashboard`);
  await page.waitForURL('**/auth/onboarding');
  assert.equal(await page.getByLabel('Referral code (optional)').inputValue(), referral);
  assert.equal(state.protectedTokens.length, 0);

  const solve = async () => {
    await page.waitForFunction(() => typeof window.__solve === 'function');
    await page.evaluate(() => window.__solve('test-captcha'));
  };
  await page.getByLabel('Username', { exact: true }).fill('AlreadyTaken');
  await page.getByRole('checkbox').check();
  await solve();
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('alert').filter({ hasText: 'This username is already taken.' }).waitFor();
  await page.getByLabel('Username', { exact: true }).fill('ChosenName');
  await page.getByLabel('Referral code (optional)').fill('EARNZZZZZZZZ');
  await solve();
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('alert').filter({ hasText: 'This referral code could not be applied.' }).waitFor();
  await page.getByLabel('Referral code (optional)').fill(referral);
  await solve();
  await page.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  await page.waitForURL('**/dashboard');
  assert.equal(state.submissions.length, 3);
  assert.deepEqual(state.submissions[2], { username: 'ChosenName', referralCode: referral, termsVersion: '2026-10-30', captchaToken: 'test-captcha' });

  // Simulate a later sign-in with the same account already provisioned.
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${origin}/login`);
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await page.waitForURL('**/dashboard');
  assert.equal(state.exchange.length, 2);
});

test('verified linked account uses its original session and skips onboarding on desktop', async t => {
  const { page, state, token } = await setup(t, { linked: true });
  await page.goto(`${origin}/login?next=%2F%2Fevil.example%2Fpath`);
  assert.ok(await page.getByLabel('Email address').isVisible());
  const googleButton = page.getByRole('button', { name: 'Continue with Google' });
  assert.equal(await googleButton.evaluate(node => Boolean(node.compareDocumentPosition(document.querySelector('form')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
  await page.getByText('or continue with email').waitFor();
  assert.equal(await googleButton.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(255, 255, 255)');
  const access = page.waitForRequest(request => request.url().includes('/api/admin/access'));
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await page.waitForURL(`${origin}/dashboard`);
  await access;
  assert.equal(state.protectedTokens[0], `Bearer ${token}`);
  assert.equal(state.submissions.length, 0);
});

test('cancelled, expired, unavailable and restricted Google sign-in recover gracefully', async t => {
  const { page, state } = await setup(t, { linked: true });
  await page.goto(`${origin}/login`);
  const google = page.getByRole('button', { name: 'Continue with Google' });
  state.available = false;
  await google.click();
  await page.getByRole('alert').filter({ hasText: 'Google sign-in could not be completed.' }).waitFor();
  assert.equal(state.authorize.length, 0);

  state.available = true;
  state.response = 'cancel';
  await google.click();
  await page.getByRole('alert').filter({ hasText: 'Google sign-in was cancelled.' }).waitFor();
  assert.equal(state.exchange.length, 0);
  assert.ok(!page.url().includes('private-provider-detail'));

  state.response = 'expired';
  await google.click();
  await page.getByRole('alert').filter({ hasText: 'Google sign-in could not be completed.' }).waitFor();
  assert.equal(state.exchange.length, 1);

  state.response = 'code';
  state.account = 'ACCOUNT_RESTRICTED';
  await google.click();
  await page.getByRole('alert').filter({ hasText: 'This AI EARN account is restricted.' }).waitFor();
  assert.equal(state.protectedTokens.length, 0);
});

test('auth routes are noindex and missing callback credentials return to login', async t => {
  const { page } = await setup(t);
  for (const pathname of ['/auth/callback/google', '/auth/onboarding']) {
    const response = await page.goto(`${origin}${pathname}`);
    assert.equal(response.headers()['x-robots-tag'], 'noindex, nofollow');
    assert.equal(response.headers()['referrer-policy'], 'no-referrer');
    await page.waitForURL(/\/login(?:\?|$)/);
  }
  const home = await page.goto(origin);
  assert.equal(home.status(), 200);
  assert.equal(new URL(page.url()).pathname, '/');
});
