import test from 'node:test';
import assert from 'node:assert/strict';
import sitemap from '../src/app/sitemap.ts';
import robots from '../src/app/robots.ts';

test('sitemap lists only canonical public pages', async () => {
  const entries=await sitemap();
  assert.deepEqual(entries.map((entry) => entry.url), [
    'https://aiearn.chat/',
    'https://aiearn.chat/roadmap',
    'https://aiearn.chat/careers',
    'https://aiearn.chat/blog',
  ]);
  assert.ok(entries.every((entry) => !/\/api\/|\/admin|\/dashboard|\/login|\/register|\/careers\/workspace/.test(entry.url)));
});

test('production robots metadata advertises sitemap and leaves public pages crawlable', () => {
  process.env.CONTEXT = 'production';
  const metadata = robots();
  assert.equal(metadata.sitemap, 'https://aiearn.chat/sitemap.xml');
  assert.deepEqual(metadata.rules.allow, ['/', '/roadmap', '/careers', '/prompts', '/branding/', '/blog', '/blog/media/']);
  assert.ok(metadata.rules.disallow.includes('/api/'));
  assert.ok(metadata.rules.disallow.includes('/dashboard'));
  assert.ok(metadata.rules.disallow.includes('/admin'));
  assert.ok(metadata.rules.disallow.includes('/careers/workspace'));
});

test('preview robots remain blocked when only the build context is available', () => {
  const context = process.env.CONTEXT;
  const build = process.env.AI_EARN_OPERATIONS_BUILD_CONTEXT;
  try {
    delete process.env.CONTEXT;
    process.env.AI_EARN_OPERATIONS_BUILD_CONTEXT = 'deploy-preview';
    assert.deepEqual(robots(), { rules: { userAgent: '*', disallow: '/' } });
  } finally {
    if (context === undefined) delete process.env.CONTEXT; else process.env.CONTEXT = context;
    if (build === undefined) delete process.env.AI_EARN_OPERATIONS_BUILD_CONTEXT; else process.env.AI_EARN_OPERATIONS_BUILD_CONTEXT = build;
  }
});
