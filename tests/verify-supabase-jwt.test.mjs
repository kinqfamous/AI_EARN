import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { verifyJwtWithJwks } from '../scripts/verify-supabase-jwt.mjs';

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

test('verifies ES256 signature against the matching public JWKS key without exposing session claims', () => {
  const kid = '7dab4596-f554-41ff-a0e4-79c56ebcda11';
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const header = encode({ alg: 'ES256', kid });
  const payload = encode({ ref: 'aiearntestproject', iss: 'https://aiearntestproject.supabase.co/auth/v1', exp: 2_000_000_000, session_id: 'never-report-this' });
  const message = `${header}.${payload}`;
  const signature = sign('sha256', Buffer.from(message), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  const token = `${message}.${signature}`;
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' };

  const result = verifyJwtWithJwks(token, { keys: [jwk] }, 'aiearntestproject', 1_900_000_000);
  assert.deepEqual(result, {
    kid, alg: 'ES256', keyFound: true, signatureValid: true,
    tokenProjectRef: 'aiearntestproject', projectMatches: true,
    issuerHost: 'aiearntestproject.supabase.co', expired: false,
  });
  assert.doesNotMatch(JSON.stringify(result), /never-report-this|session_id|signature\./);

  const altered = `${header}.${encode({ ref: 'aiearntestproject', exp: 2_000_000_000, value: 'tampered' })}.${signature}`;
  assert.equal(verifyJwtWithJwks(altered, { keys: [jwk] }, 'aiearntestproject', 1_900_000_000).signatureValid, false);
});
