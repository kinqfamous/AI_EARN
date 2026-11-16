// Controlled loopback fixtures; no external writes or real financial actions.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {browser,setup,origin} from './helpers/campaign-browser.mjs';
const calls=[];
try{
const t=await setup(1280,false,null);
await t.context.route('**/api/chat/history',r=>r.fulfill({json:{conversations:[],messages:[],legacyImportComplete:true}}));
await t.context.route('**/api/chat',r=>r.fulfill({json:{utcDate:new Date().toISOString().slice(0,10),quotaResetAt:null}}));
t.page.on('request',r=>{const u=new URL(r.url());if(u.pathname.startsWith('/api/'))calls.push({path:u.pathname,method:r.method(),hasAuth:!!r.headers().authorization});});
await t.page.goto(origin+'/dashboard');await t.page.waitForTimeout(1000);
for(const path of ['/premium','/chat','/dashboard','/earn-more','/dashboard']){
 if(path==='/earn-more') await t.page.getByRole('button',{name:/Earn More/}).first().click();
 else await t.page.locator(`a[href="${path}"]`).first().click();await t.page.waitForTimeout(700);
}
await t.page.evaluate(()=>{document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'));});
await t.page.waitForTimeout(1000);
await t.page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'));});
const beforeHidden=calls.length;await t.page.waitForTimeout(1100);assert.equal(calls.length,beforeHidden,'hidden app issues no refresh requests');
const second=await t.context.newPage();const secondCalls=[];second.on('request',r=>{if(new URL(r.url()).pathname==='/api/activity/heartbeat')secondCalls.push(r.url());});await second.goto(origin+'/dashboard');await second.waitForTimeout(800);assert.equal(secondCalls.length,0,'second tab reuses recent heartbeat presence timestamp');await second.close();
const scanner=await t.page.request.get(origin+'/wp-admin/install.php');assert.equal(scanner.status(),404);assert.equal((await scanner.text()).trim(),'Not found.');
const count=Object.fromEntries([...new Set(calls.map(c=>c.path))].sort().map(p=>[p,calls.filter(c=>c.path===p).length]));
await t.context.close();
const anon=await browser.newContext();const p=await anon.newPage();const anonCalls=[];
await anon.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(u.pathname.startsWith('/api/')){anonCalls.push(u.pathname);return r.fulfill({status:['/api/plans','/api/maintenance'].includes(u.pathname)?200:401,json:u.pathname==='/api/maintenance'?{enabled:false}:{code:'AUTH_REQUIRED'}});}return r.continue();});
await p.goto(origin+'/login');await p.waitForTimeout(1500);await anon.close();
assert.equal(anonCalls.some(p=>['/api/chat','/api/chat/history','/api/admin/access','/api/diamonds'].includes(p)),false,'no private read before auth');
assert.equal(count['/api/activity/heartbeat'],1);assert.ok(count['/api/diamonds']<=3);assert.ok(count['/api/maintenance']<=2);assert.ok(calls.filter(c=>['/api/diamonds','/api/chat/history','/api/chat','/api/admin/access'].includes(c.path)).every(c=>c.hasAuth));
const result={count,unauthenticatedRequests:anonCalls,total:calls.length,hiddenTabRequests:0,secondTabHeartbeats:secondCalls.length,scannerStatus:scanner.status()};console.log(JSON.stringify(result,null,2));
await writeFile('docs/netlify-compute-evidence/browser-after.json',JSON.stringify(result,null,2)+'\n');
}finally{await browser.close();}
