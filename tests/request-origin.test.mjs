import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedMutationOrigin } from '../src/lib/security/request-origin.ts';

test('allows same-origin and bearer-authenticated clients without Origin', () => {
  assert.equal(isAllowedMutationOrigin('https://app.example.com/api/profile', 'https://app.example.com'), true);
  assert.equal(isAllowedMutationOrigin('https://app.example.com/api/profile', null), true);
});

test('rejects cross-origin, opaque, malformed and insecure production origins', () => {
  assert.equal(isAllowedMutationOrigin('https://app.example.com/api/profile', 'https://evil.example'), false);
  assert.equal(isAllowedMutationOrigin('https://app.example.com/api/profile', 'null'), false);
  assert.equal(isAllowedMutationOrigin('https://app.example.com/api/profile', 'not-an-origin'), false);
  assert.equal(isAllowedMutationOrigin('https://app.example.com/api/profile', 'http://app.example.com'), false);
});

test('permits local HTTP development origins', () => {
  assert.equal(isAllowedMutationOrigin('http://localhost:3000/api/profile', 'http://localhost:3000'), true);
  assert.equal(isAllowedMutationOrigin('http://127.0.0.1:3000/api/profile', 'http://127.0.0.1:3000'), true);
});
