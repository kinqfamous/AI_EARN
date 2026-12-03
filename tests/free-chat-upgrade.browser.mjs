// Isolated loopback browser coverage. Every remote service and application API is mocked.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
const { chromium, webkit } = await import(process.env.AUTH_BROWSER_MODULE || 'playwright');
const engine = process.env.CHAT_BROWSER_ENGINE === 'webkit' ? webkit : chromium;
const origin = process.env.AUTH_TEST_ORIGIN || 'http://127.0.0.1:3107';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const browser = await engine.launch({ headless: true, executablePath: process.env.CHAT_BROWSER_EXECUTABLE });
const defaultUser = { id: '00000000-0000-4000-8000-000000000002', email: 'upgrade-test@example.test', aud: 'authenticated', role: 'authenticated', user_metadata: { username: 'upgrade_test' }, app_metadata: { provider: 'email', providers: ['email'] }, created_at: new Date().toISOString() };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const session = (user = defaultUser, at = Date.now()) => ({ access_token: `${encode({ alg:'HS256' })}.${encode({ sub:user.id, role:'authenticated', iat:Math.floor(at/1000), exp:Math.floor(at/1000)+86400 })}.test`, refresh_token: 'isolated-refresh', expires_in: 86400, expires_at: Math.floor(at/1000)+86400, token_type: 'bearer', user });
const free = (changes={}) => ({ activeSubscriptions: [], activeSubscriptionCount: 0, isFreeFallback: true, dailyChats: 7, dailyChatLimit: 7, freeDailyChatLimit: 7, remainingRewardSlots: 0, dailyDiamondPotential: 0, eligibleDiamondsPerChat: 0, policyActive: true, freeRollingCapReached: false, ...changes });
const paid = (plans=['starter'], changes={}) => free({ activeSubscriptionCount: plans.length, isFreeFallback: false, activeSubscriptions: plans.map(planId=>({id:planId,planId,planName:planId,activatedAt:new Date(Date.now()-3600_000).toISOString(),expiresAt:new Date(Date.now()+3600_000).toISOString(),dailyChatLimit:9,dailyDiamondBudget:9,remainingDiamondCapacity:200})), dailyChatLimit:7+9*plans.length, ...changes });
const results=[];
async function check(name, run) {
  if (process.env.UPGRADE_TEST_FILTER && !name.includes(process.env.UPGRADE_TEST_FILTER)) return;
  try { await run(); results.push({ name, result:'PASS' }); console.log('PASS',name); }
  catch(error) { results.push({ name, result:'FAIL',error:error.message }); console.error('FAIL',name,error.stack); }
}
async function setup({path='/dashboard',entitlements=free(),width=1280,dark=false,loggedIn=true,hold=false,status=200,manyMessages=false,clock=false,holdChat=false}={}) {
  const context=await browser.newContext({ viewport:{width,height:960},isMobile:width<=680,hasTouch:width<=680,
    ...(engine === webkit && width <= 680 ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' } : {}) });
  let user = defaultUser;
  const start = clock instanceof Date ? clock.getTime() : Date.now();
  const page=await context.newPage(); page.setDefaultTimeout(12_000);
  if(clock) await page.clock.install({ time: new Date(start) });
  await context.addInitScript(({session,dark,loggedIn})=>{
    localStorage.setItem('aiearn-theme',dark?'dark':'light');
    if(loggedIn&&!localStorage.getItem('seeded-chat-session')) {
      localStorage.setItem('aiearn-supabase-session',JSON.stringify(session));
      localStorage.setItem('seeded-chat-session','1');
    }
  },{session:session(user,start),dark,loggedIn});
  const day=new Date(start).toISOString().slice(0,10), createdAt=new Date(start-3600_000).toISOString();
  const history={ legacyImportComplete:true,conversations:[{id:'00000000-0000-4000-8000-000000000003',userId:user.id,title:'Existing conversation',utcDate:day,createdAt,updatedAt:createdAt,source:'verified'}], messages:[] };
  for(let i=0;i<(manyMessages?40:2);i++) history.messages.push({id:`00000000-0000-4000-8000-${String(i+10).padStart(12,'0')}`,conversationId:history.conversations[0].id,role:i%2?'assistant':'user',content:i%2?`Existing AI reply ${i}${manyMessages?' — Preserved conversation content. '.repeat(15):''}`:`Existing question ${i}`,createdAt:new Date(start-3600_000+i*1000).toISOString(),status:'complete'});
  const state={entitlements,status,hold,waiters:[],diamondRequests:0,requests:[],serverTime:clock instanceof Date ? clock.toISOString() : null,chatReply:null,zeroRewardNextChat:false,holdChat,chatWaiters:[],posts:[],chatStatus:200,authHost:null};
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    state.requests.push({path:url.pathname,method:req.method()});
    if(url.pathname.startsWith('/auth/v1/')) {
      state.authHost=url.hostname;
      return route.fulfill({json:url.pathname.endsWith('/user')?user:session(user,start),headers:{'access-control-allow-origin':'*'}});
    }
    if(url.origin!==origin) return route.abort();
    if(url.pathname==='/api/diamonds') {
      if(url.searchParams.get('section')==='chat') state.diamondRequests++;
      const snapshot=structuredClone(state.entitlements);
      const capturedStatus=state.status;
      if(state.hold)await new Promise(resolve=>state.waiters.push(resolve));
      return route.fulfill({status:url.searchParams.get('section')==='chat'?capturedStatus:200,json:{ totalDiamonds:'12',availableDiamonds:'12',reservedDiamonds:'0',utcDay:state.serverTime?.slice(0,10)??day,count:0,expiresAt:[],activity:[],subscriptions:[],chatEntitlements:snapshot?{...snapshot,serverTime:state.serverTime||new Date().toISOString()}:null }});
    }
    if(url.pathname==='/api/plans') return route.fulfill({json:{plans:['free','starter','basic','pro','business','elite'].map((id,index)=>({id,name:id[0].toUpperCase()+id.slice(1),enabled:true,maxChatsPerUtcDay:index?9:7,diamondsPerEligibleChat:1,monthlyDiamondCap:index?270:210,monthlyPriceUsdc:index?5:0,referralLimit:10})),promotions:[]}});
    if(url.pathname==='/api/chat/history') return route.fulfill({json:user.id===defaultUser.id?history:{conversations:[],messages:[],legacyImportComplete:true}});
    if(url.pathname==='/api/chat'&&req.method()==='GET') return route.fulfill({json:{utcDate:state.serverTime?.slice(0,10)??day,quotaResetAt:null}});
    if(url.pathname==='/api/chat'&&req.method()==='POST') {
      state.posts.push(req.postDataJSON());
      if(state.holdChat)await new Promise(resolve=>state.chatWaiters.push(resolve));
      if (state.chatStatus === 0) return route.abort();
      state.entitlements=free();
      if(state.chatReply) return route.fulfill({status:state.chatStatus===200?429:state.chatStatus,json:state.chatReply});
      const diamondsCredited=state.zeroRewardNextChat?0:1;
      state.zeroRewardNextChat=false;
      return route.fulfill({contentType:'text/event-stream',body:`event: chunk\ndata: {"text":"Your last eligible reply."}\n\nevent: done\ndata: {"diamondsCredited":${diamondsCredited},"historySaved":true}\n\n`});
    }
    if(url.pathname.startsWith('/api/')) return route.fulfill({json:{}});
    return route.continue();
  });
  await page.goto(origin+path); if(loggedIn) await page.locator('.shell').waitFor();
  const card=page.getByTestId('free-chat-upgrade');
  const released=()=>{state.hold=false;state.waiters.splice(0).forEach(resolve=>resolve());};
  const settle=async()=>{
    if(!loggedIn||state.hold||state.status!==200||!state.entitlements)return;
    const used=state.entitlements?.dailyChats??0;
    const combinedLimit=state.entitlements?.combinedChatLimit??used+Math.min(Math.max(0,(state.entitlements?.dailyChatLimit??0)-used),state.entitlements?.remainingRewardSlots??state.entitlements?.dailyChatLimit??0);
    if(path==='/chat') await page.locator('.chat-quota').getByText(`Combined chats today: ${used} / ${combinedLimit}`,{exact:true}).waitFor();
    else if(state.entitlements&&['/dashboard','/'].includes(path)) await page.getByText(`${used} of ${combinedLimit} chats used`,{exact:true}).waitFor();
  };
  const refresh=async()=>{
    const response=page.waitForResponse(r=>new URL(r.url()).searchParams.get('section')==='chat');
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await response;
  };
  await settle();
  const releaseChat=()=>{state.holdChat=false;state.chatWaiters.splice(0).forEach(resolve=>resolve());};
  const switchAccount=async next=>{
    user=next;
    const other=await context.newPage();
    await other.goto(origin+'/login');
    await other.evaluate(({next,storageKey})=>{
      localStorage.setItem(storageKey,JSON.stringify(next));
      const channel=new BroadcastChannel(storageKey);
      channel.postMessage({event:'SIGNED_IN',session:next});
      channel.close();
    },{next:session(next,start),storageKey:`sb-${state.authHost?.split('.')[0] ?? '127'}-auth-token`});
    await other.close();
  };
  return{page,context,state,card,refresh,released,releaseChat,settle,history,switchAccount};
}
async function absent(t){await t.page.waitForTimeout(100);assert.equal(await t.card.count(),0);}
try {
  for(const path of ['/dashboard','/chat']) {
    await check(`${path}: available Free chats, daily exhaustion, upgrade, expiry and reset`,async()=>{
      const t=await setup({path,entitlements:free({dailyChats:6,remainingRewardSlots:1,dailyDiamondPotential:1})});try{
        await absent(t);
        t.state.entitlements=free();await t.refresh();await t.card.waitFor();assert.ok((await t.card.innerText()).includes('7 / 7'));
        t.state.entitlements=free({freeRollingCapReached:true,dailyChats:3,freeNextEligibleAt:new Date(Date.now()+3600_000).toISOString()});await t.refresh();await t.card.waitFor();
        t.state.entitlements=paid();await t.refresh();await t.settle();await absent(t);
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
    await check(`${path}: last eligible chat completes, one card appears, submission remains blocked`,async()=>{
      const t=await setup({path,entitlements:free({dailyChats:6,remainingRewardSlots:1,dailyDiamondPotential:1})});try{
        const input=t.page.locator(path==='/chat'?'.composer textarea':'.chat-input input');await input.fill('Last eligible question');await input.press('Enter');
        await t.card.waitFor();assert.equal(await t.card.count(),1);assert.equal(await input.isEnabled(),path==='/chat');
        assert.equal(await t.page.locator('button.send:not(.stop-send)').isDisabled(),true);
        for(let i=0;i<3;i++){await t.refresh();await t.card.waitFor();}assert.equal(await t.card.count(),1);
        assert.equal(t.state.requests.filter(r=>r.path==='/api/chat'&&r.method==='POST').length,1);
        const stored=await t.page.evaluate(()=>localStorage.getItem('aiearn-development-chat-v1'));assert.doesNotMatch(stored,/Daily Free Limit|Explore Paid Plans|Free Chat Limit/);
      }finally{await t.context.close();}
    });
    await check(`${path}: quota rejection refreshes authoritative eligibility`,async()=>{
      const t=await setup({path,entitlements:free({dailyChats:6,remainingRewardSlots:1,dailyDiamondPotential:1})});try{
        t.state.chatReply={code:'DAILY_CHAT_LIMIT',message:'Daily allowance used.'};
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
  await check('dashboard: authoritative Free reward cap warning blocks combined chats and clears when eligibility returns',async()=>{
    const t=await setup({path:'/dashboard',entitlements:free({dailyChats:4,freeRollingCapReached:true,remainingRewardSlots:0,dailyDiamondPotential:0})});try{
      const warning=t.page.locator('.dashboard-activity').getByRole('status').filter({hasText:'rolling 30-day window'});
      await warning.waitFor();
      await t.page.getByText('The rolling 30-day Diamond reward limit has been reached.').waitFor();
      await t.page.getByText('0 chats left today',{exact:false}).waitFor();
      assert.equal(await t.page.getByText('4 of 4 chats used',{exact:true}).count(),1);
      assert.equal(await t.page.getByText('Remaining rolling 30-day Diamond capacity',{exact:true}).count(),0);
      assert.equal(await t.page.getByText('Remaining eligible Diamond rewards today',{exact:true}).count(),0);
      assert.equal(await t.page.getByLabel('Message AI EARN').isEnabled(),false);
      assert.equal(await t.page.locator('.assistant-head .status').innerText(),'No eligible rewards remaining');
      await t.refresh();await warning.waitFor();
      await t.page.reload();await t.page.locator('.shell').waitFor();await warning.waitFor();
      t.state.entitlements=free({dailyChats:4,freeRollingCapReached:false,remainingRewardSlots:3,dailyDiamondPotential:3});await t.refresh();
      await warning.waitFor({state:'detached'});
      assert.equal(await t.page.getByText('4 of 7 chats used',{exact:true}).count(),1);
      assert.equal(await t.page.locator('.assistant-head .status').innerText(),'Rewards vary by eligible chat');
      assert.equal(await t.page.getByLabel('Message AI EARN').isEnabled(),true);
    }finally{await t.context.close();}
  });
  await check('premium: reward warning hides while entitlement refresh is pending and uses the refreshed account state',async()=>{
    const t=await setup({path:'/premium',entitlements:free({dailyChats:4,freeRollingCapReached:true,remainingRewardSlots:0,dailyDiamondPotential:0})});try{
      const warning=t.page.getByRole('status').filter({hasText:'rolling 30-day window'});
      await warning.waitFor();
      t.state.hold=true;
      await t.page.evaluate(()=>window.dispatchEvent(new Event('subscription-entitlements-changed')));
      await warning.waitFor({state:'detached'});
      t.state.entitlements=free({dailyChats:4,freeRollingCapReached:false,remainingRewardSlots:3,dailyDiamondPotential:3});
      t.released();await t.refresh();
      await warning.waitFor({state:'detached'});
    }finally{t.released();await t.context.close();}
  });
  await check('dashboard: combined daily exhaustion blocks new messages',async()=>{
    const t=await setup({path:'/dashboard',entitlements:free({dailyChats:7,freeRollingCapReached:false,remainingRewardSlots:7,dailyDiamondPotential:7})});try{
      await t.card.getByRole('heading',{name:'Daily Free Limit Reached'}).waitFor();
      assert.equal(await t.page.locator('.dashboard-activity').getByRole('status').filter({hasText:'rolling 30-day window'}).count(),0);
      assert.equal(await t.page.getByLabel('Message AI EARN').isEnabled(),false);
    }finally{await t.context.close();}
  });
  await check('chat: rolling reward exhaustion blocks a chat without consuming allowance',async()=>{
    const t=await setup({path:'/chat',entitlements:free({dailyChats:2,remainingRewardSlots:0,dailyDiamondPotential:0,freeRollingCapReached:true})});try{
      const input=t.page.locator('.composer textarea');await input.fill('Chat with no reward capacity');await input.press('Enter');
      await t.card.waitFor();
      await t.page.locator('.chat-quota').getByText('Combined chats today: 2 / 2',{exact:true}).waitFor();
      assert.equal(t.state.posts.length,0);assert.equal(await t.card.count(),1);
    }finally{await t.context.close();}
  });
  for(const path of ['/dashboard','/chat']) await check(`chat recovery ${path}: repeated errors, editable draft and real composer submission`,async()=>{
    const t=await setup({path,status:503,width:engine===webkit?390:1280});try{
      const error=t.page.getByRole('status').filter({hasText:'Chat allowance is temporarily unavailable'});
      await error.waitFor();
      const input=t.page.locator(path==='/chat'?'.composer textarea':'.chat-input input');
      const send=t.page.locator('button.send:not(.stop-send)');
      await input.fill('A question while statistics are down');
      const retryResponse=t.page.waitForResponse(response=>new URL(response.url()).searchParams.get('section')==='chat');
      await error.getByRole('button',{name:'Retry'}).click();
      await retryResponse;
      await error.waitFor();
      assert.equal(await input.inputValue(),'A question while statistics are down');
      t.state.holdChat=true;
      await send.click();
      await t.page.waitForFunction(()=>document.querySelector('button.send:not(.stop-send)').disabled);
      await input.fill('Next draft while processing');
      assert.equal(await send.isDisabled(),true);
      assert.equal(t.state.posts.length,1);
      t.state.status=200;
      await t.refresh();
      assert.equal(await input.inputValue(),'Next draft while processing');
      t.releaseChat();
      await t.page.locator('.message:not(.user), .preview-line:not(.from-user)').filter({hasText:'Your last eligible reply.'}).waitFor();
      await t.card.waitFor();
      assert.equal(await input.inputValue(),'Next draft while processing');
      assert.equal(await send.isDisabled(),true);
      assert.equal(t.state.posts.length,1);
    }finally{t.releaseChat();await t.context.close();}
  });
  await check('chat recovery: slow initial statistics, UTC timeout, navigation and background cache',async()=>{
    const t=await setup({hold:true,clock:true,status:503});try{
      await t.page.getByLabel('Verifying daily chat activity').waitFor();
      const input=t.page.locator('.chat-input input');
      await input.fill('Keep this draft on navigation');
      await t.page.clock.fastForward(15_100);
      await t.page.getByText('Chat allowance is temporarily unavailable.').waitFor();
      t.released();
      t.state.status=200;
      t.state.entitlements=paid(['starter','basic'],{dailyChats:1,remainingRewardSlots:24,dailyDiamondPotential:24});
      await t.refresh();
      await t.page.getByText('1 of 25 chats used',{exact:true}).waitFor();
      t.state.hold=true;
      await t.page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await t.page.getByRole('link',{name:'Full Chat'}).click();
      await t.page.locator('.chat-quota').getByText('Combined chats today: 1 / 25',{exact:true}).waitFor();
      assert.equal(await t.page.locator('.composer textarea').inputValue(),'Keep this draft on navigation');
      t.released();
      t.state.holdChat=true;
      await t.page.locator('.composer textarea').press('Enter');
      await t.page.waitForFunction(()=>document.querySelector('.composer button.send:not(.stop-send)').disabled);
      t.releaseChat();
      await t.page.locator('.message:not(.user), .preview-line:not(.from-user)').filter({hasText:'Your last eligible reply.'}).waitFor();
      assert.equal(t.state.posts.length,1);
    }finally{t.released();t.releaseChat();await t.context.close();}
  });
  await check('chat recovery: retry after a disconnect restores the same committed reply',async()=>{
    const t=await setup({path:'/chat',entitlements:free({dailyChats:6,remainingRewardSlots:1,dailyDiamondPotential:1})});try{
      t.state.chatStatus=0;
      const input=t.page.locator('.composer textarea');
      await input.fill('A question with an interrupted stream');
      await input.press('Enter');
      const retry=t.page.locator('.message.user').getByRole('button',{name:'Retry',exact:true});
      await retry.waitFor();
      const original=t.state.posts[0];
      t.history.messages.push(
        {id:original.chatRequestId,conversationId:original.conversationId,role:'user',content:'A question with an interrupted stream',status:'complete',createdAt:original.userMessageCreatedAt},
        {id:original.assistantMessageId,conversationId:original.conversationId,role:'assistant',content:'Recovered committed reply.',status:'complete',createdAt:new Date().toISOString()}
      );
      t.state.chatStatus=409;
      t.state.chatReply={code:'CHAT_ALREADY_REWARDED',message:'This chat request has already been completed.'};
      await retry.click();
      await t.page.locator('.message:not(.user)').filter({hasText:'Recovered committed reply.'}).waitFor();
      assert.equal(t.state.posts.length,2);
      assert.equal(t.state.posts[1].chatRequestId,original.chatRequestId);
      assert.equal(t.state.posts[1].assistantMessageId,original.assistantMessageId);
      assert.equal(await t.page.locator('.message:not(.user)').filter({hasText:'Recovered committed reply.'}).count(),1);
    }finally{await t.context.close();}
  });
  await check('chat recovery: switching accounts cancels stale statistics and clears drafts on switch and logout',async()=>{
    const t=await setup({entitlements:paid(['starter','basic'],{dailyChats:1,remainingRewardSlots:24,dailyDiamondPotential:24})});try{
      const oldActivity=t.page.getByText('1 of 25 chats used',{exact:true});
      await oldActivity.waitFor();
      await t.page.locator('.chat-input input').fill('First account private draft');
      t.state.hold=true;
      await t.page.evaluate(()=>window.dispatchEvent(new Event('online')));
      const next={...defaultUser,id:'00000000-0000-4000-8000-000000000004',email:'second@example.test',user_metadata:{username:'second_account'}};
      t.state.entitlements=free({dailyChats:0,remainingRewardSlots:7,dailyDiamondPotential:7});
      await t.switchAccount(next);
      await oldActivity.waitFor({state:'hidden'});
      assert.equal(await t.page.locator('.chat-input input').inputValue(),'');
      assert.equal(await t.page.getByText('Existing question 0',{exact:true}).count(),0);
      t.released();
      await t.page.getByText('0 of 7 chats used',{exact:true}).waitFor();
      const oldKeys=await t.page.evaluate(id=>Object.keys(localStorage).filter(key=>key.startsWith('aiearn:dashboard-display:')&&key.includes(id)),defaultUser.id);
      assert.deepEqual(oldKeys,[]);
      await t.page.getByRole('button',{name:'Log out',exact:true}).first().click();
      await t.page.waitForURL(url=>url.pathname==='/login');
      assert.deepEqual(await t.page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('aiearn:dashboard-display:'))),[]);
    }finally{t.released();await t.context.close();}
  });
  await check('an entitlement change during an in-flight refresh receives a fresh follow-up',async()=>{
    const t=await setup({hold:true,entitlements:free({dailyChats:6,remainingRewardSlots:1,dailyDiamondPotential:1})});try{
      while(t.state.diamondRequests===0)await t.page.waitForTimeout(20);
      t.state.entitlements=free();
      await t.page.evaluate(()=>window.dispatchEvent(new Event('online')));t.released();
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
    const t=await setup({loggedIn:false,path:'/login'});try{await absent(t);assert.equal(t.state.diamondRequests,0);}finally{await t.context.close();}
  });
  await check('hidden tab retains the verified display and refreshes subscription state on return',async()=>{
    const t=await setup({clock:true});try{
      await t.card.waitFor();const before=t.state.diamondRequests;
      await t.page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'));});
      await t.page.clock.fastForward(15_100);
      assert.equal(t.state.diamondRequests,before);
      assert.equal(await t.card.count(),1);
      t.state.entitlements=paid();
      await t.page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'));});
      await t.page.getByText('7 of 16 chats used',{exact:true}).waitFor();await absent(t);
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
  await check('Free rolling eligibility deadline automatically refreshes the warning and chat reward badge',async()=>{
    const start=new Date(Date.now());
    const eligibleAt=new Date(start.getTime()+60_000).toISOString();
    const t=await setup({path:'/dashboard',clock:start,entitlements:free({dailyChats:2,freeRollingCapReached:true,remainingRewardSlots:0,dailyDiamondPotential:0,freeNextEligibleAt:eligibleAt})});try{
      const warning=t.page.locator('.dashboard-activity').getByRole('status').filter({hasText:'rolling 30-day window'});
      await warning.waitFor();
      t.state.entitlements=free({dailyChats:2,freeRollingCapReached:false,remainingRewardSlots:3,dailyDiamondPotential:3});
      await t.page.clock.fastForward(61_000);
      await warning.waitFor({state:'detached'});
      await t.page.locator('.assistant-head .status').innerText().then(text=>assert.equal(text,'Rewards vary by eligible chat'));
      assert.equal(await t.page.getByText('2 of 7 chats used',{exact:true}).count(),1);
    }finally{await t.context.close();}
  });
  await check('UTC deadline removes the promotion when the backend confirms renewed eligibility',async()=>{
    const nearMidnight = new Date(); nearMidnight.setUTCHours(23,59,30,0);
    const t=await setup({clock:nearMidnight});try{
      await t.card.waitFor();
      t.state.entitlements=free({dailyChats:0,remainingRewardSlots:7,dailyDiamondPotential:7});
      t.state.serverTime=new Date(nearMidnight.getTime()+31_000).toISOString();
      await t.page.clock.fastForward(31_000);
      await t.page.getByText('0 of 7 chats used',{exact:true}).waitFor();
      await absent(t);
      const input=t.page.locator('.chat-input input');
      await input.fill('First question of the new UTC day');
      await input.press('Enter');
      await t.page.locator('.preview-line:not(.from-user)').filter({hasText:'Your last eligible reply.'}).waitFor();
      assert.equal(t.state.posts[0].utcDate,t.state.serverTime.slice(0,10));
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
