import assert from 'node:assert/strict';
import { browser, setup, origin, id, rid, fits } from './helpers/campaign-browser.mjs';

const future = new Date(Date.now()+86400000).toISOString();
const snapshot = {
  enabled:true,state:'active',termsAccepted:true,balance:'1200',liquidity:'5000',wagered:'0',burned:'0',
  freeSpins:1,respins:0,entitlements:[{id,kind:'free',denomination:'50'}],promotions:[],pendingGold:[],result:null,
};
const stake = {
  balance:'1200',depositsEnabled:true,spinEnabled:true,serverTime:new Date().toISOString(),unstakes:[],history:[],poolHistory:[],
  totals:{realized:'0',unrealized:'0',pending:'0'},legacy:{liquidity:'100',value:'11',protected:'2',pending:'5',historicalNet:'3'},
  games:[{id:'diamond_flip',poolId:null,general:true},{id:'diamond_spin',poolId:'diamond_spin',general:true}],
  pools:['general','diamond_spin'].map((poolId,i) => ({
    id:poolId,title:i?'Diamond Spin Stake':'General Stake',liquidity:'100',exposure:'0',value:'0',principal:'0',
    realized:'0',unrealized:'0',protected:'0',feeRemainder:0,autoReinvest:true,revision:null,
  })),
};
const admin = {
  settings:{state:'paused',revision:'1',model_version:1},enabled:true,games:[],pools:[],
  promotions:[{id,title:'First ten',claimed:3,capacity:10,enabled:true,ends_at:future}],stats:{burned:'0'},
  outstanding:{admin:0,promotion:0},audit:[],claims:[],redemptions:[],
};

try {
  for (const width of [320,375,390,430,768,1024,1280,1440]) for (const dark of [false,true]) {
    const test = await setup(width,dark);
    try {
      const { context,page } = test;
      if (width === 1280 && !dark) await page.emulateMedia({ reducedMotion:'no-preference' });
      const calls=[];
      let result=null;
      let delayResponse = false;
      let allowComplimentary = false;
      let forceLoss = false;
      let serverSettled;
      let resumeResponse;
      await context.route('**/api/diamond-spin**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (request.method() === 'GET') return route.fulfill({
          json:{...snapshot,result:url.searchParams.has('requestId') && url.searchParams.get('requestId')!==result?.requestId ? null : result},
        });
        const body=request.postDataJSON();
        calls.push(body);
        if (body.entitlement && !allowComplimentary) return route.fulfill({ status:409, json:{ message:'Not Enough Liquidity' } });
        if (width === 1280 && !dark) await new Promise(resolve => setTimeout(resolve,250));
        result=forceLoss ? {
          id:rid,requestId:body.key,grid:[1,2,3,4,5,2,3,4,5,1,3,4,5,1,2],matches:[0,0,0,0,0],kind:'paid',
          wager:body.wager,credit:'0',fee:'1',gold:null,
        } : {
          id:rid,requestId:body.key,grid:[1,1,1,1,1,2,2,2,2,2,4,5,3,4,2],matches:[5,5,0,0,0],kind:'paid',
          wager:body.wager,credit:'200',fee:'5',gold:null,
        };
        if (body.entitlement) result={
          ...result,grid:[1,1,1,2,3,5,2,4,5,3,2,3,5,4,1],matches:[3,0,0,0,0],kind:'free',
          credit:'13',fee:'1',fractional:{playerPendingTenths:5},
        };
        if (delayResponse) {
          serverSettled();
          await new Promise(resolve => { resumeResponse = resolve; });
        }
        return route.fulfill({json:result}).catch(() => {});
      });
      await context.route('**/api/stake', route => route.request().method() === 'GET'
        ? route.fulfill({json:stake}) : route.fulfill({json:{ok:true}}));
      await page.goto(origin+'/earn-more/diamond-spin');
      await page.getByRole('heading',{name:'Diamond Spin',exact:true}).first().waitFor();
      await page.getByRole('button',{name:'Rewards & Rules'}).click();
      await page.getByRole('dialog').getByText('150% total payout').waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await page.getByRole('dialog').count(),0);
      await page.getByRole('button',{name:'50 ◆',exact:true}).click();
      await page.getByRole('button',{name:/^Spin · 50 ◆$/}).click();
      await page.getByText('Mega Hit!',{exact:true}).waitFor();
      await page.getByText('Reward credited · +200 ◆',{exact:true}).waitFor();
      await page.getByText('Moon reward · 1 free spin saved.').waitFor();
      assert.equal(await page.locator('[data-winner]').count(),10);
      assert.equal(await page.getByRole('img',{name:'Diamond',exact:true}).count(),5);
      assert.equal(calls.filter(call=>call.wager).length,1);
      await page.reload();
      await page.getByText('Mega Hit!',{exact:true}).waitFor();
      assert.equal(calls.filter(call=>call.wager).length,1,'refresh never submits a new wager');
      await page.getByRole('button',{name:/Use Free Spin/}).click();
      await page.getByRole('alert').filter({hasText:'Your free spin has been saved.'}).waitFor();
      assert.equal(await page.getByRole('button',{name:/Use Free Spin/}).isEnabled(),true);
      await fits(page);

      if (width === 1280 && !dark) {
        // The server has stored the spin, but the original response is still in flight during navigation.
        delayResponse = true;
        const settled = new Promise(resolve => { serverSettled = resolve; });
        await page.getByRole('button',{name:/^Spin · 10 ◆$/}).click();
        await settled;
        await page.reload();
        await page.getByText('Mega Hit!',{exact:true}).waitFor();
        resumeResponse();
        delayResponse = false;
        assert.equal(calls.filter(call=>call.wager).length,2,'pending result recovery did not submit a third wager');
        assert.equal(await page.getByRole('button',{name:'Recover previous spin'}).count(),0);
      }

      allowComplimentary = true;
      await page.getByRole('button',{name:/Use Free Spin/}).click();
      const pendingText = 'Fractional winnings are saved for a future wallet credit.';
      await page.getByText('Winning Spin!',{exact:true}).waitFor();
      await page.getByText('Net credited · +13 ◆',{exact:true}).waitFor();
      await page.getByText(pendingText).waitFor();
      await page.reload();
      await page.getByText(pendingText).waitFor();
      assert.equal(calls.filter(call=>call.entitlement).length,2,'refresh submits no complimentary redemption');

      if (width === 1280 && !dark) {
        const secondDevice = await setup(390,false);
        try {
          await secondDevice.context.route('**/api/diamond-spin**', route =>
            route.fulfill({json:{...snapshot,balance:'1213',result}}));
          await secondDevice.page.goto(origin+'/earn-more/diamond-spin');
          await secondDevice.page.getByText(pendingText).waitFor();
          await secondDevice.page.getByText('1,213',{exact:true}).waitFor();
        } finally { await secondDevice.context.close(); }
      }

      forceLoss = true;
      await page.getByRole('button',{name:/^Spin · 10 ◆$/}).click();
      await page.getByText('Lost 10 Diamonds.',{exact:true}).waitFor();
      assert.equal(await page.getByText('1 ◆ fee burned.',{exact:true}).count(),0,'losing result hides fee accounting details');

      await page.getByRole('link',{name:'View Stake'}).click();
      await page.getByText('Total Stake liquidity').waitFor();
      await page.getByLabel('Stake amount',{exact:true}).fill('20');
      await page.getByRole('button',{name:'Stake Diamonds'}).click();
      await page.getByRole('dialog').getByText('20 ◆ · General Stake').waitFor();
      await page.getByRole('button',{name:'Confirm',exact:true}).click();
      await page.getByText('Stake updated.').waitFor();
      await page.getByRole('heading',{name:'General Stake',exact:true}).waitFor();
      await fits(page);
      assert.deepEqual(test.state.errors,[]);
      console.log(`PASS Spin and Stake at ${width}px in ${dark?'dark':'light'} mode`);
    } finally { await test.context.close(); }
  }

  const test = await setup(390,false);
  try {
    const calls=[];
    await test.context.route('**/api/admin/diamond-spin**', route => {
      const url = new URL(route.request().url());
      if (url.searchParams.has('search')) return route.fulfill({json:[{id,email:'verified@example.test',username:'verified'}]});
      if (route.request().method()==='GET') return route.fulfill({json:admin});
      calls.push(route.request().postDataJSON());
      return route.fulfill({json:{granted:1}});
    });
    await test.page.goto(origin+'/admin/diamond-spin');
    await test.page.getByRole('heading',{name:'Grant free spins'}).waitFor();
    await test.page.getByLabel('Find verified users').fill('verified');
    await test.page.getByRole('button',{name:'Search',exact:true}).click();
    await test.page.getByLabel(/verified@example\.test/).check();
    await test.page.getByRole('button',{name:'Review Grant · 1 selected'}).click();
    assert.equal(calls.length,0);
    await test.page.getByRole('dialog').getByRole('button',{name:'Confirm',exact:true}).click();
    await test.page.getByText('1 complimentary spins issued.').waitFor();
    assert.deepEqual(calls[0].values.users,[id]);
    await test.page.getByLabel('Title',{exact:true}).fill('Fixture promotion');
    await test.page.getByLabel('Description',{exact:true}).fill('One free spin per verified user.');
    await test.page.getByLabel('Unique participants').fill('10');
    await test.page.getByLabel('Starts (local time)').fill('2026-11-21T17:00');
    await test.page.getByLabel('Ends (local time)').fill('2026-11-22T17:00');
    await test.page.getByRole('button',{name:'Review Promotion'}).click();
    await test.page.getByRole('dialog').getByText(/10 unique claims/).waitFor();
    await Promise.all([
      test.page.waitForResponse(response => response.url().endsWith('/api/admin/diamond-spin') && response.request().method() === 'POST'),
      test.page.getByRole('dialog').getByRole('button',{name:'Confirm',exact:true}).click(),
    ]);
    assert.equal(calls[1].action,'promotion');
    assert.equal(calls[1].values.capacity,'10');
    await fits(test.page);
    assert.deepEqual(test.state.errors,[]);
    console.log('PASS admin recipient search, review, grant, and promotion creation on mobile');
  } finally { await test.context.close(); }
} finally { await browser.close(); }
