// Run against a local server only. All remote services and app API calls are mocked.
// AUTH_BROWSER_MODULE=/absolute/path/to/playwright/index.mjs node tests/auth-captcha.browser.mjs
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.AUTH_BROWSER_MODULE || 'playwright');
const origin = process.env.AUTH_TEST_ORIGIN || 'http://127.0.0.1:3107';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname), 'only isolated loopback servers are allowed');
const browser = await chromium.launch({ headless: true });
const results = [];
const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'isolated@example.test', email_confirmed_at: '2026-11-25T00:00:00Z', user_metadata: { username: 'isolated_user' }, app_metadata: { provider: 'email', providers: ['email'] }, created_at: new Date().toISOString() };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const session = () => ({ access_token: `${encode({ alg: 'HS256' })}.${encode({ sub: user.id, role: 'authenticated', iat: Math.floor(Date.now()/1000), exp: Math.floor(Date.now()/1000)+3600 })}.test`, refresh_token: 'isolated-refresh', token_type: 'bearer', expires_in: 3600, user });
const widgetScript = `(() => {
  let serial = 0;
  window.__widgets = new Map(); window.__removed = [];
  window.turnstile = {
    render(container, options) {
      const id = String(++serial);
      const node = document.createElement('div');
      node.textContent = 'Isolated Turnstile test double'; node.style.width = options.size === 'compact' ? '150px' : '300px';
      container.appendChild(node);
      window.__widgets.set(id, { options, node }); window.__activeWidget = id;
      return id;
    },
    remove(id) { const widget = window.__widgets.get(id); if (widget) { widget.node.remove(); window.__removed.push(widget.options); } window.__widgets.delete(id); },
    reset() { throw Error('Unexpected double-refresh'); }
  };
  window.__prove = token => window.__widgets.get(window.__activeWidget).options.callback(token);
  window.__expire = () => window.__widgets.get(window.__activeWidget).options['expired-callback']();
  window.__widgetError = () => window.__widgets.get(window.__activeWidget).options['error-callback']('test-error');
})();`;
async function setup(path = '/login', mobile = false, failScript = false) {
  const context = await browser.newContext({ viewport: { width: mobile ? 320 : 1280, height: 900 }, isMobile: mobile, hasTouch: mobile });
  const page = await context.newPage();
  const state = { requests: [], reply: null, hold: null, failScript, scriptAttempts: 0 };
  await context.route('**/*', async route => {
    const req = route.request(); const url = new URL(req.url());
    if (url.hostname === 'challenges.cloudflare.com') {
      state.scriptAttempts++;
      if (state.failScript) { state.failScript = false; return route.abort('failed'); }
      return route.fulfill({ contentType: 'text/javascript', body: widgetScript });
    }
    if (url.pathname.startsWith('/auth/v1/')) {
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
      const body = req.postDataJSON(); state.requests.push({ path: url.pathname, query: url.search, body });
      if (state.hold) await state.hold;
      if (state.reply === 'network') return route.abort('internetdisconnected');
      const reply = state.reply || { status: 200, body: url.pathname.endsWith('/recover') ? {} : url.pathname.endsWith('/signup') ? { user, session: null } : url.pathname.endsWith('/user') ? user : session() };
      return route.fulfill({ status: reply.status, json: reply.body, headers: { 'access-control-allow-origin': '*', 'x-supabase-api-version': '2024-01-01' } });
    }
    if (url.origin === origin && url.pathname === '/api/usernames/availability') return route.fulfill({ json: { valid: true, available: true } });
    if (url.origin === origin && url.pathname.startsWith('/api/')) return route.fulfill({ json: {} });
    if (url.origin === origin) return route.continue();
    return route.abort();
  });
  await page.goto(origin + path);
  await page.waitForSelector('form');
  const submit = page.locator('button[type="submit"]');
  const prove = async (token = 'isolated-fresh-token') => {
    await page.waitForFunction(() => window.__widgets?.size > 0);
    await page.evaluate(token => window.__prove(token), token);
    await submit.waitFor({ state: 'visible' });
    await page.waitForFunction(() => !document.querySelector('button[type="submit"]').disabled);
  };
  const fill = async () => {
    await page.getByPlaceholder('you@example.com').fill('isolated@example.test');
    if (path !== '/forgot-password') await page.getByPlaceholder('Enter your password', { exact: true }).fill('Valid-password-1');
  };
  return { context, page, state, submit, prove, fill };
}
async function check(name, run) {
  try { await run(); results.push({ name, result: 'PASS' }); console.log('PASS', name); }
  catch (error) { results.push({ name, result: 'FAIL', error: error.message }); console.error('FAIL', name, error.message); }
}
const errorReply = (code, msg, status = 400) => ({ status, body: { code, msg } });
try {
  await check('login with valid CAPTCHA', async () => {
    const t = await setup(); try { await t.fill(); await t.prove(); await t.submit.click(); await t.page.waitForURL('**/dashboard'); assert.equal(t.state.requests[0].body.gotrue_meta_security.captcha_token, 'isolated-fresh-token'); } finally { await t.context.close(); }
  });
  for (const path of ['/login', '/forgot-password']) {
    await check(`${path}: expired CAPTCHA is blocked and renewed`, async () => {
      const t = await setup(path); try {
        await t.fill(); await t.prove(); const id = await t.page.evaluate(() => window.__activeWidget);
        await t.page.evaluate(() => window.__expire());
        await t.page.waitForFunction(id => window.__activeWidget !== id, id);
        assert.equal(await t.submit.isDisabled(), true); assert.equal(t.state.requests.length, 0);
        await t.prove('renewed'); await t.submit.click(); await t.page.waitForURL(url => url.pathname === (path === '/login' ? '/dashboard' : '/verify-email'));
        assert.equal(t.state.requests[0].body.gotrue_meta_security.captcha_token, 'renewed');
      } finally { await t.context.close(); }
    });
    await check(`${path}: failed verification, no reuse, rapid submission guard and successful retry`, async () => {
      const t = await setup(path); try {
        await t.fill(); await t.prove('first-token');
        let release; t.state.hold = new Promise(resolve => { release = resolve; });
        t.state.reply = errorReply('captcha_failed', 'captcha verification failed');
        await t.page.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); form.requestSubmit(); });
        await t.page.waitForFunction(() => document.querySelector('button[type="submit"]').disabled);
        await new Promise(resolve => setTimeout(resolve, 150)); assert.equal(t.state.requests.length, 1);
        release(); t.state.hold = null;
        await t.page.getByRole('alert').filter({ hasText: 'could not verify' }).waitFor();
        assert.equal(await t.submit.isDisabled(), true);
        await t.page.locator('form').evaluate(form => form.requestSubmit());
        assert.equal(t.state.requests.length, 1, 'consumed token cannot be resubmitted');
        await t.prove('second-token'); t.state.reply = null; await t.submit.click();
        await t.page.waitForURL(url => url.pathname === (path === '/login' ? '/dashboard' : '/verify-email'));
        assert.deepEqual(t.state.requests.map(r => r.body.gotrue_meta_security.captcha_token), ['first-token', 'second-token']);
      } finally { await t.context.close(); }
    });
    await check(`${path}: network failure and 429 remain retryable`, async () => {
      const t = await setup(path); try {
        await t.fill(); await t.prove(); t.state.reply = 'network'; await t.submit.click();
        await t.page.getByRole('alert').filter({ hasText: 'Check your connection' }).waitFor();
        await t.prove('rate-limit-token'); t.state.reply = errorReply('over_request_rate_limit', 'too many requests', 429); await t.submit.click();
        await t.page.getByRole('alert').filter({ hasText: 'Too many' }).waitFor();
        assert.equal(await t.submit.isDisabled(), true);
        await t.prove('retry-token'); t.state.reply = null; await t.submit.click();
        await t.page.waitForURL(url => url.pathname === (path === '/login' ? '/dashboard' : '/verify-email'));
      } finally { await t.context.close(); }
    });
  }
  await check('incorrect password consumes token and allows a fresh challenge', async () => {
    const t = await setup(); try { await t.fill(); await t.prove(); t.state.reply = errorReply('invalid_credentials', 'Invalid login credentials'); await t.submit.click(); await t.page.getByRole('alert').filter({ hasText: 'Email or password is incorrect' }).waitFor(); assert.equal(await t.submit.isDisabled(), true); await t.prove('fresh-after-password-error'); assert.equal(await t.submit.isDisabled(), false); assert.equal(await t.page.getByRole('alert').filter({ hasText: 'Email or password is incorrect' }).count(), 1, 'new proof does not hide the credential error'); } finally { await t.context.close(); }
  });
  await check('script-load failure can be retried without page reload', async () => {
    const t = await setup('/forgot-password', false, true); try {
      await t.page.getByRole('alert').filter({ hasText: 'could not load' }).waitFor();
      await t.page.getByRole('button', { name: 'Retry security check' }).click();
      await t.fill(); await t.prove('reloaded-script'); await t.submit.click(); await t.page.waitForURL(url => url.pathname === '/verify-email'); assert.equal(t.state.scriptAttempts, 2);
    } finally { await t.context.close(); }
  });
  await check('widget error retries and removed callbacks cannot authorize submission', async () => {
    const t = await setup(); try {
      await t.fill(); await t.prove(); await t.page.evaluate(() => window.__widgetError());
      await t.page.getByRole('alert').filter({ hasText: 'Security verification failed' }).waitFor();
      assert.equal(await t.submit.isDisabled(), true); await t.page.getByRole('button', { name: 'Retry security check' }).click();
      await t.page.evaluate(() => window.__removed.at(-1).callback('stale-callback'));
      assert.equal(await t.submit.isDisabled(), true); await t.prove('new-widget');
    } finally { await t.context.close(); }
  });
  await check('270-second refresh and background-tab submission age guard', async () => {
    const t = await setup(); try {
      await t.page.clock.install(); await t.fill(); await t.prove();
      await t.page.clock.fastForward(270_001); assert.equal(await t.submit.isDisabled(), true);
      await t.prove('aged-proof'); await t.page.clock.setSystemTime(Date.now() + 600_000);
      await t.page.locator('form').evaluate(form => form.requestSubmit());
      await t.page.getByRole('alert').filter({ hasText: /security verification expired/i }).waitFor(); assert.equal(t.state.requests.length, 0);
    } finally { await t.context.close(); }
  });
  for (const path of ['/login', '/forgot-password']) {
    await check(`320px touch viewport ${path}`, async () => {
      const t = await setup(path, true); try {
        await t.fill(); await t.prove('mobile-token');
        assert.equal(await t.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        const box = await t.page.locator('.turnstile-field [aria-labelledby]').boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= 320);
        await t.submit.tap(); await t.page.waitForURL(url => url.pathname === (path === '/login' ? '/dashboard' : '/verify-email'));
      } finally { await t.context.close(); }
    });
  }
  await check('registration preserves CAPTCHA, password rules and email confirmation', async () => {
    const t = await setup('/register'); try {
      await t.fill(); await t.page.getByPlaceholder('Choose a username').fill('isolated_user'); await t.page.getByPlaceholder('Confirm your password').fill('weak'); await t.page.getByPlaceholder('Enter your password', { exact: true }).fill('weak'); await t.page.getByRole('checkbox').check(); await t.prove('signup-token'); await t.submit.click();
      await t.page.getByRole('alert').filter({ hasText: 'Use 8+' }).waitFor(); assert.equal(t.state.requests.length, 0);
      await t.page.getByPlaceholder('Enter your password', { exact: true }).fill('Valid-password-1'); await t.page.getByPlaceholder('Confirm your password').fill('Valid-password-1'); await t.submit.click();
      await t.page.waitForURL('**/verify-email'); assert.equal(t.state.requests[0].body.gotrue_meta_security.captcha_token, 'signup-token');
      assert.equal(t.state.requests.some(r => r.query.includes('grant_type=password')), false);
    } finally { await t.context.close(); }
  });
  await check('email verification exchanges the token hash and opens the dashboard', async () => {
    const t = await setup('/login'); try {
      await t.page.goto(origin + '/auth/confirm#token_hash=isolated-email-hash&type=email');
      await t.page.waitForURL(url => url.pathname === '/dashboard');
      const verification = t.state.requests.find(request => request.path.endsWith('/verify'));
      assert.equal(verification?.body.token_hash, 'isolated-email-hash');
      assert.equal(verification?.body.type, 'email');
      assert.equal(new URL(t.page.url()).hash, '');
    } finally { await t.context.close(); }
  });
  await check('password recovery PKCE callback and authenticated password completion', async () => {
    const t = await setup('/forgot-password'); try {
      await t.fill(); await t.prove('reset-token'); await t.submit.click(); await t.page.waitForURL(url => url.pathname === '/verify-email');
      const recovery = t.state.requests.find(r => r.path.endsWith('/recover'));
      const callback = new URL(new URLSearchParams(recovery.query).get('redirect_to')); callback.searchParams.set('code', 'isolated-recovery-code');
      await t.page.goto(callback.href); await t.page.waitForURL(url => url.pathname === '/reset-password');
      const exchange = t.state.requests.find(r => r.query.includes('grant_type=pkce'));
      assert.ok(exchange?.body.code_verifier); assert.equal(exchange.body.auth_code, 'isolated-recovery-code');
      assert.equal(await t.page.locator('.turnstile-field').count(), 0);
      await t.page.getByPlaceholder('Enter your password', { exact: true }).fill('weak'); await t.page.getByPlaceholder('Confirm your password').fill('weak'); await t.page.getByRole('button', { name: 'Update password' }).click();
      await t.page.getByRole('alert').filter({ hasText: 'Use 8+' }).waitFor(); assert.equal(t.state.requests.some(r => r.body?.password), false);
      await t.page.getByPlaceholder('Enter your password', { exact: true }).fill('New-password-2'); await t.page.getByPlaceholder('Confirm your password').fill('New-password-2');
      await t.page.getByRole('button', { name: 'Update password' }).click(); await t.page.waitForURL('**/dashboard');
      assert.equal(t.state.requests.find(r => r.path.endsWith('/user') && r.body?.password)?.body.password, 'New-password-2');
    } finally { await t.context.close(); }
  });
  await check('invalid recovery link cannot reach password update', async () => {
    const t = await setup('/forgot-password'); try {
      t.state.reply = errorReply('flow_state_expired', 'expired flow');
      await t.page.goto(origin + '/auth/callback?code=expired-code&next=/reset-password');
      await t.page.waitForURL(url => url.pathname === '/forgot-password');
      assert.equal(t.state.requests.some(r => r.path.endsWith('/user') && r.body?.password), false);
      assert.equal(await t.page.getByRole('button', { name: 'Update password' }).count(), 0);
    } finally { await t.context.close(); }
  });
} finally { await browser.close(); }
console.log(JSON.stringify(results, null, 2));
if (results.some(r => r.result === 'FAIL')) process.exitCode = 1;
