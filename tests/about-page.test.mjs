import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';

const homepage=readFileSync(new URL('../src/app/page.tsx',import.meta.url),'utf8');
const organizationRoutes=readFileSync(new URL('../src/app/studyweb3/page.tsx',import.meta.url),'utf8');
const blog=readFileSync(new URL('../src/app/blog/[slug]/page.tsx',import.meta.url),'utf8');

test('footer About is an inline native disclosure and the disclaimer is removed',()=>{
  assert.match(homepage,/<details className=\{styles\.aboutDisclosure\}><summary>About<\/summary>/);
  assert.doesNotMatch(homepage,/<Link href="\/about">About<\/Link>/);
  assert.doesNotMatch(homepage,/Digital rewards have no guaranteed cash value\. Feature eligibility and availability may change\./);
  assert.match(homepage,/About AI EARN/);
  assert.match(homepage,/The organization behind AI EARN/);
  assert.match(homepage,/Our long-term vision/);
  assert.match(homepage,/Studyweb3 is the organization behind AI EARN/);
  assert.match(homepage,/interconnected digital ecosystems/);
  assert.match(homepage,/href="https:\/\/x\.com\/studyweb3_0\?s=11"/);
  assert.match(homepage,/<Studyweb3Logo\/>/);
  assert.doesNotMatch(homepage,/open>/);
});

test('organization schema is sitewide, consistent, and connected to AI EARN',()=>{
  assert.match(homepage,/'@type': 'Organization'/);
  assert.match(homepage,/'@id': organizationId/);
  assert.match(homepage,/sameAs: \['https:\/\/x\.com\/studyweb3_0\?s=11'\]/);
  assert.match(homepage,/publisher: \{ '@id': organizationId \}/);
  assert.match(homepage,/creator: \{ '@id': organizationId \}/);
  assert.match(blog,/SITE\+'\/#organization'/);
});

test('the About description and logo are server-rendered from the homepage source',()=>{
  assert.doesNotMatch(homepage,/useEffect|fetch\(|onClick=/);
  assert.match(homepage,/<details className=\{styles\.aboutDisclosure\}><summary>About<\/summary><div className=\{styles\.aboutContent\}>[\s\S]*?<\/div><\/details>/);
  const logo=readFileSync(new URL('../public/branding/studyweb3-logo.png',import.meta.url));
  assert.deepEqual([...logo.subarray(0,8)],[137,80,78,71,13,10,26,10]);
});

test('legacy Studyweb3 route returns to the homepage and no standalone About page remains',()=>{
  assert.match(organizationRoutes,/permanentRedirect\('\/'\)/);
  assert.equal(existsSync(new URL('../src/app/about/page.tsx',import.meta.url)),false);
});
