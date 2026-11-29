// Local UI fixtures only. Intercepts all APIs; never touches a live account or database.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.FRAUD_BROWSER_MODULE || 'playwright');
const origin = process.env.FRAUD_TEST_ORIGIN || 'http://127.0.0.1:3124';
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const browser = await chromium.launch({ headless: true });
const userId='11111111-1111-4111-8111-111111111111', caseId='22222222-2222-4222-8222-222222222222';
const now=new Date().toISOString(), encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const records=Array.from({length:23},(_,index)=>({id:index===0?caseId:`33333333-3333-4333-8333-${String(index).padStart(12,'0')}`,user_id:index===0?userId:`44444444-4444-4444-8444-${String(index).padStart(12,'0')}`,score:100-index*3,severity:index===0?'critical':index<10?'high':'medium',status:'open',version:1,assigned_to:null,updated_at:now}));
const ruleCaseId='88888888-8888-4888-8888-888888888888';
records[21]={...records[21],id:ruleCaseId,user_id:null,kind:'rule',rule:'chat_reward_replay_v1',title:'Conflicting rewarded chat replay',severity:'high',score:75};
const sharedCaseId='99999999-9999-4999-8999-999999999999';
records[22]={...records[22],id:sharedCaseId,user_id:null,score:0,severity:'low'};
const user={id:userId,email:'admin@example.invalid',email_confirmed_at:now,created_at:now,role:'authenticated',aud:'authenticated',app_metadata:{provider:'email',providers:['email']},user_metadata:{username:'fraud_reviewer'}};
const session={access_token:`${encode({alg:'HS256'})}.${encode({sub:userId,role:'authenticated',aal:'aal2',exp:Math.floor(Date.now()/1000)+3600})}.fixture`,refresh_token:'local-only',expires_at:Math.floor(Date.now()/1000)+3600,user};
try {
  for (const width of [390,1280]) for (const role of ['super_admin','moderator']) {
    const context=await browser.newContext({viewport:{width,height:1000}});
    await context.addInitScript(({session,width})=>{localStorage.setItem('aiearn-supabase-session',JSON.stringify(session));localStorage.setItem('aiearn-theme',width===390?'dark':'light');},{session,width});
    let status='open',version=1,outage=false,assignedTo=null;
    const actions=[];
    const record=()=>({...records[0],status,version,assigned_to:assignedTo,updated_at:now});
    await context.route('**/*',route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.pathname.startsWith('/auth/v1/')){
        return route.fulfill({json:url.pathname.endsWith('/user')?user:session,headers:{'access-control-allow-origin':'*'}});
      }
      if(url.origin!==origin)return route.abort();
      if(!url.pathname.startsWith('/api/'))return route.continue();
      if(url.pathname==='/api/admin/access')return route.fulfill({json:{role,bootstrapAvailable:false,aal2:true}});
      if(url.pathname==='/api/admin/fraud'){
        if(outage)return route.fulfill({status:503,json:{code:outage==='permissions'?'FRAUD_MONITORING_PERMISSIONS_REQUIRED':'FRAUD_MONITORING_UNAVAILABLE'}});
        if(request.method()==='POST'){
          const body=request.postDataJSON();actions.push(body);
          assert.ok(['inspect','review','assign','scan_batch'].includes(body.action));
          if(body.action==='review'){status=body.status;version++;}
          if(body.action==='assign'){assignedTo=body.reviewerId;version++;}
          if(body.action==='scan_batch')return route.fulfill({json:{inspected:2,ruleMatches:2,newRuleAlerts:1,ruleErrors:0,missingRuleCoverage:0,lastUserId:userId,done:true}});
          return route.fulfill({json:{mode:'monitoring_only'}});
        }
        if(url.searchParams.get('caseId')===sharedCaseId) return route.fulfill({json:{
          case:{...records[22],assessment:{mode:'monitoring_only',kind:'shared_ip'}},history:[],
          sharedIp:{accountCount:2,firstObservedAt:now,latestObservedAt:now,expiresAt:now,windowHours:168,
            lastNearTimeAt:now,page:0,pageSize:100,accounts:[{userId,username:'network_fixture',firstObservedAt:now,
              latestObservedAt:now,firstEventId:'synthetic-network-event',latestEventId:'synthetic-network-event'}]},
        }});
        if(url.searchParams.get('caseId')===ruleCaseId) return route.fulfill({json:{
          case:{...records[21],assessment:{mode:'monitoring_only',kind:'rule',confidence:'High',sampledAt:now,accountIds:[userId],
            findings:[{rule:'chat_reward_replay_v1',points:75,explanation:'A recorded reward already used this UUID.',sourceIds:['synthetic-reward-source']}]}},history:[],
        }});
        if(url.searchParams.has('caseId'))return route.fulfill({json:{case:{...record(),assessment:{mode:'monitoring_only',score:100,severity:'critical',sampledAt:now,truncated:true,accountIds:[userId],findings:[{rule:'fixture_v1',points:100,explanation:'Investigative fixture; review evidence.',sourceIds:['committed-source-id']}]}},history:[{id:1,action:'assessment',note:null,actor_id:userId,created_at:now}]}});
        const pageNumber=Number(url.searchParams.get('page')||0),start=pageNumber*20;
        const type=url.searchParams.get('type');
        const listed=type==='shared_ip'?[records[22]]:type==='rule'?[records[21]]:records;
        return route.fulfill({json:{cases:listed.slice(start,start+20).map(row=>row.id===caseId?record():row),page:pageNumber,pageSize:20,totalCases:listed.length,unreadAlerts:1,openCases:1,highRiskCases:1}});
      }
      if(url.pathname==='/api/admin/navigation-notifications')return route.fulfill({json:{counts:{fraud:1}}});
      if(url.pathname==='/api/maintenance')return route.fulfill({json:{enabled:false}});
      if(url.pathname==='/api/chat/history')return route.fulfill({json:{conversations:[],messages:[],legacyImportComplete:true}});
      if(url.pathname==='/api/chat')return route.fulfill({json:{utcDate:now.slice(0,10),quotaResetAt:null}});
      if(url.pathname==='/api/diamonds')return route.fulfill({json:{availableDiamonds:'900',reservedDiamonds:'100',activity:[],subscriptions:[]}});
      if(url.pathname==='/api/profile/settings')return route.fulfill({json:{termsAccepted:true}});
      return route.fulfill({json:{}});
    });
    const page=await context.newPage();
    await page.goto(`${origin}/${role==='super_admin'?'admin':'moderator'}/fraud`);
    await page.getByRole('heading',{name:'Fraud Detection Center'}).waitFor();
    await page.getByText('100/100 · critical',{exact:true}).waitFor();
    await page.getByText('Page 1 of 2',{exact:true}).waitFor();
    assert.equal(await page.locator('tbody tr').count(),20);
    await page.getByRole('button',{name:'Next',exact:true}).click();
    await page.getByText('Page 2 of 2',{exact:true}).waitFor();
    assert.equal(await page.locator('tbody tr').count(),3);
    assert.equal(await page.getByText(records[20].user_id,{exact:true}).count(),1);
    await page.getByLabel('Investigation type').selectOption('shared_ip');
    await page.getByText('Showing 1 of 1 investigations', { exact: false }).waitFor();
    const shared = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'Shared IP', exact: true }) });
    await shared.getByRole('button',{name:'Review evidence'}).click();
    await page.getByRole('heading',{name:'Shared IP · Informational'}).waitFor();
    await page.getByRole('cell',{name:'network_fixture'}).waitFor();
    await page.getByText('2 accounts observed within 168 hours.').waitFor();
    await page.getByLabel('Investigation type').selectOption('rule');
    await page.getByRole('cell',{name:'Security alert · High confidence',exact:true}).waitFor();
    await page.getByRole('row').filter({has:page.getByRole('cell',{name:'Conflicting rewarded chat replay',exact:true})}).getByRole('button',{name:'Review evidence'}).click();
    await page.getByRole('heading',{name:`Investigation ${ruleCaseId}`,exact:true}).waitFor();
    await page.getByLabel('Investigation type').selectOption('all');
    await page.getByText('Page 1 of 2',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Inspect account',exact:true}).count(),role==='super_admin'?1:0);
    if(role==='super_admin') {
      await page.getByRole('button',{name:'Inspect all user activity'}).click();
      await page.getByRole('status').filter({hasText:'Inspected 2 accounts · scan complete · 2 independent rule matches · 1 new rule alerts'}).waitFor();
    }
    await page.getByRole('row').filter({has:page.getByRole('cell',{name:userId,exact:true})}).getByRole('button',{name:'Review evidence'}).click();
    await page.getByRole('heading',{name:`Investigation ${caseId}`,exact:true}).waitFor();
    if(role==='super_admin') {
      await page.getByLabel('Reason or analyst note').fill('Assign this case to an authorized investigator.');
      await page.getByLabel('Staff reviewer UUID').fill(userId);
      await page.getByRole('button',{name:'Assign investigator',exact:true}).click();
      await page.getByText(`Assigned reviewer: ${userId}`,{exact:true}).waitFor();
    }
    await page.getByLabel('Investigation status').selectOption('dismissed');
    await page.getByLabel('Reason or analyst note').fill('Legitimate household association; dismiss this false positive.');
    await page.getByRole('button',{name:'Record investigation decision'}).click();
    await page.getByRole('cell',{name:'dismissed',exact:true}).waitFor();
    const reviewActions=actions.filter(action=>['assign','review'].includes(action.action));
    assert.equal(reviewActions.length,role==='super_admin'?2:1);assert.equal(reviewActions[0].expectedVersion,1);
    assert.equal(reviewActions.at(-1).expectedVersion,role==='super_admin'?2:1);
    assert.equal(await page.getByRole('button',{name:/suspend|ban|freeze|hold|captcha|adjust balance/i}).count(),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'page must fit mobile viewport');
    outage=true;
    await page.getByRole('button',{name:'Refresh monitoring'}).click();
    await page.getByRole('alert').filter({hasText:'Fraud monitoring is temporarily unavailable.'}).waitFor();
    outage='permissions';
    await page.getByRole('button',{name:'Refresh monitoring'}).click();
    await page.getByRole('alert').filter({hasText:'Monitoring database permissions need repair.'}).waitFor();
    console.log(`PASS fraud review, false-positive dismissal and outage UI: ${role}, ${width}px`);
    await context.close();
  }
} finally { await browser.close(); }
