// Read-only published-page diagnostic. No authenticated context; blocks mutations.
const { chromium } = await import(process.env.ROADMAP_BROWSER_MODULE || 'playwright');
const browser=await chromium.launch({headless:true});
try {
  for(const host of ['https://testing--aiearnchat.netlify.app','https://aiearn.chat']) {
    const context=await browser.newContext({viewport:{width:390,height:844}});
    const page=await context.newPage();
    let supplyRequestStatus=null, pageErrors=0;
    page.on('pageerror',()=>{pageErrors++;});
    page.on('response',response=>{if(response.url()===host+'/api/public/roadmap/supply') supplyRequestStatus=response.status();});
    await context.route('**/*',route=>{
      const request=route.request();
      if(!['GET','HEAD'].includes(request.method())) return route.abort();
      if(new URL(request.url()).origin!==host) return route.abort();
      return route.continue();
    });
    try {
      await page.goto(host+'/roadmap',{waitUntil:'domcontentloaded',timeout:30_000});
      // Wait for either a supply request to settle or a page error, bounded by 20s.
      await page.waitForFunction(()=>{
        const body=document.body.innerText;
        return body.includes('Live supply statistics are temporarily unavailable') || body.includes('Reconciled snapshot') || body.includes('accounting reconciliation');
      },null,{timeout:20_000}).catch(()=>{});
      console.log(JSON.stringify({target:host.includes('testing--')?'testing':'production',supplyRequestStatus,pageErrors,loadingMessageVisible:await page.getByText('Loading supply statistics…',{exact:true}).isVisible().catch(()=>false),unavailableMessageVisible:await page.getByText(/Live supply statistics are temporarily unavailable/).isVisible().catch(()=>false),hasSupplyHeading:await page.getByRole('heading',{name:'Diamond Supply Transparency',exact:true}).isVisible().catch(()=>false)}));
    } catch { console.log(JSON.stringify({target:host.includes('testing--')?'testing':'production',diagnostic:'BROWSER_NAVIGATION_UNAVAILABLE'})); }
    await context.close();
  }
} finally {await browser.close();}
