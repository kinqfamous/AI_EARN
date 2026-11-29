import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateSupply } from '../src/lib/roadmap/supply.ts';
import { article, milestones } from '../src/lib/roadmap/content.ts';
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const snapshot = (extra = {}) => ({ status: 'verified', dataTimestamp: '2026-11-12T12:00:00Z', lifetimeMinted: '1000', totalSupply: '900', totalBurned: '100', circulatingSupply: '500', stakedLocked: '400', ...extra });
test('publishes reconciled aggregates and strips private/internal fields', () => {
  const result = validateSupply(snapshot({ email: 'private@example.test', lifetimeMinted: '1000', userId: 'private' }));
  assert.equal(result.status, 'verified');
  assert.deepEqual(Object.keys(result).sort(), ['status','dataTimestamp','totalSupply','totalBurned','circulatingSupply','stakedLocked'].sort());
});
test('preserves exact values beyond safe JS integers', () => {
  const n = '900719925474099300000';
  assert.equal(validateSupply(snapshot({ lifetimeMinted:n,totalSupply:n,totalBurned:'0',circulatingSupply:n,stakedLocked:'0' })).totalSupply, n);
});
test('rejects negative, fractional, malformed and missing totals', () => {
  for (const value of ['-1', '1.5', 'NaN', 500, null, undefined]) assert.notEqual(validateSupply(snapshot({circulatingSupply:value})).status, 'verified');
});
test('does not clamp mismatched supply or trust a verified label', () => {
  for (const extra of [{totalSupply:'901'},{stakedLocked:'401'},{lifetimeMinted:'99'},{totalBurned:'1001'}]) {
    const result = validateSupply(snapshot(extra));
    assert.equal(result.status, 'unreconciled');
    assert.equal(result.totalSupply, null);
  }
});
test('unavailable and unreconciled responses expose no values', () => {
  for (const status of ['unavailable','unreconciled']) assert.equal(validateSupply(snapshot({status})).circulatingSupply, null);
  assert.equal(validateSupply(null).status,'unavailable');
  assert.equal(validateSupply(snapshot({dataTimestamp:'invalid'})).status,'unavailable');
});
test('reservations and completed burns preserve lifetime minted total supply', () => {
  const reserved = validateSupply(snapshot({circulatingSupply:'400',stakedLocked:'500'}));
  assert.equal(reserved.totalSupply,'1000');
  const completed = validateSupply(snapshot({totalBurned:'200',totalSupply:'800',circulatingSupply:'400',stakedLocked:'400'}));
  assert.equal(completed.status,'verified');
  assert.equal(completed.totalSupply,'1000');
});
test('unclaimed rewards move between buckets without minting', () => {
  assert.equal(validateSupply(snapshot({circulatingSupply:'550',stakedLocked:'350'})).status,'verified');
  assert.equal(validateSupply(snapshot({circulatingSupply:'550',stakedLocked:'400'})).status,'unreconciled');
});
test('approved article and timeline contain all sections without forbidden economics', () => {
  assert.equal(milestones.length,5);
  const headings=article.filter(b=>b.kind==='section').map(b=>b.text);
  assert.equal(headings.length,9);
  for(let i=1;i<=9;i++) assert.ok(headings[i-1].startsWith(`${i}.`));
  const copy=JSON.stringify({article,milestones});
  assert.doesNotMatch(copy,/airdrop|\d+\s*%|\$\s*\d|hold diamonds to qualify/i);
  for (const phrase of ['Stage 01','Stage 02','Stage 03','Stage 04','Stage 05','Roadmap Notice','Administrative Adjustments','not be automatically reduced']) assert.ok(copy.includes(phrase),phrase);
});
test('public document bypasses account component before private hooks mount', () => {
  const app=read('../src/components/App.tsx');
  assert.match(app,/\['\/','\/roadmap','\/treasury'[^\]]*\]\.includes\(pathname\)[^\n]*\? <>\{children\}<\/> : <AccountApp/);
  assert.match(app,/Referrals<\/Button><Button onClick=\{\(\) => goto\('\/roadmap'\)\}/);
  assert.match(app,/Roadmap<\/Button><a className="btn" href="https:\/\/x.com\/AiearnChat"/);
  const nav=app.slice(app.indexOf('function MobileNav'),app.indexOf('function MobileNav')+1800);
  assert.doesNotMatch(nav,/\/roadmap/);
});
test('endpoint has bounded cached reads, no auth requirement and no mutation handlers', () => {
  const api=read('../src/app/api/public/roadmap/supply/route.ts');
  assert.match(read('../src/lib/roadmap/supply-server.ts'),/revalidate: 300/);
  assert.match(read('../src/lib/roadmap/supply-source.ts'),/AbortSignal.timeout\(10_000\)/);
  assert.doesNotMatch(api,/requireUser|export async function (POST|PUT|PATCH|DELETE)/);
  assert.doesNotMatch(read('../src/components/roadmap/SupplyDashboard.tsx'),/SUPABASE|Bearer|setInterval/);
});
test('SQL uses disjoint asset buckets and validates actual balances', () => {
  const sql=read('../supabase/migrations/202611120001_public_roadmap_supply.sql');
  assert.match(sql,/prediction_allocations where claimed_at is null/);
  assert.match(sql,/REFERRAL_COMMISSION' and claimed_at is null/);
  assert.match(sql,/w.reserved \+ o.prediction \+ o.referral \+ p.equity \+ p.claimable \+ p.withdrawals locked/);
  assert.match(sql,/minted-burned=available\+locked/);
  assert.match(sql,/full join reservation_ledger/);
  assert.match(sql,/diamond_flip_reconciled_deep\(\)/);
  assert.match(sql,/revoke all .* from public, anon, authenticated/);
  assert.doesNotMatch(sql,/\b(insert into|update public|delete from|greatest)\b/i);
});
test('article precedes timeline, statistics and contacts; canonical is production', () => {
  const page=read('../src/app/roadmap/page.tsx');
  assert.ok(page.indexOf('<RoadmapTopics topics={topics}/>')<page.indexOf('<ol'));
  assert.ok(page.indexOf('<ol')<page.indexOf('<SupplyDashboard/>'));
  assert.ok(page.indexOf('<SupplyDashboard/>')<page.indexOf('id="contact-title"'));
  assert.match(page,/canonical: 'https:\/\/aiearn.chat\/roadmap'/);
  assert.match(read('../src/middleware.ts'),/context !== 'production'[\s\S]*?X-Robots-Tag', 'noindex, nofollow'/);
});
test('public total includes burned supply from the reconciled database snapshot', () => {
  const result = validateSupply(snapshot({ lifetimeMinted:'4167',totalSupply:'3196',circulatingSupply:'2908',totalBurned:'971',stakedLocked:'288' }));
  assert.equal(result.status,'verified');
  assert.equal(result.totalSupply,'4167');
  assert.equal(BigInt(result.totalSupply),BigInt(result.circulatingSupply)+BigInt(result.stakedLocked)+BigInt(result.totalBurned));
});
test('completed burns reduce outstanding accounts without reducing lifetime Total Supply', () => {
  const before=validateSupply(snapshot({lifetimeMinted:'100',totalSupply:'100',totalBurned:'0',circulatingSupply:'70',stakedLocked:'30'}));
  const after=validateSupply(snapshot({lifetimeMinted:'100',totalSupply:'70',totalBurned:'30',circulatingSupply:'70',stakedLocked:'0'}));
  assert.equal(before.totalSupply,'100');assert.equal(after.totalSupply,'100');
  assert.equal(after.circulatingSupply,'70');assert.equal(after.totalBurned,'30');
});
