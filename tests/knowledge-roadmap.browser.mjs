// The control endpoint is a disposable local test fixture, never an application route.
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.KNOWLEDGE_BROWSER_MODULE||'playwright');
const origin=process.env.KNOWLEDGE_TEST_ORIGIN||'http://127.0.0.1:3107', fixture='http://127.0.0.1:3118';
assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:390,height:900}});
 await page.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/api/public/roadmap/supply')return route.fulfill({json:{status:'unavailable'}});
  return route.continue();
 });
 await page.request.post(fixture+'/__test/reset');
 await page.goto(origin+'/roadmap#diamond-utility');
 await page.getByRole('tab',{name:'Diamond Utility',exact:true}).click();
 await page.getByText('AI EARN intends to introduce a peer-to-peer Diamond Market connecting users who wish to acquire diamonds with users willing to sell them.',{exact:true}).waitFor();
 const before=await (await page.request.get(fixture+'/__test/state')).json();
 await page.request.post(fixture+'/__test/development');
 await page.reload();
 await page.getByRole('tab',{name:'Diamond Utility',exact:true}).click();
 await page.getByText('Diamond Market is in development and has not launched.',{exact:true}).waitFor();
 const after=await (await page.request.get(fixture+'/__test/state')).json();
 assert.ok(after.calls>before.calls,'SSR checks publication revision on each navigation');
 assert.equal(await page.getByRole('tab').count(),6);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.request.post(fixture+'/__test/reset');
 console.log('PASS published roadmap source update appears in the existing page without a rebuild, restart or layout change');
}finally{await browser.close();}
