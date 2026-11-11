// Isolated loopback browser coverage. Every remote service and application API is mocked.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
const { chromium } = await import(process.env.AUTH_BROWSER_MODULE || 'playwright');
const origin = process.env.AUTH_TEST_ORIGIN || 'http://127.0.0.1:3107';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const browser = await chromium.launch({ headless: true });
const user = { id: '00000000-0000-4000-8000-000000000002', email: 'upgrade-test@example.test', aud: 'authenticated', role: 'authenticated', user_metadata: { username: 'upgrade_test' }, app_metadata: { provider: 'email', providers: ['email'] }, created_at: new Date().toISOString() };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const session = () => ({ access_token: `${encode({ alg:'HS256' })}.${encode({ sub:user.id, role:'authenticated', iat:Math.floor(Date.now()/1000), exp:Math.floor(Date.now()/1000)+86400 })}.test`, refresh_token: 'isolated-refresh', expires_in: 86400, expires_at: Math.floor(Date.now()/1000)+86400, token_type: 'bearer', user });
const free = (changes={}) => ({ activeSubscriptions: [], activeSubscriptionCount: 0, isFreeFallback: true, dailyChats: 7, dailyChatLimit: 7, freeDailyChatLimit: 7, remainingRewardSlots: 0, dailyDiamondPotential: 0, eligibleDiamondsPerChat: 0, policyActive: true, freeRollingCapReached: false, ...changes });
const paid = (plans=['starter'], changes={}) => free({ activeSubscriptionCount: plans.length, isFreeFallback: false, activeSubscriptions: plans.map(planId=>({id:planId,planId,planName:planId,activatedAt:new Date(Date.now()-3600_000).toISOString(),expiresAt:new Date(Date.now()+3600_000).toISOString(),dailyChatLimit:9,dailyDiamondBudget:9,remainingDiamondCapacity:200,eligibleDiamondRate:1})), ...changes });
const results=[];
async function check(name, run) {
  if (process.env.UPGRADE_TEST_FILTER && !name.includes(process.env.UPGRADE_TEST_FILTER)) return;
  try { await run(); results.push({ name, result:'PASS' }); console.log('PASS',name); }
  catch(error) { results.push({ name, result:'FAIL',error:error.message }); console.error('FAIL',name,error.stack); }
}
async function setup({path='/dashboard',entitlements=free(),width=1280,dark=false,loggedIn=true,hold=false,status=200,manyMessages=false,clock=false}={}) {
  const context=await browser.newContext({ viewport:{width,height:960},isMobile:width<=680,hasTouch:width<=680 });
  const page=await context.newPage(); page.setDefaultTimeout(12_000);
  if(clock) await page.clock.install();
  await context.addInitScript(({session,dark,loggedIn})=>{
    localStorage.setItem('aiearn-theme',dark?'dark':'light');
    if(loggedIn)localStorage.setItem('aiearn-supabase-session',JSON.stringify(session));
  },{session:session(),dark,loggedIn});
  const day=new Date().toISOString().slice(0,10), createdAt=new Date(Date.now()-3600_000).toISOString();
  const history={ legacyImportComplete:true,conversations:[{id:'00000000-0000-4000-8000-000000000003',userId:user.id,title:'Existing conversation',utcDate:day,createdAt,updatedAt:createdAt,source:'verified'}], messages:[] };
  for(let i=0;i<(manyMessages?40:2);i++) history.messages.push({id:`00000000-0000-4000-8000-${String(i+10).padStart(12,'0')}`,conversationId:history.conversations[0].id,role:i%2?'assistant':'user',content:i%2?`Existing AI reply ${i}${manyMessages?' — Preserved conversation content. '.repeat(15):''}`:`Existing question ${i}`,createdAt:new Date(Date.now()-3600_000+i*1000).toISOString(),status:'complete'});
  const state={entitlements,status,hold,waiters:[],diamondRequests:0,requests:[],serverTime:null,chatReply:null};
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    state.requests.push({path:url.pathname,method:req.method()});
    if(url.pathname.startsWith('/auth/v1/')) return route.fulfill({json:url.pathname.endsWith('/user')?user:session(),headers:{'access-control-allow-origin':'*'}});
    if(url.origin!==origin) return route.abort();
    if(url.pathname==='/api/diamonds') {
      state.diamondRequests++;
      const snapshot=structuredClone(state.entitlements);
      const capturedStatus=state.status;
      if(state.hold)await new Promise(resolve=>state.waiters.push(resolve));
      return route.fulfill({status:capturedStatus,json:{ totalDiamonds:'12',availableDiamonds:'12',reservedDiamonds:'0',activity:[],subscriptions:[],chatEntitlements:snapshot?{...snapshot,serverTime:state.serverTime||new Date().toISOString()}:null }});
    }
    if(url.pathname==='/api/plans') return route.fulfill({json:{plans:['free','starter','basic','pro','business','elite'].map((id,index)=>({id,name:id[0].toUpperCase()+id.slice(1),enabled:true,maxChatsPerUtcDay:index?9:7,diamondsPerEligibleChat:1,monthlyDiamondCap:index?270:210,monthlyPriceUsdc:index?5:0,referralLimit:10})),promotions:[]}});
    if(url.pathname==='/api/chat/history') return route.fulfill({json:history});
    if(url.pathname==='/api/chat'&&req.method()==='GET') return route.fulfill({json:{utcDate:day,quotaResetAt:null}});
    if(url.pathname==='/api/chat'&&req.method()==='POST') {
      state.entitlements=free();
      if(state.chatReply) return route.fulfill({status:429,json:state.chatReply});
      return route.fulfill({contentType:'text/event-stream',body:'event: chunk\ndata: {"text":"Your last eligible reply."}\n\nevent: done\ndata: {"diamondsCredited":1,"historySaved":true}\n\n'});
    }
    if(url.pathname.startsWith('/api/')) return route.fulfill({json:{}});
    return route.continue();
  });
  await page.goto(origin+path); await page.locator('.shell').waitFor();
  const card=page.getByTestId('free-chat-upgrade');
  const released=()=>{state.hold=false;state.waiters.splice(0).forEach(resolve=>resolve());};
  const settle=async()=>{
    if(!loggedIn||state.hold)return;
    const used=state.entitlements?.dailyChats??0;
    if(path==='/chat') await page.locator('.chat-quota').getByText(`Chats Today: ${used} / ${state.entitlements?.dailyChatLimit??0}`,{exact:true}).waitFor();
    else if(state.entitlements) await page.locator('.card-foot').filter({hasText:`Chats today: ${used} / ${state.entitlements.dailyChatLimit} ·`}).waitFor();
  };
  const refresh=async()=>{
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/diamonds');
    await page.evaluate(()=>window.dispatchEvent(new Event('diamond-wallet-changed')));
    await response;
  };
  await settle();
  return{page,context,state,card,refresh,released,settle,history};
}
async function absent(t){await t.page.waitForTimeout(100);assert.equal(await t.card.count(),0);}
try {
  for(const path of ['/dashboard','/chat']) {
    await check(`${path}: available Free chats, daily and rolling exhaustion, upgrade, expiry and reset`,async()=>{
      const t=await setup({path,entitlements:free({dailyChats:6,remainingRewardSlots:1,dailyDiamondPotential:1})});try{
        await absent(t);
        t.state.entitlements=free();await t.refresh();await t.card.waitFor();assert.ok((await t.card.innerText()).includes('7 / 7'));
        t.state.entitlements=free({freeRollingCapReached:true,dailyChats:3});await t.refresh();await t.card.getByText(/rolling 30-day period/).waitFor();assert.doesNotMatch(await t.card.innerText(),/wait until|00:00|midnight/);
        t.state.entitlements=paid();await t.refresh();await absent(t);
        t.state.entitlements=free();await t.refresh();await t.card.waitFor();
        t.state.entitlements=free({dailyChats:0,remainingRewardSlots:7,dailyDiamondPotential:7});await t.refresh();await absent(t);
      }finally{await t.context.close();}
    });
    for(const planId of ['starter','basic','pro','business','elite','three-paid'])await check(`${path}: ${planId} excluded with Free bucket exhausted`,async()=>{
      const t=await setup({path,entitlements:paid(planId==='three-paid'?['starter','basic','pro']:[planId],{freeRollingCapReached:true})});try{await absent(t);}finally{await t.context.close();}
    });
    await check(`${path}: loading, failed refresh and null entitlements never reuse a cached card`,async()=>{
      const t=await setup({path,hold:true});try{
        await absent(t);t.released();await t.card.waitFor();
        t.state.status=503;await t.refresh();await absent(t);
        t.state.status=200;t.state.entitlements=null;await t.refresh();await absent(t);
      }finally{t.released();await t.context.close();}
    });
    await check(`${path}: last eligible chat completes, one card appears, input remains blocked`,async()=>{
      const t=await setup({path,entitlements:free({dailyChats:6,remainingRewardSlots:1,dailyDiamondPotential:1})});try{
        const input=t.page.locator(path==='/chat'?'.composer textarea':'.chat-input input');await input.fill('Last eligible question');await input.press('Enter');
        await t.card.waitFor();assert.equal(await t.card.count(),1);assert.equal(await input.isDisabled(),true);
        for(let i=0;i<3;i++){await t.refresh();await t.card.waitFor();}assert.equal(await t.card.count(),1);
        assert.equal(t.state.requests.filter(r=>r.path==='/api/chat'&&r.method==='POST').length,1);
        const stored=await t.page.evaluate(()=>localStorage.getItem('aiearn-development-chat-v1'));assert.doesNotMatch(stored,/Daily Free Limit|Explore Paid Plans|Free Chat Limit/);
      }finally{await t.context.close();}
    });
    await check(`${path}: quota rejection refreshes authoritative eligibility`,async()=>{
      const t=await setup({path,entitlements:free({dailyChats:6,remainingRewardSlots:1,dailyDiamondPotential:1})});try{
        t.state.chatReply={code:'REWARD_CAPACITY_EXHAUSTED',message:'Capacity used.'};
        const input=t.page.locator(path==='/chat'?'.composer textarea':'.chat-input input');await input.fill('A concurrently exhausted request');await input.press('Enter');await t.card.waitFor();assert.equal(await t.card.count(),1);
      }finally{await t.context.close();}
    });
    await check(`${path}: CTA opens existing subscription section with client navigation`,async()=>{
      const t=await setup({path});try{
        await t.card.waitFor();await t.page.evaluate(()=>{window.__navigationMarker=1;});
        await t.card.getByRole('button').click();await t.page.waitForURL(url=>url.pathname==='/premium');
        assert.equal(await t.page.evaluate(()=>window.__navigationMarker),1);
        assert.equal(t.state.requests.some(r=>r.path.startsWith('/api/payments')&&r.method==='POST'),false);
      }finally{await t.context.close();}
    });
  }
  await check('an entitlement change during an in-flight refresh receives a fresh follow-up',async()=>{
    const t=await setup({hold:true,entitlements:free({dailyChats:6,remainingRewardSlots:1,dailyDiamondPotential:1})});try{
      while(t.state.diamondRequests===0)await t.page.waitForTimeout(20);
      t.state.entitlements=free();
      await t.page.evaluate(()=>window.dispatchEvent(new Event('diamond-wallet-changed')));t.released();
      await t.card.waitFor();assert.ok(t.state.diamondRequests>=2);assert.equal(await t.card.count(),1);
    }finally{t.released();await t.context.close();}
  });
  await check('page reload revalidates instead of persisting the upgrade prompt',async()=>{
    const t=await setup();try{
      await t.card.waitFor();t.state.hold=true;t.state.entitlements=free({dailyChats:0,remainingRewardSlots:7,dailyDiamondPotential:7});
      await t.page.reload();await t.page.locator('.shell').waitFor();await absent(t);t.released();await t.settle();await absent(t);
    }finally{t.released();await t.context.close();}
  });
  await check('logged-out visitor never sees an upgrade prompt',async()=>{
    const t=await setup({loggedIn:false});try{await absent(t);assert.equal(t.state.diamondRequests,0);}finally{await t.context.close();}
  });
  await check('hidden tab invalidates evidence and refreshes subscription state on return',async()=>{
    const t=await setup();try{
      await t.card.waitFor();const before=t.state.diamondRequests;
      await t.page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'));});await absent(t);assert.equal(t.state.diamondRequests,before);
      t.state.entitlements=paid();
      await t.page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'));});await absent(t);
      await t.page.locator('.side-note b').filter({hasText:'1/3'}).waitFor();
    }finally{await t.context.close();}
  });
  await check('scheduled policy deadline refreshes the backend limit from 10 to 7',async()=>{
    const t=await setup({clock:true,entitlements:free({dailyChatLimit:10,freeDailyChatLimit:10,dailyChats:10,rewardPolicyNextAt:new Date(Date.now()+60_000).toISOString()})});try{
      await t.card.getByText('10 / 10',{exact:true}).waitFor();t.state.entitlements=free();
      await t.page.clock.fastForward(61_000);await t.card.getByText('7 / 7',{exact:true}).waitFor();
    }finally{await t.context.close();}
  });
  await check('subscription expiry deadline revalidates instead of guessing the account is Free',async()=>{
    const expiring=paid();expiring.activeSubscriptions[0].expiresAt=new Date(Date.now()+60_000).toISOString();
    const t=await setup({clock:true,entitlements:expiring});try{
      await absent(t);t.state.entitlements=free();await t.page.clock.fastForward(61_000);await t.card.waitFor();
    }finally{await t.context.close();}
  });
  await check('UTC deadline removes the promotion when the backend confirms renewed eligibility',async()=>{
    const t=await setup({clock:true});try{
      t.state.serverTime='2026-11-11T23:59:30Z';await t.refresh();await t.card.waitFor();
      t.state.entitlements=free({dailyChats:0,remainingRewardSlots:7,dailyDiamondPotential:7});t.state.serverTime='2026-11-12T00:00:01Z';
      const before=t.state.diamondRequests;await t.page.clock.fastForward(31_000);await t.page.waitForFunction(()=>document.querySelector('.card-foot')?.textContent!==null);await absent(t);assert.ok(t.state.diamondRequests>before);
    }finally{await t.context.close();}
  });
  await check('Full Chat retains messages and scroll position across eligibility changes',async()=>{
    const t=await setup({path:'/chat',manyMessages:true,entitlements:free({dailyChats:6,remainingRewardSlots:1,dailyDiamondPotential:1})});try{
      await t.page.locator('.message').nth(39).waitFor();
      await t.page.locator('.messages').evaluate(el=>{el.scrollTop=0;el.dispatchEvent(new Event('scroll'));});
      t.state.entitlements=free();await t.refresh();await t.card.waitFor();assert.equal(await t.page.locator('.message').count(),40);
      assert.equal(await t.page.locator('.messages').evaluate(el=>el.scrollTop),0);assert.equal(await t.card.count(),1);
    }finally{await t.context.close();}
  });
  for(const path of ['/dashboard','/chat'])for(const width of [1280,360])for(const dark of [false,true])await check(`${path}: ${width}px ${dark?'dark':'light'} layout`,async()=>{
    const t=await setup({path,width,dark});try{
      await t.card.waitFor();await t.card.scrollIntoViewIfNeeded();
      assert.equal(await t.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      const box=await t.card.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width);
      const button=await t.card.getByRole('button').boundingBox();assert.ok(button.height>=44&&button.width<=box.width);
      const colors=await t.card.evaluate(el=>({background:getComputedStyle(el).backgroundColor,text:getComputedStyle(el).color}));
      assert.equal(colors.background,dark?'rgb(20, 20, 20)':'rgb(255, 255, 255)');assert.notEqual(colors.background,colors.text);
      if(process.env.UPGRADE_SCREENSHOT_DIR){await mkdir(process.env.UPGRADE_SCREENSHOT_DIR,{recursive:true});await t.card.screenshot({path:`${process.env.UPGRADE_SCREENSHOT_DIR}/${path.slice(1)}-${width}-${dark?'dark':'light'}.png`});}
      if(width<=680){await t.card.getByRole('button').tap();await t.page.waitForURL(url=>url.pathname==='/premium');}
    }finally{await t.context.close();}
  });
}finally{await browser.close();}
console.log(JSON.stringify(results,null,2));
if(results.some(r=>r.result==='FAIL'))process.exitCode=1;
