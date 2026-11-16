import assert from 'node:assert/strict';
import test from 'node:test';
import Module, {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
const require=createRequire(import.meta.url);
const filename=path.resolve('supabase/functions/send-emails/index.ts');
let handler;
const env={EMAIL_CRON_SECRET:'s'.repeat(64),SUPABASE_URL:'https://fixture.supabase.test',SUPABASE_SERVICE_ROLE_KEY:'fixture-only',RESEND_API_KEY:'fixture-only',RESEND_FROM_EMAIL:'test@example.test',NEXT_PUBLIC_APP_URL:'https://app.example.test'};
globalThis.Deno={env:{get:key=>env[key]},serve:fn=>{handler=fn;}};
const module=new Module(filename);module.filename=filename;module.paths=Module._nodeModulePaths(path.dirname(filename));
module._compile(ts.transpileModule(readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);
const row=(id)=>({id,recipient_email:`${id}@example.test`,user_id:'fixture-user',template_id:'notice',template_version:1,attempts:1,locked_at:new Date().toISOString(),variables:{}});
const template={category:'transactional',allowed_variables:['dashboard_url'],subject:'Service notice',html_body:'<a href="{{dashboard_url}}">Open</a>',text_body:'Open {{dashboard_url}}'};
async function run(rows=[],options={}){
 const original={fetch:globalThis.fetch,log:console.log,error:console.error};const calls=[],logs=[];
 const queue=options.sharedQueue??[...rows];
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input));const body=init.body?JSON.parse(init.body):null;calls.push({path:url.pathname,query:url.search,body,headers:init.headers});
  assert.ok(init.signal,'every worker I/O has a deadline');
  if(options.intercept){const result=await options.intercept(url,init,body);if(result)return result;}
  if(url.hostname==='api.resend.com')return Response.json({id:'provider-'+body.to[0]});
  if(url.pathname.endsWith('/sync_email_campaign_statuses'))return Response.json(null);
  if(url.pathname.endsWith('/claim_email_outbox'))return Response.json(queue.splice(0,25));
  if(url.pathname.endsWith('/email_template_versions'))return Response.json([{snapshot:options.template??template}]);
  if(url.pathname.endsWith('/is_email_recipient_eligible'))return Response.json(options.eligible!==false);
  if(url.pathname.endsWith('/email_campaigns'))return Response.json([{status:options.campaignStatus??'queued'}]);
  if(init.method==='PATCH'||url.pathname.endsWith('/email_delivery_logs'))return new Response(null,{status:204});
  throw Error('Unexpected fixture path '+url.pathname);
 };
 console.log=(m)=>logs.push(m);console.error=(m)=>logs.push(m);
 try{
  const request=()=>new Request('https://worker.example.test',{method:'POST',headers:{authorization:'Bearer '+env.EMAIL_CRON_SECRET}});
  const responses=options.concurrent?await Promise.all([handler(request()),handler(request())]):[await handler(request())];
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
 const t=await run([],{intercept:async u=>u.pathname.endsWith('/claim_email_outbox')?Response.json({message:'private db'},{status:503}):undefined});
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
 try{const t=await run([row('first'),row('later')],{intercept:async u=>{if(u.hostname==='api.resend.com')offset=14000;}});assert.equal(t.results[0].deferred,1);assert.equal(sends(t).length,1);assert.equal(patches(t).find(c=>c.body.status==='queued').body.attempts,0);}finally{Date.now=originalNow;}
});
