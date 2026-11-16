import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { validateSupply } from '../src/lib/roadmap/supply.ts';

const source = path => readFile(new URL(path, import.meta.url), 'utf8');
async function moduleUrl(path, dependencies = {}) {
  let code = await source(path);
  for (const [specifier, replacement] of Object.entries(dependencies)) code = code.replaceAll(`'${specifier}'`, JSON.stringify(replacement));
  code = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  for (const name of ['react', 'react/jsx-runtime']) code = code.replaceAll(`"${name}"`, JSON.stringify(import.meta.resolve(name))).replaceAll(`'${name}'`, JSON.stringify(import.meta.resolve(name)));
  return 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
}
const supplyUrl = new URL('../src/lib/roadmap/supply.ts', import.meta.url).href;
const contentUrl = new URL('../src/lib/roadmap/content.ts', import.meta.url).href;
const topicsUrl = await moduleUrl('../src/lib/roadmap/topics.ts', { './content': contentUrl });
const { topics, topicFromHash } = await import(topicsUrl);
const { article } = await import(contentUrl);
const { loadSupply } = await import(await moduleUrl('../src/lib/roadmap/supply-source.ts', { './supply': supplyUrl }));
const { parsePublicSupply, fetchPublicSupply } = await import(await moduleUrl('../src/lib/roadmap/supply-client.ts', { './supply': supplyUrl }));
const config = { configured: true, supabaseUrl: 'https://private-project.example.test', serviceKey: 'never-publish-this-test-key' };
const raw = (extra = {}) => ({ status:'verified', dataTimestamp:'2026-11-12T12:00:00Z', lifetimeMinted:'1000', totalSupply:'900', circulatingSupply:'500', totalBurned:'100', stakedLocked:'400', ...extra });
const publicSnapshot = extra => validateSupply(raw(extra));
const response = (data, status = 200) => Response.json(data, { status });
const request = (fetcher, timeout = 100) => fetchPublicSupply(new AbortController().signal, fetcher, timeout);

test('six topics partition all original blocks exactly once, in original order', () => {
  assert.deepEqual(topics.map(t => t.label), ['Overview','Diamond Minting','Diamond Utility','Supply & Economics','Roadmap Stages','Future Vision']);
  assert.deepEqual(topics.flatMap(t => t.blocks), article);
  assert.equal(new Set(topics.flatMap(t => t.blocks)).size, article.length);
});
test('article differs only in the user-approved Total Supply definition', async () => {
  assert.equal(createHash('sha256').update((await source('../src/lib/roadmap/content.ts'))
    .replace('The total quantity of diamonds minted since inception, including diamonds permanently burned.', 'The total quantity of diamonds minted since inception, less diamonds permanently burned.')
    .replace('Total Supply = Lifetime Minted.', 'Total Supply = Lifetime Minted − Lifetime Burned.')
    .replace('Circulating Supply = Total Supply − Total Burned − Staked / Locked.', 'Circulating Supply = Total Supply − Staked / Locked.')).digest('hex'), '2c5314de1b5c188bc9ecd1eb4b6db46e2731040077afe0ae7e45d487c5125153');
});
test('all shareable topic hashes resolve; unrelated anchors remain separate', () => {
  for (const topic of topics) assert.equal(topicFromHash('#'+topic.id), topic.id);
  assert.equal(topicFromHash('#roadmap-article'),null);
  assert.equal(topicFromHash('#unknown'),null);
});
test('topic component renders six labelled panels with only Overview visible', async () => {
  const css = 'data:text/javascript,export default new Proxy({},{get:(_,key)=>String(key)})';
  const { RoadmapTopics } = await import(await moduleUrl('../src/components/roadmap/RoadmapTopics.tsx', {
    '@/lib/roadmap/topics':topicsUrl, '@/app/roadmap/roadmap.module.css':css,
  }));
  const html=renderToStaticMarkup(React.createElement(RoadmapTopics));
  assert.equal((html.match(/role="tab"/g)||[]).length,6);
  assert.equal((html.match(/role="tabpanel"/g)||[]).length,6);
  assert.equal((html.match(/hidden=""/g)||[]).length,5);
  assert.equal((html.match(/aria-selected="true"/g)||[]).length,1);
  for(const topic of topics) assert.ok(html.includes(`aria-controls="${topic.id}"`));
  assert.match(html,/id="overview"[^>]*role="tabpanel"[^>]*tabindex="0"/);
  assert.ok(html.includes('Roadmap Notice'));
});
test('topic navigation registers history sync, focus and all tab keyboard controls', async () => {
  const code=await source('../src/components/roadmap/RoadmapTopics.tsx');
  for(const key of ['ArrowRight','ArrowLeft','ArrowUp','ArrowDown','Home','End']) assert.ok(code.includes(`'${key}'`));
  assert.match(code,/addEventListener\('hashchange', sync\)/);
  assert.match(code,/addEventListener\('popstate', sync\)/);
  assert.match(code,/history.pushState/);
  assert.match(code,/links.current\[next\]\?\.focus\(\)/);
});
test('server reuses a service-only reporting RPC and allowlists public output', async () => {
  const diagnostics=[];
  const data=await loadSupply(config, async(url,init)=>{
    assert.equal(url,config.supabaseUrl+'/rest/v1/rpc/get_public_roadmap_supply');
    assert.equal(init.headers.Authorization,'Bearer '+config.serviceKey);
    assert.equal(init.body,'{}');
    return response(raw({privateAccount:'do-not-publish'}));
  },event=>diagnostics.push(event));
  assert.deepEqual(data,publicSnapshot());
  assert.deepEqual(diagnostics,[]);
  assert.doesNotMatch(JSON.stringify(data),/privateAccount|lifetimeMinted|test-key/);
});
test('server diagnostics distinguish missing RPC and permission failure safely', async () => {
  for(const [httpStatus,code,expected] of [[404,'PGRST202','REPORTING_RPC_MISSING'],[403,'42501','REPORTING_PERMISSION_DENIED'],[500,'XX000','UPSTREAM_UNAVAILABLE']]) {
    const diagnostics=[];
    const result=await loadSupply(config,async()=>response({code,message:config.serviceKey},httpStatus),event=>diagnostics.push(event));
    assert.equal(result.status,'unavailable');
    assert.deepEqual(diagnostics,[{code:expected,httpStatus}]);
    assert.doesNotMatch(JSON.stringify(diagnostics),/private-project|never-publish/);
  }
});
test('missing config performs no network request and logs only a fixed code', async () => {
  const events=[];
  const result=await loadSupply({...config,configured:false},async()=>{throw Error('must not fetch');},event=>events.push(event));
  assert.equal(result.status,'unavailable');
  assert.deepEqual(events,[{code:'CONFIGURATION_MISSING'}]);
});
test('server catches invalid JSON and timeout without raw errors', async () => {
  for(const fetcher of [async()=>new Response('<html>private</html>'),async()=>{throw new DOMException('private','TimeoutError');}]) {
    const events=[];
    assert.equal((await loadSupply(config,fetcher,event=>events.push(event))).status,'unavailable');
    assert.equal(events.length,1);
    assert.doesNotMatch(JSON.stringify(events),/private/);
  }
});
test('server rejects mismatched financial identities', async () => {
  assert.equal((await loadSupply(config,async()=>response(raw({circulatingSupply:'501'})),()=>{})).status,'unreconciled');
});
test('all legitimate zero values survive server and client validation', async () => {
  const zero=raw({lifetimeMinted:'0',totalSupply:'0',circulatingSupply:'0',totalBurned:'0',stakedLocked:'0'});
  const data=await loadSupply(config,async()=>response(zero),()=>{});
  const received=await request(async()=>response(data));
  assert.equal(received.status,'verified');
  for(const key of ['totalSupply','circulatingSupply','totalBurned','stakedLocked']) assert.equal(BigInt(received[key]).toLocaleString(),'0');
});
test('independent fixture accounts for segregated obligations without shares/exposure duplication', async () => {
  // Whole diamonds already issued: 1000. Completed recorded burns: 100.
  // Each remaining diamond is in exactly one of these disjoint asset accounts.
  const fixture={walletAvailable:500n,walletReserved:80n,poolEquity:170n,poolClaimable:30n,poolWithdrawals:20n,predictionUnclaimed:60n,referralUnclaimed:40n};
  const ownershipShares=999n, acceptedExposure=50n; // Claims/subsets, never additional assets.
  const locked=Object.entries(fixture).filter(([key])=>key!=='walletAvailable').reduce((sum,[,amount])=>sum+amount,0n);
  assert.equal(locked,400n);
  assert.notEqual(locked+ownershipShares+acceptedExposure,400n);
  const result=await loadSupply(config,async()=>response(raw({stakedLocked:String(locked),circulatingSupply:String(fixture.walletAvailable)})),()=>{});
  assert.deepEqual([result.totalSupply,result.circulatingSupply,result.totalBurned,result.stakedLocked],['1000','500','100','400']);
  // Payout failure refunds 30 reserved diamonds: outstanding supply is unchanged.
  assert.equal(validateSupply(raw({circulatingSupply:'530',stakedLocked:'370'})).totalSupply,'1000');
  // Completed verified redemption burns the 30 instead of moving it to available.
  assert.equal(validateSupply(raw({totalSupply:'870',totalBurned:'130',stakedLocked:'370'})).status,'verified');
  // Claiming 60 settled winnings releases an existing liability, not new minting.
  assert.equal(validateSupply(raw({circulatingSupply:'560',stakedLocked:'340'})).status,'verified');
});
test('client omits credentials, bypasses browser error cache and accepts valid response', async () => {
  const data=await request(async(url,init)=>{
    assert.equal(url,'/api/public/roadmap/supply');assert.equal(init.credentials,'omit');assert.equal(init.cache,'no-store');
    return response(publicSnapshot());
  });
  assert.equal(data.status,'verified');
});
test('client HTTP errors and explicit reconciliation errors leave loading path', async () => {
  assert.equal((await request(async()=>response({status:'unavailable'},503))).status,'unavailable');
  assert.equal((await request(async()=>response({status:'unreconciled'},503))).status,'unreconciled');
  assert.equal((await request(async()=>response(publicSnapshot(),500))).status,'unavailable');
});
test('HTML deployment fallback and malformed JSON reject instead of remaining pending', async () => {
  await assert.rejects(request(async()=>new Response('<html>app shell</html>',{headers:{'Content-Type':'text/html'}})),/CONTENT_TYPE/);
  await assert.rejects(request(async()=>new Response('{broken',{headers:{'Content-Type':'application/json'}})));
});
test('fetch and body-read stalls are bounded by the full request deadline', async () => {
  await assert.rejects(request(async()=>new Promise(()=>{}),5),/TIMEOUT/);
  await assert.rejects(request(async()=>({headers:new Headers({'Content-Type':'application/json'}),ok:true,json:()=>new Promise(()=>{})}),5),/TIMEOUT/);
});
test('abort cancels pending work, and a subsequent retry can succeed', async () => {
  const controller=new AbortController();
  const pending=fetchPublicSupply(controller.signal,async()=>new Promise(()=>{}),100);
  controller.abort();
  await assert.rejects(pending,/ABORTED/);
  await assert.rejects(request(async()=>{throw Error('offline');}));
  assert.equal((await request(async()=>response(publicSnapshot()))).status,'verified');
});
test('client rejects inconsistent or malformed verified values', () => {
  assert.equal(parsePublicSupply({...publicSnapshot(),stakedLocked:'401'}).status,'unreconciled');
  for(const value of [null,undefined,'-1','1.5',50]) assert.throws(()=>parsePublicSupply({...publicSnapshot(),circulatingSupply:value}));
});
test('refresh strategy is visibility aware and throttled; no account APIs', async () => {
  const code=await source('../src/components/roadmap/SupplyDashboard.tsx');
  assert.match(code,/document.visibilityState === 'visible'/);
  assert.match(code,/Date.now\(\) - lastAttempt.current >= SUPPLY_REFRESH_MS/);
  assert.match(code,/if \(request.current\) return/);
  assert.match(code,/setLoading\(false\)/);
  assert.match(code,/\? 'Refresh statistics' : 'Retry'/);
  assert.doesNotMatch(code,/SUPABASE|Bearer|profile\/settings/);
});
test('public GET returns verified aggregates or a non-cacheable failure, without authentication', async () => {
  for(const data of [publicSnapshot(),{...publicSnapshot(),status:'unavailable',totalSupply:null,circulatingSupply:null,totalBurned:null,stakedLocked:null,dataTimestamp:null}]) {
    const dependency='data:text/javascript;base64,'+Buffer.from(`export async function readSupply(){return ${JSON.stringify(data)}}`).toString('base64');
    const api=await import(await moduleUrl('../src/app/api/public/roadmap/supply/route.ts',{'@/lib/roadmap/supply-server':dependency}));
    const reply=await api.GET();
    assert.equal(reply.status,data.status==='verified'?200:503);
    assert.deepEqual(await reply.json(),data);
    assert.equal(reply.headers.get('cache-control'),data.status==='verified'?'public, max-age=60, s-maxage=300':'no-store');
    assert.deepEqual(Object.keys(api).sort(),['GET','dynamic']);
  }
});
test('fully burned supply remains in Total Supply while circulating and locked are zero', async () => {
  const internal=raw({lifetimeMinted:'100',totalSupply:'0',totalBurned:'100',circulatingSupply:'0',stakedLocked:'0'});
  const result=await loadSupply(config,async()=>response(internal),()=>{});
  const received=await request(async()=>response(result));
  assert.equal(received.status,'verified');
  assert.deepEqual([received.totalSupply,received.totalBurned,received.circulatingSupply,received.stakedLocked],['100','100','0','0']);
});
