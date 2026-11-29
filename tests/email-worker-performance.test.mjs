import assert from 'node:assert/strict';
import test from 'node:test';
import Module, {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
const require=createRequire(import.meta.url);
const filename=path.resolve('supabase/functions/send-emails/index.ts');
let handler;
const env={EMAIL_CRON_SECRET:'s'.repeat(64),EMAIL_URGENT_SECRET:'u'.repeat(64),SUPABASE_URL:'https://fixture.supabase.test',SUPABASE_SERVICE_ROLE_KEY:'fixture-only',RESEND_API_KEY:'fixture-only',RESEND_FROM_EMAIL:'test@example.test',NEXT_PUBLIC_APP_URL:'https://app.example.test'};
globalThis.Deno={env:{get:key=>env[key]},serve:fn=>{handler=fn;}};
function loadWorker(source) {
 const module=new Module(filename);module.filename=filename;module.paths=Module._nodeModulePaths(path.dirname(filename));
 module._compile(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);
 return handler;
}
const worker=loadWorker(readFileSync(filename,'utf8'));
const baseline=process.env.EMAIL_BENCH_BASELINE?loadWorker(readFileSync(process.env.EMAIL_BENCH_BASELINE,'utf8')):null;
const row=(id)=>({id,recipient_email:`${id}@example.test`,user_id:'fixture-user',template_id:'notice',template_version:1,attempts:1,locked_at:new Date().toISOString(),variables:{}});
const template={category:'transactional',allowed_variables:['dashboard_url'],subject:'Service notice',html_body:'<a href="{{dashboard_url}}">Open</a>',text_body:'Open {{dashboard_url}}'};
async function run(rows=[],options={}){
 const original={fetch:globalThis.fetch,log:console.log,error:console.error};const calls=[],logs=[];
 const queue=options.sharedQueue??[...rows];
 const sentById=options.sentById??new Map();
 const initialRows=new Map(queue.map(item=>[item.id,item]));
 const invoke=options.worker??worker;
 let holder;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input));const body=init.body?JSON.parse(init.body):null;calls.push({path:url.pathname,query:url.search,body,headers:init.headers,at:Date.now()});
  assert.ok(init.signal,'every worker I/O has a deadline');
  if(options.intercept){const result=await options.intercept(url,init,body);if(result)return result;}
  if(url.hostname==='api.resend.com'){
   const key=init.headers['Idempotency-Key'];
   if(!sentById.has(key))sentById.set(key,'provider-'+body.to[0]);
   return Response.json({id:sentById.get(key)});
  }
  if(url.pathname.endsWith('/claim_email_outbox'))return Response.json(queue.splice(0,25));
  if(url.pathname.endsWith('/sync_email_campaign_statuses'))return Response.json(null);
  if(url.pathname.endsWith('/claim_email_dispatch')){
   if(holder&&holder!==body.p_run)return Response.json({busy:true,rows:[]});
   const picked=[];
   for(let i=0;i<queue.length&&picked.length<body.p_limit;){
    if(body.p_urgent&&!['password_changed','payment_confirmation','withdrawal_paid','withdrawal_requested','account_upgrade'].includes(queue[i].template_id)){i++;continue;}
    picked.push(queue.splice(i,1)[0]);
   }
   if(picked.length)holder=body.p_run;
   return Response.json({busy:false,rows:picked});
  }
  if(url.pathname.endsWith('/release_email_dispatch')){
   if(holder===body.p_run)holder=undefined;
   return new Response(null,{status:204});
  }
  if(url.pathname.endsWith('/email_template_versions'))return Response.json([{snapshot:options.template??template}]);
  if(url.pathname.endsWith('/is_email_recipient_eligible'))return Response.json(options.eligible!==false);
  if(url.pathname.endsWith('/newsletter_delivery_allowed'))return Response.json(options.eligible!==false);
  if(url.pathname.endsWith('/email_campaigns'))return Response.json([{status:options.campaignStatus??'queued'}]);
  if(options.sharedQueue&&init.method==='PATCH'&&body?.status==='queued'){
   const id=url.searchParams.get('id');
   if(id?.startsWith('in.('))for(const entry of id.slice(4,-1).split(',')){
    const pending=initialRows.get(entry);
    if(pending)queue.push(pending);
   }
  }
  if(init.method==='PATCH'&&init.headers.Prefer==='return=representation')return Response.json([{id:'fixture'}]);
  if(init.method==='PATCH'||url.pathname.endsWith('/email_delivery_logs'))return new Response(null,{status:204});
  throw Error('Unexpected fixture path '+url.pathname);
 };
 console.log=(m)=>logs.push(m);console.error=(m)=>logs.push(m);
 try{
  const request=(urgent=options.urgent)=>new Request('https://worker.example.test',{method:'POST',headers:{
   authorization:'Bearer '+(options.credential||(urgent?env.EMAIL_URGENT_SECRET:env.EMAIL_CRON_SECRET)),
   ...(urgent?{'X-Email-Dispatch-Mode':'urgent'}:{})
  }});
  const responses=options.concurrent?await Promise.all([invoke(request()),invoke(request(options.mixed?true:options.urgent))]):[await invoke(request())];
  return {calls,logs,responses,results:await Promise.all(responses.map(r=>r.json()))};
 }finally{Object.assign(globalThis,{fetch:original.fetch});console.log=original.log;console.error=original.error;}
}
const patches=t=>t.calls.filter(c=>c.path.endsWith('/email_outbox')&&c.body);
const sends=t=>t.calls.filter(c=>c.path==='/emails');
test('empty queue succeeds without transport credentials and performs two database calls',async()=>{
 const key=env.RESEND_API_KEY;delete env.RESEND_API_KEY;
 try{const t=await run();assert.equal(t.responses[0].status,200);assert.equal(t.calls.length,2);assert.equal(t.results[0].sent,0);}finally{env.RESEND_API_KEY=key;}
});
test('missing Edge app URL uses the trusted canonical origin and still delivers service messages',async()=>{
 const appUrl=env.NEXT_PUBLIC_APP_URL;delete env.NEXT_PUBLIC_APP_URL;
 try{const t=await run([row('service')]);assert.equal(t.responses[0].status,200);assert.equal(t.results[0].sent,1);assert.ok(sends(t)[0].body.html.includes('https://aiearn.chat/dashboard'));assert.ok(sends(t)[0].body.text.includes('https://aiearn.chat/dashboard'));}finally{env.NEXT_PUBLIC_APP_URL=appUrl;}
});
test('invalid configured app URL is rejected and claims are preserved without a delivery attempt',async()=>{
 const appUrl=env.NEXT_PUBLIC_APP_URL;env.NEXT_PUBLIC_APP_URL='http://untrusted.example.test';
 try{const t=await run([row('service')]);assert.equal(t.responses[0].status,503);assert.equal(t.results[0].error,'INVALID_APP_URL');assert.equal(sends(t).length,0);assert.equal(patches(t)[0].body.attempts,0);}finally{env.NEXT_PUBLIC_APP_URL=appUrl;}
});
test('one and multiple queued messages reuse immutable versions but recheck each recipient',async()=>{
 for(const count of [1,4]){const t=await run(Array.from({length:count},(_,i)=>row('mail-'+i)));assert.equal(t.results[0].sent,count);assert.equal(t.calls.filter(c=>c.path.endsWith('/email_template_versions')).length,1);assert.equal(t.calls.filter(c=>c.path.endsWith('/is_email_recipient_eligible')).length,count);assert.equal(new Set(sends(t).map(c=>c.headers['Idempotency-Key'])).size,count);}
});
test('concurrent and repeated invocations claim disjoint work',async()=>{
 const t=await run([row('mail')],{concurrent:true});assert.equal(sends(t).length,1);assert.equal(t.results.reduce((n,r)=>n+r.sent,0),1);
});
test('transient transport failure, timeout, and exhausted retries remain bounded',async()=>{
 for(const mode of ['rate','timeout','attempts']){
  const email=row('mail');if(mode==='attempts')email.attempts=8;
  const t=await run([email],{intercept:async u=>{if(u.hostname!=='api.resend.com')return;if(mode==='timeout')throw new DOMException('private address','TimeoutError');return Response.json({message:'private address'},{status:429});}});
  const failed=patches(t).find(c=>c.body.last_error);assert.equal(failed.body.status,mode==='attempts'?'failed':'queued');assert.equal(failed.body.terminal_failure,mode==='attempts');assert.ok(Date.parse(failed.body.available_at)>Date.now());assert.ok(!JSON.stringify(t.logs).includes('private address'));
 }
});
test('a hanging provider request is aborted by the actual six-second deadline',async()=>{
 const started=Date.now();
 const keepAlive=setTimeout(()=>{},8000);
 let t;
 try { t=await run([row('mail')],{intercept:async(u,init)=>{
   if(u.hostname==='api.resend.com')return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));
 }}); } finally { clearTimeout(keepAlive); }
 assert.ok(Date.now()-started<8000);assert.equal(t.results[0].failed,1);
 assert.equal(patches(t).find(c=>c.body.last_error).body.last_error,'EMAIL_REQUEST_TIMEOUT');
});
test('permanent recipient/template failures remain inspectable and terminal',async()=>{
 const t=await run([row('mail')],{intercept:async u=>u.hostname==='api.resend.com'?Response.json({message:'recipient secret'},{status:422}):undefined});
 assert.equal(patches(t).find(c=>c.body.status==='failed').body.terminal_failure,true);
 const malformed=await run([row('mail')],{template:{...template,subject:'{{missing}}'}});assert.equal(sends(malformed).length,0);assert.equal(patches(malformed).find(c=>c.body.status==='failed').body.terminal_failure,true);
});
test('partial batch failures do not discard successful messages',async()=>{
 const t=await run([row('bad'),row('good')],{intercept:async(u,init,body)=>u.hostname==='api.resend.com'&&body.to[0].startsWith('bad')?new Response(null,{status:500}):undefined});
 assert.equal(t.results[0].sent,1);assert.equal(t.results[0].failed,1);
});
test('database failure is sanitized and exposes the failing phase',async()=>{
 const t=await run([],{intercept:async u=>u.pathname.endsWith('/claim_email_dispatch')?Response.json({message:'private db'},{status:503}):undefined});
 assert.equal(t.responses[0].status,503);assert.equal(t.results[0].stage,'claim_queue');assert.ok(!JSON.stringify(t.logs).includes('private db'));
});
test('campaign-status recovery failure does not block independent service email delivery',async()=>{
 const t=await run([row('service')],{intercept:async u=>u.pathname.endsWith('/sync_email_campaign_statuses')?new Response(null,{status:503}):undefined});
 assert.equal(t.responses[0].status,200);assert.equal(t.results[0].sent,1);
 assert.ok(t.logs.some(l=>l.includes('sync_campaigns')));
});
test('accepted delivery and suppression are never requeued after audit failure',async()=>{
 for(const eligible of [true,false]){const t=await run([row('mail')],{eligible,intercept:async u=>u.pathname.endsWith('/email_delivery_logs')?new Response(null,{status:503}):undefined});assert.equal(patches(t).some(c=>c.body.status==='queued'),false);assert.equal(sends(t).length,eligible?1:0);if(eligible){assert.equal(t.results[0].sent,1);assert.equal(t.results[0].failed,0);assert.equal(t.results[0].warnings,1);}}
});
test('provider acceptance followed by status-write failure keeps recovery lease',async()=>{
 const t=await run([row('mail')],{intercept:async(u,init,body)=>u.pathname.endsWith('/email_outbox')&&body?.status==='sent'?new Response(null,{status:503}):undefined});assert.equal(sends(t).length,1);assert.equal(patches(t).some(c=>c.body.status==='queued'),false);assert.ok(t.logs.some(l=>l.includes('DELIVERY_STATUS_UNCONFIRMED')));
});
test('marketing consent, unsubscribe requirements, and transactional messages are separate',async()=>{
 const optedOut=await run([row('mail')],{eligible:false,template:{...template,category:'marketing'}});assert.equal(sends(optedOut).length,0);
 const noLink=await run([row('mail')],{template:{...template,category:'marketing'}});assert.equal(sends(noLink).length,0);assert.equal(patches(noLink).find(c=>c.body.status==='failed').body.last_error,'MARKETING_UNSUBSCRIBE_LINK_MISSING');
 const email=row('mail');email.variables.unsubscribe_url='https://app.example.test/unsubscribe?token=fixture';const t=await run([email],{template:{...template,category:'marketing'}});assert.equal(sends(t)[0].body.headers['List-Unsubscribe-Post'],'List-Unsubscribe=One-Click');
});
test('newsletter confirmation and guest campaigns use the same worker with a final eligibility check',async()=>{
 const verification={...row('verification'),user_id:null,template_id:'newsletter_verification',
  variables:{verification_hash:'a'.repeat(64),verification_url:'https://app.example.test/confirm#t=fixture'}};
 const verified=await run([verification],{template:{category:'transactional',subject:'Confirm',
  allowed_variables:['verification_url'],html_body:'<a href="{{verification_url}}">Confirm</a>',text_body:'Confirm {{verification_url}}'}});
 assert.equal(verified.results[0].sent,1);
 assert.equal(verified.calls.find(c=>c.path.endsWith('/newsletter_delivery_allowed')).body.p_verification_hash,'a'.repeat(64));
 assert.equal(sends(verified)[0].body.headers,undefined);
 assert.deepEqual(patches(verified)[0].body.variables,{});

 const guest={...row('newsletter'),user_id:null,campaign_id:'campaign',campaign_recipient_id:'recipient',
  variables:{newsletter_delivery:true,unsubscribe_url:'https://app.example.test/api/newsletter/preferences?t=fixture'}};
 const optedOut=await run([guest],{eligible:false,template:{...template,category:'marketing'}});
 assert.equal(sends(optedOut).length,0);
 assert.equal(patches(optedOut)[0].body.status,'suppressed');
 const consented=await run([guest],{template:{...template,category:'marketing'}});
 assert.equal(sends(consented)[0].body.headers['List-Unsubscribe-Post'],'List-Unsubscribe=One-Click');
 assert.ok(consented.calls.findIndex(c=>c.path.endsWith('/newsletter_delivery_allowed'))<
   consented.calls.findIndex(c=>c.path==='/emails'));
});
test('configuration failure releases unstarted claims without consuming attempts',async()=>{
 const key=env.RESEND_API_KEY;delete env.RESEND_API_KEY;try{const t=await run([row('mail')]);assert.equal(t.responses[0].status,503);assert.equal(patches(t)[0].body.attempts,0);assert.equal(sends(t).length,0);}finally{env.RESEND_API_KEY=key;}
});
test('cancelled campaigns stop consuming retries and never reach the provider',async()=>{
 const email=row('mail');email.campaign_id='campaign';
 const t=await run([email],{campaignStatus:'cancelled'});
 assert.equal(sends(t).length,0);assert.equal(patches(t)[0].body.status,'suppressed');
});
test('time budget defers unstarted rows with their original attempt budget',async()=>{
 const originalNow=Date.now;let offset=0;Date.now=()=>originalNow()+offset;
 try{const t=await run([row('first'),row('later')],{intercept:async u=>{if(u.hostname==='api.resend.com')offset=19700;}});assert.equal(t.results[0].deferred,1);assert.equal(sends(t).length,1);assert.equal(patches(t).find(c=>c.body.status==='queued').body.attempts,0);}finally{Date.now=originalNow;}
});

test('authenticated urgent wakeup sends only existing urgent mail and skips campaign synchronization',async()=>{
 const items=['password_changed','payment_confirmation','withdrawal_paid','account_upgrade','subscription_expiration']
  .map((template_id,i)=>({...row('eligible-'+i),template_id}));
 const t=await run(items,{urgent:true});
 assert.equal(t.results[0].sent,4);
 assert.equal(sends(t).length,4);
 assert.equal(t.calls.filter(c=>c.path.endsWith('/sync_email_campaign_statuses')).length,0);
 assert.equal(t.calls[0].body.p_recover,false);
 assert.equal(t.calls[0].body.p_urgent,true);
 const forbidden=await run(items,{urgent:true,credential:env.EMAIL_CRON_SECRET});
 assert.equal(forbidden.responses[0].status,401);
 assert.equal(forbidden.calls.length,0);
});

test('an immediate outage remains eligible for scheduled recovery with the same provider key',async()=>{
 const receipt={...row('receipt'),template_id:'payment_confirmation'};
 const failed=await run([receipt],{urgent:true,intercept:async url=>
  url.hostname==='api.resend.com'?new Response(null,{status:503}):undefined});
 const retry=patches(failed).find(c=>c.body.status==='queued');
 assert.ok(retry);
 assert.ok(Date.parse(retry.body.available_at)>Date.now()+50000);
 const recovered=await run([{...receipt,attempts:2}]);
 assert.equal(recovered.results[0].sent,1);
 assert.equal(sends(failed)[0].headers['Idempotency-Key'],sends(recovered)[0].headers['Idempotency-Key']);
});

test('provider throttling stops other sends, keeps their attempts and honors Retry-After',async()=>{
 const t=await run([row('a'),row('b'),row('c')],{intercept:async url=>
  url.hostname==='api.resend.com'?new Response(null,{status:429,headers:{'Retry-After':'180'}}):undefined});
 assert.equal(sends(t).length,1);
 assert.equal(t.results[0].deferred,2);
 assert.ok(t.calls.find(c=>c.path.endsWith('/release_email_dispatch')).body.p_cooldown_ms>=170000);
 assert.equal(patches(t).find(c=>c.query.includes('id=in')).body.attempts,0);
});

test('an active provider cooldown beyond the handoff budget skips additional claims',async()=>{
 const t=await run([row('before-cooldown')],{intercept:async url=>
  url.pathname.endsWith('/claim_email_dispatch')?Response.json({busy:true,rows:[],retry_ms:9000}):undefined});
 assert.equal(t.calls.filter(c=>c.path.endsWith('/claim_email_dispatch')).length,1);
 assert.equal(sends(t).length,0);
});

test('concurrent immediate delivery and scheduled recovery cannot send the same row twice',async()=>{
 const item={...row('only-once'),template_id:'password_changed'};
 const t=await run([item],{concurrent:true,mixed:true});
 assert.equal(sends(t).length,1);
 assert.equal(t.results.reduce((total,result)=>total+result.sent,0),1);
});

async function withClock(action) {
 const now=Date.now;
 const timer=globalThis.setTimeout;
 let clock=now();
 const events=[];
 Date.now=()=>clock;
 globalThis.setTimeout=(callback,ms,...args)=>{
  events.push({time:clock+Math.max(1,Number(ms)||0),callback:()=>callback(...args)});
 };
 try {
  let result,error,done=false,emptyTurns=0;
  action().then(value=>{result=value;done=true;},cause=>{error=cause;done=true;});
  while(!done){
   await new Promise(resolve=>setImmediate(resolve));
   if(done)break;
   if(!events.length){
    assert.ok(++emptyTurns<10000,'virtual worker stalled');
    continue;
   }
   emptyTurns=0;
   events.sort((a,b)=>a.time-b.time);
   const event=events.shift();
   clock=event.time;
   event.callback();
  }
  if(error)throw error;
  return result;
 } finally { Date.now=now;globalThis.setTimeout=timer; }
}

test('bounded campaign throughput for 100, 500, 1000 and 5000 synthetic recipients',async()=>{
 const cases=await withClock(async()=>{
  const measurements=[];
  for(const size of [100,500,1000,5000])for(const version of baseline?[baseline,worker]:[worker]){
   const queue=Array.from({length:size},(_,i)=>({...row('bulk-'+i),campaign_id:'campaign',
    campaign_recipient_id:'bulk-recipient-'+i,variables:{unsubscribe_url:'https://fixture.test/unsubscribe'}}));
   const sentById=new Map();
   const bodies=[];
   let calls=0, duration=0, runs=0, dbCalls=0, maxDuration=0;
   const intervals=version===baseline?60:300;
   const durations=[];
   while(queue.length){
    const started=Date.now();
    const t=await run([],{worker:version,sharedQueue:queue,sentById,template:{...template,category:'marketing'},
     intercept:async url=>{await new Promise(resolve=>setTimeout(resolve,url.hostname==='api.resend.com'?110:85));}});
    assert.equal(t.responses[0].status,200,JSON.stringify(t.results));
    assert.ok(t.results[0].sent>0);
    const performed=sends(t);
    calls+=performed.length;
    dbCalls+=t.calls.length-performed.length;
    bodies.push(t.results[0].sent);
    const time=Date.now()-started;
    duration+=time;maxDuration=Math.max(maxDuration,time);runs++;durations.push(time);
    if(version===worker){
     assert.ok(time<25000);
     for(let i=1;i<performed.length;i++)assert.ok(performed[i].at-performed[i-1].at>=125);
    }
   }
   assert.equal(sentById.size,size);
   assert.equal(calls,size);
   measurements.push({size,variant:version===baseline?'baseline':'candidate',runs,sentPerFullRun:bodies[0],
    wallDurationMs:duration,maxDurationMs:maxDuration,postgrestCalls:dbCalls,
    modeledDrainSeconds:(runs-1)*intervals+durations.at(-1)/1000});
  }
  return measurements;
 });
 for(const line of cases)console.log(JSON.stringify(line));
});

test('measure first-attempt receipt acceptance under matched mocked latency',async()=>{
 const metrics=await withClock(async()=>{
  const results=[];
  for(const version of baseline?[baseline,worker]:[worker]){
   const started=Date.now();
   const receipt={...row('latency-receipt'),template_id:'payment_confirmation'};
   const t=await run([receipt],{worker:version,urgent:version===worker,
    intercept:async url=>{await new Promise(resolve=>setTimeout(resolve,url.hostname==='api.resend.com'?110:85));}});
   assert.equal(t.results[0].sent,1);
   results.push({variant:version===baseline?'baseline':'urgent',acceptanceMs:sends(t)[0].at-started+110,
    durationMs:Date.now()-started,postgrestCalls:t.calls.length-1});
  }
  return results;
 });
 console.log(JSON.stringify({receipt:metrics}));
});
