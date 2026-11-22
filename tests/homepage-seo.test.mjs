import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('homepage is public server-rendered content with canonical and social metadata', async () => {
  const [page, app, sitemap] = await Promise.all([
    read('../src/app/page.tsx'),
    read('../src/components/App.tsx'),
    read('../src/app/sitemap.ts'),
  ]);
  assert.match(page, /const title = 'AI EARN \| AI Chat, Diamond Rewards & Solana Ecosystem'/);
  assert.match(page, /const description = 'Chat with AI, collect diamonds for eligible conversations/);
  assert.match(page, /export const metadata: Metadata/);
  assert.match(page, /alternates:\s*\{ canonical: siteUrl \}/);
  assert.match(page, /const siteUrl = 'https:\/\/aiearn\.chat\/'/);
  assert.match(page, /readEcosystemStats\(\), readLatestPublicPayoutSignature\(\)/);
  assert.match(page, /<HomeTransparency stats=\{ecosystemStats\}/);
  const transparency = await read('../src/components/home/HomeTransparency.tsx');
  assert.match(transparency, /AI EARN in Numbers/);
  assert.match(transparency, /Total Registered Users/);
  assert.match(transparency, /Total USDC Paid/);
  assert.match(transparency, /Verified Payouts/);
  assert.match(transparency, /solscan\.io\/tx/);
  assert.match(transparency, /temporarily unavailable/);
  const css = await read('../src/app/home.module.css');
  assert.match(css, /\.transparencyStats\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css, /@media\(max-width:680px\)[\s\S]*?\.transparencyStats\{gap:8px\}/);
  assert.match(page, /openGraph:/);
  assert.match(page, /twitter:/);
  assert.match(page, /application\/ld\+json/);
  assert.match(page, /How AI EARN works|One conversation at a time/);
  assert.match(page, /liquidity positions can lose value|positions can lose value/);
  assert.doesNotMatch(page, /href="\/treasury"|Public Treasury/);
  assert.match(await read('../src/app/treasury/page.tsx'), /notFound\(\)/);
  assert.doesNotMatch(sitemap, /\/treasury/);
  assert.match(app, /\['\/', '\/roadmap', '\/treasury'\]\.includes\(pathname\) \? null/);
  assert.match(app, /pathname === '\/dashboard' && <Dashboard/);
  assert.match(sitemap, /\{ url: siteUrl \}/);
});
