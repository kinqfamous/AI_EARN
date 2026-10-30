import test from 'node:test';
import assert from 'node:assert/strict';
import { maskPublicUsername } from '../src/lib/leaderboard/privacy.ts';

test('short public usernames are mostly or entirely masked', () => {
  assert.equal(maskPublicUsername('AI'), '**');
  assert.equal(maskPublicUsername('Bob'), 'B***');
  assert.equal(maskPublicUsername('Alice'), 'A***');
});

test('long public usernames retain only two leading and trailing characters', () => {
  assert.equal(maskPublicUsername('CryptoKing'), 'Cr***ng');
  assert.equal(maskPublicUsername('DiamondHunter'), 'Di***er');
  assert.equal(maskPublicUsername('Alice123'), 'Al***23');
});
