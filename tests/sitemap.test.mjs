import test from 'node:test';
import assert from 'node:assert/strict';
import sitemap from '../src/app/sitemap.ts';
import robots from '../src/app/robots.ts';

test('sitemap lists only canonical public pages', () => {
  assert.deepEqual(sitemap().map((entry) => entry.url), [
    'https://aiearn.chat/roadmap',
    'https://aiearn.chat/treasury',
  ]);
  assert.ok(sitemap().every((entry) => !/\/api\/|\/admin|\/dashboard|\/login|\/register/.test(entry.url)));
});

test('production robots metadata advertises sitemap and leaves public pages crawlable', () => {
  process.env.CONTEXT = 'production';
  const metadata = robots();
  assert.equal(metadata.sitemap, 'https://aiearn.chat/sitemap.xml');
  assert.deepEqual(metadata.rules.allow, ['/roadmap', '/treasury', '/branding/']);
  assert.ok(metadata.rules.disallow.includes('/api/'));
  assert.ok(metadata.rules.disallow.includes('/dashboard'));
  assert.ok(metadata.rules.disallow.includes('/admin'));
});
