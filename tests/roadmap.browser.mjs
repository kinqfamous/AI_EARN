// Local-only browser tests; public API fixtures never create financial records.
// ROADMAP_BROWSER_MODULE=/absolute/path/to/playwright/index.mjs
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.ROADMAP_BROWSER_MODULE || 'playwright');
const origin = process.env.ROADMAP_TEST_ORIGIN || 'http://127.0.0.1:3107';
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const browser = await chromium.launch({ headless:true });
const supply = { status:'verified',dataTimestamp:'2026-11-12T12:00:00Z',totalSupply:'1000',circulatingSupply:'500',totalBurned:'100',stakedLocked:'400' };
const zero = {...supply,totalSupply:'0',circulatingSupply:'0',totalBurned:'0',stakedLocked:'0'};
const ecosystem = { status:'verified',registeredUsers:'1250',totalPaidUsdcBaseUnits:'123456789',payoutCount:'45',dataTimestamp:'2026-11-19T12:00:00Z' };
async function setup(width, theme, initial = 'success') {
  const context=await browser.newContext({viewport:{width,height:900},colorScheme:theme,reducedMotion:'reduce'});
  await context.addCookies([{name:'aiearn-theme',value:theme,url:origin}]);
  await context.addInitScript(theme => localStorage.setItem('aiearn-theme',theme),theme);
  const state={mode:initial,requests:[],errors:[]};
  const page=await context.newPage();
  page.on('pageerror',error=>state.errors.push(error.name));
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin) return route.abort();
    if(url.pathname.startsWith('/api/')) state.requests.push(url.pathname);
    if(url.pathname==='/api/public/roadmap/supply') {
      if(state.mode==='stall') return;
      if(state.mode==='html') return route.fulfill({status:200,contentType:'text/html',body:'<html>fallback</html>'});
      if(state.mode==='invalid-json') return route.fulfill({status:200,contentType:'application/json',body:'{broken'});
      const data=state.mode==='success'?supply:state.mode==='zero'?zero:state.mode==='mismatch'?{...supply,stakedLocked:'401'}:{status:state.mode==='unreconciled'?'unreconciled':'unavailable'};
      return route.fulfill({status:['unavailable','unreconciled'].includes(state.mode)?503:200,contentType:'application/json',body:JSON.stringify(data)});
    }
    if(url.pathname==='/api/public/roadmap/ecosystem-stats') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(ecosystem)});
    return route.continue();
  });
  return {context,page,state};
}
async function selected(page,id) {
  await page.waitForFunction(id=>document.querySelector('#tab-'+id)?.getAttribute('aria-selected')==='true',id);
  assert.equal(await page.getByRole('tabpanel').count(),1);
  assert.equal(await page.locator('#'+id).isVisible(),true);
}
async function fits(page) { assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),'horizontal overflow'); }
try {
  for(const width of [320,390,768,1280]) for(const theme of ['light','dark']) {
    const {context,page,state}=await setup(width,theme);
    await page.goto(origin+'/roadmap');
    await selected(page,'overview');
    await page.getByRole('button',{name:'Refresh statistics',exact:true}).waitFor();
    assert.deepEqual(await page.locator('dl dd>span').allTextContents(),['1,000','500','100','400']);
    assert.equal(await page.getByText('1,250',{exact:true}).count(),1);
    assert.equal(await page.getByText('123.456789 USDC',{exact:true}).count(),1);
    assert.equal(await page.getByRole('link',{name:'View Verified Payouts'}).getAttribute('href'),'/leaderboard?tab=payouts');
    assert.equal(await page.getByRole('tab').count(),6);
    assert.equal(await page.locator('html').evaluate(node=>node.classList.contains('dark-mode')),theme==='dark');
    await fits(page);
    await page.getByRole('tab',{name:'Diamond Utility',exact:true}).click();
    await selected(page,'diamond-utility');
    assert.equal(new URL(page.url()).hash,'#diamond-utility');
    assert.equal(await page.getByRole('heading',{name:'Diamond Market',exact:true}).isVisible(),true);
    assert.equal(await page.getByRole('heading',{name:'AI EARN — Phase 1 Journey',exact:true}).isVisible(),true);
    assert.equal(await page.getByRole('heading',{name:'Stay Connected With AI EARN',exact:true}).isVisible(),true);
    await fits(page);
    await page.goto(origin+'/roadmap#supply-economics');
    await selected(page,'supply-economics');
    await page.getByRole('tab',{name:'Roadmap Stages',exact:true}).click();
    await selected(page,'roadmap-stages');
    for(let stage=1;stage<=5;stage++) assert.equal(await page.getByRole('heading',{name:new RegExp('Stage 0'+stage)}).isVisible(),true);
    await page.getByRole('tab',{name:'Future Vision',exact:true}).click();
    await selected(page,'future-vision');
    await page.goBack();await selected(page,'roadmap-stages');
    await page.goBack();await selected(page,'supply-economics');
    await page.goForward();await selected(page,'roadmap-stages');
    await page.getByRole('tab',{name:'Roadmap Stages',exact:true}).focus();
    await page.keyboard.press('Home');await selected(page,'overview');
    await page.keyboard.press('End');await selected(page,'future-vision');
    await page.keyboard.press('ArrowRight');await selected(page,'overview');
    await page.keyboard.press('ArrowLeft');await selected(page,'future-vision');
    assert.equal(await page.locator(':focus').getAttribute('role'),'tab');
    await fits(page);
    assert.equal(state.requests.filter(path=>path==='/api/public/roadmap/supply').length,1);
    assert.equal(state.requests.filter(path=>path==='/api/public/roadmap/ecosystem-stats').length,1);
    assert.deepEqual(state.errors,[]);
    if(width===390 && theme==='dark') await page.screenshot({path:'/tmp/aiearn-roadmap-mobile-dark.png',fullPage:true});
    if(width===1280 && theme==='light') await page.screenshot({path:'/tmp/aiearn-roadmap-desktop-light.png',fullPage:true});
    console.log('PASS navigation/history/keyboard/layout/theme',width,theme);
    await context.close();
  }
  for(const mode of ['unavailable','unreconciled','html','invalid-json','mismatch']) {
    const {context,page,state}=await setup(390,'dark',mode);
    await page.goto(origin+'/roadmap');
    const retry=page.getByRole('button',{name:'Retry',exact:true});
    await retry.waitFor();assert.equal(await retry.isEnabled(),true);
    if(['unreconciled','mismatch'].includes(mode)) assert.ok((await page.getByRole('status').innerText()).includes('reconciliation'));
    assert.equal(await page.locator('dl dd>span').allTextContents().then(values=>values.every(value=>value==='—')),true);
    state.mode='zero';await retry.click();
    await page.getByRole('button',{name:'Refresh statistics',exact:true}).waitFor();
    assert.deepEqual(await page.locator('dl dd>span').allTextContents(),['0','0','0','0']);
    assert.equal(await page.locator('time').getAttribute('datetime'),zero.dataTimestamp);
    assert.deepEqual(state.errors,[]);
    console.log('PASS supply failure/retry/zero/timestamp',mode);
    await context.close();
  }
  {
    const {context,page,state}=await setup(390,'light','stall');
    await page.clock.install();
    await page.goto(origin+'/roadmap');
    await page.waitForFunction(()=>document.querySelector('[aria-labelledby="supply-title"]')?.getAttribute('aria-busy')==='true');
    await page.clock.fastForward(12_100);
    await page.getByRole('button',{name:'Retry',exact:true}).waitFor();
    state.mode='success';await page.getByRole('button',{name:'Retry',exact:true}).click();
    await page.getByRole('button',{name:'Refresh statistics',exact:true}).waitFor();
    assert.equal(await page.locator('dl dd>span').first().innerText(),'1,000');
    console.log('PASS stalled fetch deadline and recovery');
    await context.close();
  }
  {
    const {context,page,state}=await setup(390,'dark');
    await page.clock.install();
    await page.goto(origin+'/roadmap');
    await page.getByRole('button',{name:'Refresh statistics',exact:true}).waitFor();
    assert.equal(state.requests.length,2);
    await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'hidden'});});
    await page.clock.fastForward(300_010);
    assert.equal(state.requests.length,2,'hidden page must not poll');
    await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'});document.dispatchEvent(new Event('visibilitychange'));});
    await page.waitForFunction(()=>document.querySelector('[aria-labelledby="supply-title"]')?.getAttribute('aria-busy')==='false');
    assert.equal(state.requests.length,4,'returning to a stale page refreshes once');
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    assert.equal(state.requests.length,4,'rapid visibility events must not refetch');
    console.log('PASS hidden-tab pause and throttled active-tab refresh');
    await context.close();
  }
} finally { await browser.close(); }
