import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { browser, origin, setup } from './helpers/campaign-browser.mjs';

async function checkReferrals() {
  const { page, context } = await setup(1280, false, 'super_admin', { referral_code: 'EARNTEST' });
  let calls = 0;
  await context.route('**/api/referrals/attribute', route => {
    calls++;
    return route.fulfill({ json: { attributed: calls === 1, reason: calls === 1 ? 'ATTRIBUTED' : 'ALREADY_ATTRIBUTED' } });
  });
  try {
    const first = page.waitForResponse(response => response.url().endsWith('/api/referrals/attribute'));
    await page.goto(origin + '/dashboard');
    await first;
    for (const path of ['/wallet','/dashboard','/earn-more','/dashboard']) {
      const link = page.locator(`a[href="${path}"]`).first();
      await link.click();
      await page.waitForURL(origin + path);
      await page.waitForTimeout(75);
    }
    if (process.env.PERFORMANCE_BASELINE !== '1') assert.equal(calls,1);
    else assert.ok(calls >= 1);
    console.log(JSON.stringify({journey:'referral_navigation',navigations:5,requests:calls}));
  } finally { await context.close(); }
}

async function checkFlips() {
  const { page, context, state } = await setup();
  let gameNumber = 0;
  let completed = null;
  let failFirstStatus = false;
  const requests = [];
  const roundId = () => `11111111-1111-4111-8111-${String(gameNumber).padStart(12,'0')}`;
  const now = new Date().toISOString();
  const snapshot = () => ({
    serverTime:now,state:'active',participationEnabled:true,launchAt:null,audience:'everyone',availabilityVersion:'v1',
    hasPaidMembership:false,terms:{version:'v1',body:'Fixture terms'},termsAccepted:true,minWager:'10',maxWager:'500',
    wagerIncrement:'10',minDeposit:'10',availableDiamonds:completed?String(1000-gameNumber*10):'1000',
    traderFeeBps:1000,claimFeeBps:1000,totalBurned:'0',
    pool:{equity:'10000',shares:'1',exposure:'0',claimable:'0',withdrawals:'0',available:'10000',reconciled:true,providers:1},
    position:{ownershipPercent:'0',value:'0',shares:'0',autoReinvest:false,preferenceRevision:'1',claimable:'0',deposited:'0',withdrawn:'0',claimed:'0',claimedNet:'0',claimFeesBurned:'0',profitLoss:'0'},
    withdrawals:[],flips:completed?[completed]:[],pendingFlips:[],history:[],
  });
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== origin) return;
    if (url.pathname === '/api/diamonds') requests.push('wallet:'+url.searchParams.get('section'));
    if (url.pathname === '/api/diamond-flip/history') requests.push('history');
  });
  await context.route('**/api/diamond-flip/history*', route => route.fulfill({json:{results:[],hasMore:false,nextCursor:null}}));
  await context.route(url => url.pathname === '/api/diamond-flip', async route => {
    const request = route.request();
    if (request.method() === 'GET') {
      const status = new URL(request.url()).searchParams.has('flipId');
      requests.push(status?'status':'snapshot');
      if (status && failFirstStatus) {
        failFirstStatus = false;
        return route.fulfill({ status: 503, json: { code: 'FIXTURE_DATABASE_UNAVAILABLE' } });
      }
      return route.fulfill({json:status?{status:'completed',flip:completed}:snapshot()});
    }
    const payload = request.postDataJSON();
    requests.push(payload.action);
    if (payload.action === 'prepare') {
      gameNumber++;
      return route.fulfill({json:{id:roundId(),commitment:'c'.repeat(64),protocol:'diamond-flip:v1'}});
    }
    if (payload.action !== 'flip') return route.fulfill({json:{}});
    assert.equal(payload.id,roundId());
    await delay(170);
    completed = {
      id:payload.id,status:'completed',choice:payload.choice,
      outcome:gameNumber===2?'tails':'heads',wager:payload.wager,fee:'1',feeBps:1000,payout:gameNumber===2?'0':'18',
      commitment:payload.commitment,seed_reveal:null,client_seed:payload.clientSeed,created_at:now,last_error:null,
    };
    if (gameNumber>=3) return route.abort();
    return route.fulfill({json:{id:payload.id,status:'completed',flip:completed}});
  });
  try {
    await page.goto(origin + '/earn-more/diamond-flip');
    await page.getByLabel('Your wager (diamonds)').fill('10');
    await page.waitForTimeout(150);
    for (const result of ['won','lost','recovered','hidden_recovery']) {
      const from = requests.length;
      await page.getByRole('button',{name:/^Flip (Now|Again)$/}).click();
      const confirm = page.getByRole('button',{name:'Confirm',exact:true});
      await confirm.waitFor({ state:'visible' });
      const started = performance.now();
      await confirm.click();
      if (result==='hidden_recovery') {
        await page.evaluate(() => {
          Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await page.waitForTimeout(1350);
        assert.equal(requests.slice(from).filter(call=>call==='status').length,0);
        await page.evaluate(() => {
          Reflect.deleteProperty(document,'visibilityState');
          document.dispatchEvent(new Event('visibilitychange'));
        });
      }
      await page.getByText(result==='lost'?'You lost!':'You won 18 diamonds.',{exact:true}).waitFor();
      const resultMs = Math.round(performance.now()-started);
      await page.waitForTimeout(150);
      const trace = requests.slice(from);
      assert.equal(trace.filter(call=>call==='flip').length,1);
      assert.equal(trace.filter(call=>call==='prepare').length,1);
      if (result==='recovered' || result==='hidden_recovery') assert.ok(trace.includes('status'));
      if (process.env.PERFORMANCE_BASELINE !== '1' && result!=='hidden_recovery') {
        assert.equal(trace.filter(call=>call==='snapshot').length,1);
        assert.equal(trace.filter(call=>call.startsWith('wallet:')).length,2);
      }
      console.log(JSON.stringify({journey:'diamond_flip',result,resultMs,trace}));
    }
    for (const interruption of ['reload', 'navigation']) {
      const from = requests.length;
      await page.getByRole('button',{name:/^Flip (Now|Again)$/}).click();
      const sent = page.waitForRequest(request =>
        request.method()==='POST' && new URL(request.url()).pathname==='/api/diamond-flip' &&
        request.postDataJSON()?.action==='flip');
      await page.getByRole('button',{name:'Confirm',exact:true}).click();
      await sent;
      if (interruption==='reload') {
        failFirstStatus = true;
        await page.reload();
      } else {
        await page.locator('a[href="/dashboard"]').first().click();
        await page.waitForURL(origin+'/dashboard');
        const offPage = requests.length;
        await delay(1300);
        assert.ok(!requests.slice(offPage).some(call=>['status','snapshot','history'].includes(call)));
        await page.goto(origin+'/earn-more/diamond-flip');
      }
      await page.getByText('You won 18 diamonds.',{exact:true}).waitFor();
      if (interruption==='reload') assert.equal(requests.slice(from).filter(call=>call==='status').length,2);
      assert.equal(requests.slice(from).filter(call=>call==='flip').length,1);
      console.log(JSON.stringify({journey:'diamond_flip_interruption',interruption,trace:requests.slice(from)}));
    }
    assert.deepEqual(state.errors,[]);
  } finally { await context.close(); }
}

async function checkPromotionPanel() {
  const { page, context } = await setup(390);
  const calls=[];
  let saved;
  await context.route('**/api/admin/promotions*', async route => {
    const request=route.request();
    const params=new URL(request.url()).searchParams;
    if (request.method()==='POST' || request.method()==='PATCH') {
      const data=request.postDataJSON();
      saved=data.payload || data;
      calls.push({method:request.method(),status:saved.status});
      return route.fulfill({json:{id:'11111111-1111-4111-8111-111111111111'}});
    }
    calls.push(Object.fromEntries(params));
    if (params.get('section')) return route.fulfill({json:{rows:[],hasMore:false}});
    const name=saved?.name || params.get('q') || (params.get('page')==='1'?'Second page':'First page');
    return route.fulfill({json:{promotions:[{
      id:'11111111-1111-4111-8111-111111111111',name,planIds:['starter'],redemptionCount:250,
      status:saved?.status || 'draft',visibility:'public',discount_type:'percentage',discount_value:10,
      start_at:'2026-12-01T12:00:00Z',end_at:'2026-12-02T12:00:00Z',
    }],hasMore:!params.get('q'),metrics:params.get('metrics')?{totalPromotions:100}:null}});
  });
  try {
    await page.goto(origin+'/admin/subscriptions');
    await page.getByRole('cell',{name:'First page',exact:true}).waitFor();
    assert.equal(calls.length,1);
    assert.equal(calls[0].metrics,'1');
    assert.ok(await page.getByRole('button',{name:'Delete draft'}).isDisabled());
    const listing=page.locator('section').filter({has:page.getByRole('heading',{name:'Discount promotions',exact:true})}).last();
    await listing.getByRole('button',{name:'Next',exact:true}).click();
    await page.getByRole('cell',{name:'Second page',exact:true}).waitFor();
    assert.equal(calls[1].page,'1');
    assert.equal(calls[1].metrics,undefined);
    await page.getByLabel('Search promotions').fill('Find me');
    await page.getByRole('button',{name:'Search',exact:true}).click();
    await page.getByRole('cell',{name:'Find me',exact:true}).waitFor();
    const filtered=page.waitForRequest(request=>new URL(request.url()).searchParams.get('status')==='draft');
    await page.getByLabel('Filter by status').selectOption('draft');
    await filtered;
    const history=page.waitForResponse(response=>new URL(response.url()).searchParams.get('section')==='redemptions');
    await page.getByText('Recent redemptions',{exact:true}).click();
    await history;
    assert.ok(calls.some(call=>call.section==='redemptions'));
    assert.ok(calls.some(call=>call.q==='Find me' && call.status==='draft' && call.page==='0'));
    assert.equal(calls.filter(call=>call.section==='audit').length,0);
    const audit=page.waitForResponse(response=>new URL(response.url()).searchParams.get('section')==='audit');
    await page.getByText('Audit trail',{exact:true}).click();
    await audit;
    let reloads=0;
    page.on('load',()=>{ reloads++; });
    await page.getByLabel('Name',{exact:true}).fill('New fixture promotion');
    await page.getByLabel('Starts (local time; stored UTC)').fill('2026-12-01T12:00');
    await page.getByLabel('Ends (local time; stored UTC)').fill('2026-12-02T12:00');
    await page.getByRole('button',{name:'Create promotion',exact:true}).click();
    await page.getByRole('cell',{name:'New fixture promotion',exact:true}).waitFor();
    const editForm=page.locator('section.form-card').filter({
      has:page.getByRole('heading',{name:'Edit promotion',exact:true}),
    });
    const editStatus=editForm.locator('select').filter({has:page.locator('option').filter({hasText:/^draft$/})});
    await page.getByRole('button',{name:'Edit / status'}).click();
    await editStatus.selectOption('active');
    await page.getByRole('button',{name:'Save new version'}).click();
    await listing.getByRole('cell',{name:'active',exact:true}).waitFor();
    await page.getByRole('button',{name:'Edit / status'}).click();
    await editStatus.selectOption('paused');
    await page.getByRole('button',{name:'Save new version'}).click();
    await listing.getByRole('cell',{name:'paused',exact:true}).waitFor();
    assert.equal(reloads,0);
    assert.deepEqual(calls.filter(call=>call.method).map(call=>[call.method,call.status]),
      [['POST','draft'],['PATCH','active'],['PATCH','paused']]);
    console.log(JSON.stringify({journey:'promotion_panel',width:390,requests:calls}));
  } finally { await context.close(); }
}

try {
  await checkReferrals();
  await checkFlips();
  if (process.env.PERFORMANCE_BASELINE !== '1') await checkPromotionPanel();
} finally { await browser.close(); }
