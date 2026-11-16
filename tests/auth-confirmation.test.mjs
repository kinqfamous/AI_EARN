import test from 'node:test';
import assert from 'node:assert/strict';
import { registerEmail, resendSignupConfirmation, verifySignupTokenHash, getAuthCallbackUrl } from '../src/lib/supabase/auth.ts';

function storage() { const data = new Map(); return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) }; }

test('confirmation redirect is restricted to the production, testing, and local app origins', async () => {
  assert.equal(getAuthCallbackUrl('/auth/confirm', 'https://aiearn.chat'), 'https://aiearn.chat/auth/confirm');
  assert.equal(getAuthCallbackUrl('/auth/confirm', 'https://testing--aiearnchat.netlify.app'), 'https://testing--aiearnchat.netlify.app/auth/confirm');
  assert.equal(getAuthCallbackUrl('/auth/confirm', 'http://127.0.0.1:3107'), 'http://127.0.0.1:3107/auth/confirm');
  assert.throws(() => getAuthCallbackUrl('/auth/confirm', 'https://attacker.example'), /cannot complete authentication/);
  assert.throws(() => getAuthCallbackUrl('/redirect', 'https://aiearn.chat'), /cannot complete authentication/);
  await assert.rejects(registerEmail('person@example.test', 'Valid-password-1', 'test_user', 'valid-captcha', 'https://attacker.example/auth/callback'), /cannot complete authentication/);
});

test('signup resend uses Supabase resend with CAPTCHA and token-hash callback; verification checks Supabase result', async () => {
  const previous = {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    fetch: globalThis.fetch,
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    warn: console.warn,
    window: globalThis.window,
  };
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://confirmation-test.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'public-test-key';
  globalThis.localStorage = storage(); globalThis.sessionStorage = storage(); globalThis.window = { location: { origin: 'https://aiearn.chat' } }; console.warn = () => {};
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ url, body });
    if (url.pathname.endsWith('/resend')) return Response.json({ user: null, session: null });
    if (url.pathname.endsWith('/verify')) return Response.json({ user: { id: 'confirmed-user', email: 'person@example.test', email_confirmed_at: '2026-11-16T00:00:00Z' } });
    return Response.json({});
  };
  try {
    await resendSignupConfirmation('person@example.test', 'fresh-turnstile-token');
    const resend = requests.find(request => request.url.pathname.endsWith('/resend'));
    assert.equal(resend.body.type, 'signup');
    assert.equal(resend.body.gotrue_meta_security.captcha_token, 'fresh-turnstile-token');
    assert.equal(resend.url.searchParams.get('redirect_to'), 'https://aiearn.chat/auth/confirm');
    const result = await verifySignupTokenHash('one-time-hash-123');
    assert.equal(result.user.email_confirmed_at, '2026-11-16T00:00:00Z');
    assert.equal(result.session, null, 'verification can be authoritative without establishing a session');
    const verification = requests.find(request => request.url.pathname.endsWith('/verify'));
    assert.equal(verification.body.token_hash, 'one-time-hash-123');
    assert.equal(verification.body.type, 'email');
    const count = requests.length;
    await assert.rejects(verifySignupTokenHash('bad/hash'), /invalid or expired/);
    assert.equal(requests.length, count, 'malformed token hashes are rejected before Auth requests');
  } finally {
    console.warn = previous.warn; globalThis.fetch = previous.fetch;
    if (previous.window === undefined) delete globalThis.window; else globalThis.window = previous.window;
    if (previous.localStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = previous.localStorage;
    if (previous.sessionStorage === undefined) delete globalThis.sessionStorage; else globalThis.sessionStorage = previous.sessionStorage;
    if (previous.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = previous.url;
    if (previous.key === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = previous.key;
  }
});
