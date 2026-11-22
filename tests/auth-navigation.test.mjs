import test from 'node:test';
import assert from 'node:assert/strict';
import { getLoginHref, getPostAuthDestination, isAuthSessionFresh } from '../src/lib/supabase/auth-navigation.ts';

test('successful authentication returns to the intended same-site protected route', () => {
  assert.equal(getPostAuthDestination('?next=%2Fwithdraw%3Ftab%3Dhistory'), '/withdraw?tab=history');
  assert.equal(getPostAuthDestination(''), '/dashboard');
  assert.equal(getLoginHref('/withdraw', '?tab=history'), '/login?next=%2Fwithdraw%3Ftab%3Dhistory');
});

test('post-auth destination rejects external, malformed, and authentication-loop destinations', () => {
  for (const next of ['https://attacker.example', '//attacker.example', '/\\\\attacker.example', '/login', '/register', '/auth/callback']) {
    assert.equal(getPostAuthDestination(`?next=${encodeURIComponent(next)}`), '/dashboard', next);
  }
});

test('fresh-login security cutoff is honored without changing session persistence policy', () => {
  assert.equal(isAuthSessionFresh(100, 100), true);
  assert.equal(isAuthSessionFresh(99, 100), false);
  assert.equal(isAuthSessionFresh(null, 100), false);
  assert.equal(isAuthSessionFresh(null, 0), true);
});
