import test from 'node:test';
import assert from 'node:assert/strict';
import { checkMutationOrigin, isAllowedMutationOrigin } from '../src/lib/security/request-origin.ts';

const production = { NODE_ENV: 'production', URL: 'https://aiearn.chat' };
const staging = { NODE_ENV: 'production', NETLIFY: 'true', CONTEXT: 'branch-deploy', BRANCH: 'testing', SITE_NAME: 'aiearnchat', URL: 'https://aiearn.chat' };
const request = (url, origin, host, extra = {}) => new Request(url, { method: 'POST', headers: { ...(origin ? { Origin: origin } : {}), ...(host ? { Host: host } : {}), ...extra } });

test('accepts exact production and staging origins against the real request Host', () => {
  assert.equal(isAllowedMutationOrigin(request('https://aiearn.chat/api/diamond-flip', 'https://aiearn.chat', 'aiearn.chat'), production), true);
  // The framework URL can contain a cached production host while Netlify supplies the current branch Host.
  assert.equal(isAllowedMutationOrigin(request('https://aiearn.chat/api/diamond-flip', 'https://testing--aiearnchat.netlify.app', 'testing--aiearnchat.netlify.app'), staging), true);
});

test('accepts an exact deployment-prime origin and the configured first-party alias', () => {
  const env = { ...staging, DEPLOY_PRIME_URL: 'https://testing--aiearnchat.netlify.app' };
  assert.equal(isAllowedMutationOrigin(request('https://aiearn.chat/api/diamond-flip', 'https://testing--aiearnchat.netlify.app', 'testing--aiearnchat.netlify.app'), env), true);
  assert.equal(isAllowedMutationOrigin(request('https://aiearn.chat/api/diamond-flip', 'https://testing--aiearnchat.netlify.app', 'testing--aiearnchat.netlify.app'), production), true);
});

test('allows the two exact first-party hosts while requiring the actual Host to match', () => {
  const testingAlias = { NODE_ENV: 'production', NETLIFY: 'true', TRUSTED_MUTATION_ORIGINS: 'https://testing--aiearnchat.netlify.app' };
  assert.equal(isAllowedMutationOrigin(request('https://testing--aiearnchat.netlify.app/api/diamond-flip', 'https://testing--aiearnchat.netlify.app', 'testing--aiearnchat.netlify.app'), testingAlias), true);
  assert.equal(isAllowedMutationOrigin(request('https://aiearn.chat/api/diamond-flip', 'https://testing--aiearnchat.netlify.app', 'aiearn.chat'), production), false);
  assert.equal(isAllowedMutationOrigin(request('https://testing--aiearnchat.netlify.app/api/diamond-flip', 'https://testing--aiearnchat.netlify.app', 'testing--aiearnchat.netlify.app'), production), true);
  assert.equal(isAllowedMutationOrigin(request('https://testing--aiearnchat.netlify.app/api/diamond-flip', 'https://testing--aiearnchat.netlify.app', 'evil.example'), testingAlias), false);
  assert.deepEqual(checkMutationOrigin(request('https://testing--aiearnchat.netlify.app/api/diamond-flip', 'https://testing--aiearnchat.netlify.app', 'testing--aiearnchat.netlify.app'), testingAlias), { allowed: true });
  assert.equal(checkMutationOrigin(request('https://aiearn.chat/api/diamond-flip', 'https://testing--aiearnchat.netlify.app', 'aiearn.chat'), production).reason, 'host-origin-mismatch');
});

test('default middleware configuration reads an alias origin from its explicit deployment environment keys', () => {
  const keys = ['NETLIFY', 'CONTEXT', 'TRUSTED_MUTATION_ORIGINS'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.NETLIFY = 'true';
  process.env.CONTEXT = 'deploy-preview';
  process.env.TRUSTED_MUTATION_ORIGINS = 'https://testing--aiearnchat.netlify.app';
  try {
    assert.equal(isAllowedMutationOrigin(request('https://testing--aiearnchat.netlify.app/api/diamond-flip', 'https://testing--aiearnchat.netlify.app', 'testing--aiearnchat.netlify.app')), true);
    assert.equal(isAllowedMutationOrigin(request('https://testing--aiearnchat.netlify.app/api/diamond-flip', 'https://evil.example', 'testing--aiearnchat.netlify.app')), false);
  } finally {
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  }
});

test('rejects unauthorized origins, wrong ports, opaque, malformed, and insecure production origins', () => {
  for (const origin of ['https://evil.example', 'https://aiearn.chat:444', 'null', 'not-an-origin', 'http://aiearn.chat']) {
    assert.equal(isAllowedMutationOrigin(request('https://aiearn.chat/api/diamond-flip', origin, 'aiearn.chat'), production), false, origin);
  }
});

test('rejects a Host mismatch and does not trust forwarded-host spoofing', () => {
  assert.equal(isAllowedMutationOrigin(request('https://aiearn.chat/api/diamond-flip', 'https://aiearn.chat', 'evil.example', { 'x-forwarded-host': 'aiearn.chat' }), production), false);
  assert.equal(isAllowedMutationOrigin(request('https://evil.example/api/diamond-flip', 'https://aiearn.chat', 'evil.example', { 'x-forwarded-host': 'aiearn.chat' }), production), false);
});

test('missing Origin remains permitted for bearer clients, but cross-site fetch metadata is rejected', () => {
  assert.equal(isAllowedMutationOrigin(request('https://aiearn.chat/api/diamond-flip', null, 'aiearn.chat'), production), true);
  assert.equal(isAllowedMutationOrigin(request('https://aiearn.chat/api/diamond-flip', null, 'aiearn.chat', { 'sec-fetch-site': 'cross-site' }), production), false);
  assert.equal(isAllowedMutationOrigin(request('https://aiearn.chat/api/diamond-flip', null, 'aiearn.chat', { Referer: 'https://evil.example/page' }), production), false);
  assert.equal(isAllowedMutationOrigin(request('https://aiearn.chat/api/diamond-flip', null, 'aiearn.chat', { Referer: 'https://aiearn.chat/page' }), production), true);
});

test('local development allows same-origin HTTP only on loopback', () => {
  assert.equal(isAllowedMutationOrigin(request('http://localhost:3000/api', 'http://localhost:3000', 'localhost:3000'), { NODE_ENV: 'development' }), true);
  assert.equal(isAllowedMutationOrigin(request('http://127.0.0.1:3000/api', 'http://127.0.0.1:3000', '127.0.0.1:3000'), { NODE_ENV: 'development' }), true);
  assert.equal(isAllowedMutationOrigin(request('http://evil.example/api', 'http://evil.example', 'evil.example'), { NODE_ENV: 'development' }), false);
});
