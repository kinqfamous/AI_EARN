import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import scheduled from '../netlify/functions/diamond-flip-scheduled.mjs';
const require=createRequire(import.meta.url);
let user=null,context=null,failSettlement=false,failTerms=false,rejectTermsVersion=false,denyTerms=false,flipRows=[];
const calls=[];
const rpc=async(name,args)=>{
 if(name!=='diamond_flip_budget')calls.push({name,args});
 if(name==='diamond_flip_accept_terms'&&failTerms)throw Object.assign(new Error('private database detail'),{databaseCode:'42501',status:403});
 if(name==='diamond_flip_accept_terms'&&rejectTermsVersion)throw new Error('Current Diamond Flip terms required');
 if(denyTerms&&['diamond_flip_prepare','diamond_flip_accept','diamond_flip_liquidity'].includes(name))throw new Error('Current Diamond Flip terms required');
 if(name==='diamond_flip_recover_round'){
  if(failSettlement)throw Object.assign(new Error('synthetic failure'),{databaseCode:'42501',status:403});
  const row=flipRows.find(f=>f.id===args.p_id);
  if(!row)return {status:'not_found'};
  return {status:row.status,...(row.status==='completed'?{flip:{...row,feeBps:row.fee_bps}}:{})};
 }
 if(name==='diamond_flip_accept')return args.p_id;
 if(name==='diamond_flip_snapshot')return {state:'paused',traderFeeBps:1000,claimFeeBps:1000};
 return {ok:true};
};
const originalLoad=Module._load, originalLoader=require.extensions['.ts'];
Module._load=function(name,...args){
 if(name==='@/lib/public-api')return {requireUser:async()=>user};
 if(name==='@/lib/admin/auth')return {adminRpc:rpc,adminDb:async(path)=>{calls.push({name:'adminDb',path});return flipRows;},noStoreHeaders:()=>({'Cache-Control':'no-store'}),getManagementContext:async()=>context,isSuperAdmin:c=>c?.role==='super_admin'};
 if(name==='@/lib/diamond-flip/server')return require('../src/lib/diamond-flip/server.ts');
 if(name==='@/lib/security/request-origin')return require('../src/lib/security/request-origin.ts');
 if(name==='@/lib/earn-more/server')return {uuidPattern:/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i};
 if(name==='@/lib/diamond-flip/dates')return require('../src/lib/diamond-flip/dates.ts');
 if(name==='server-only')return {};
 return originalLoad.call(this,name,...args);
};
require.extensions['.ts']=(module,filename)=>module._compile(ts.transpileModule(readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);
const route=require('../src/app/api/diamond-flip/route.ts');
const admin=require('../src/app/api/admin/diamond-flip/route.ts');
const server=require('../src/lib/diamond-flip/server.ts');
const request=(body,origin)=>new Request('https://app.test/api/diamond-flip',{method:'POST',headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},body:JSON.stringify(body)});
const id='12345678-1234-4123-8123-123456789abc';

test('financial API returns accepted results promptly and preserves idempotent recovery after settlement failures',async(t)=>{
 const oldWarn=console.warn,oldInfo=console.info;console.warn=()=>{};console.info=()=>{};t.after(()=>{console.warn=oldWarn;console.info=oldInfo;});
 calls.length=0;user=null;
 assert.equal((await route.POST(request({action:'prepare'}))).status,401);
 assert.equal(calls.length,0);
 user='11111111-1111-4111-8111-111111111111';
 assert.equal((await route.POST(request({action:'prepare'},'https://evil.test'))).status,403);
 assert.equal((await route.POST(request({action:'flip',id,wager:10,choice:'heads',clientSeed:'11'.repeat(32)}))).status,400);
 assert.equal(calls.length,0);
 const payload={action:'flip',id,wager:'10',feeBps:1000,choice:'heads',clientSeed:'11'.repeat(32),userId:'spoofed-user',payout:'9999',outcome:'heads'};
 failSettlement=true;
 const accepted=await route.POST(request(payload));assert.equal(accepted.status,202);
 const pending=await accepted.json();assert.equal(pending.pending,true);assert.equal(pending.status,'accepted');assert.equal(pending.id,id);
 assert.equal(calls[0].args.p_user,user);assert.equal(calls[0].args.p_wager,'10');assert.equal(calls[0].args.p_expected_fee_bps,1000);
 assert.equal('p_payout' in calls[0].args,false);assert.equal('p_outcome' in calls[0].args,false);
 assert.deepEqual(calls[1],{name:'diamond_flip_recover_round',args:{p_user:user,p_id:id}});
 failSettlement=false;
 flipRows=[{id,status:'completed',choice:'heads',outcome:'tails',wager:'10',fee:'1',payout:'0',fee_bps:1000,protocol_version:'diamond-flip:v1',accepted_receipt:null,commitment:'a'.repeat(64),seed_reveal:'b'.repeat(64),client_seed:'c'.repeat(64),created_at:'2026-01-01T00:00:00Z'}];
 calls.length=0;
 const recovered=await route.POST(request({action:'recover',id,userId:'spoofed-user',wager:'9999'}));
 assert.equal(recovered.status,200);
 assert.equal((await recovered.json()).flip.outcome,'tails');
 assert.deepEqual(calls,[{name:'diamond_flip_recover_round',args:{p_user:user,p_id:id}}]);
 const settled=await route.POST(request(payload));assert.equal(settled.status,200);
 const result=await settled.json();assert.equal(result.pending,false);assert.equal(result.id,id);
 assert.equal(result.status,'completed');assert.equal(result.flip.id,id);assert.equal(result.flip.outcome,'tails');
 assert.equal(calls.some(call=>call.name==='adminDb'&&new RegExp(`id=eq\\.${id}`).test(call.path)),false);
 // Read access, claims and withdrawal requests do not depend on the deployment enable flag.
 process.env.DIAMOND_FLIP_ENABLED='false';
 assert.equal((await route.GET(new Request('https://app.test/api/diamond-flip'))).status,200);
 assert.equal((await route.POST(request({action:'withdraw',key:id,amount:'10',auto:true}))).status,200);
 assert.equal(calls.at(-1).args.p_allow,false);
});

test('exact wager status is authenticated, owner-filtered, read-only, and returns completed results',async()=>{
 user=null;flipRows=[];
 assert.equal((await route.GET(new Request(`https://app.test/api/diamond-flip?flipId=${id}`))).status,401);
 user='11111111-1111-4111-8111-111111111111';
 assert.equal((await route.GET(new Request('https://app.test/api/diamond-flip?flipId=invalid'))).status,400);
 let response=await route.GET(new Request(`https://app.test/api/diamond-flip?flipId=${id}`));
 assert.deepEqual(await response.json(),{status:'not_found'});
 assert.match(calls.at(-1).path,/user_id=eq\.11111111-1111-4111-8111-111111111111/);
 flipRows=[{id,status:'accepted'}];calls.length=0;
 response=await route.GET(new Request(`https://app.test/api/diamond-flip?flipId=${id}`));
 assert.equal((await response.json()).status,'accepted');
 assert.equal(calls.some(call=>call.name==='diamond_flip_finalize'&&call.args.p_id===id),false);
 flipRows=[{id,status:'completed',choice:'heads',outcome:'heads',wager:'10',fee:'1',payout:'18',commitment:'a'.repeat(64),seed_reveal:'b'.repeat(64),client_seed:'c'.repeat(64),created_at:'2026-01-01T00:00:00Z'}];
 response=await route.GET(new Request(`https://app.test/api/diamond-flip?flipId=${id}`));
 const recovered=await response.json();assert.equal(recovered.status,'completed');assert.equal(recovered.flip.id,id);assert.equal(recovered.flip.payout,'18');
});

test('settlement diagnostics correlate by wager, sanitize failures, and cannot interrupt the response',async()=>{
 user='11111111-1111-4111-8111-111111111111';flipRows=[];calls.length=0;failSettlement=true;
 const originalWarn=console.warn, originalInfo=console.info;const diagnostics=[];
 console.warn=(...args)=>diagnostics.push(args);console.info=(...args)=>diagnostics.push(args);
 try {
  const pending=await route.POST(request({action:'flip',id,wager:'10',feeBps:1000,choice:'heads',clientSeed:'11'.repeat(32)}));
  assert.equal(pending.status,202);
  const [label,event]=diagnostics.find(([name,value])=>name==='[diamond-flip-settlement]'&&value.event==='wager_post');
  assert.equal(label,'[diamond-flip-settlement]');
  assert.equal(event.wagerCorrelationId,id);
  assert.equal(event.finalizeOutcome,'failed');
  assert.equal(event.finalizeError.databaseCode,'42501');
  assert.ok(Number.isFinite(event.acceptMs)&&event.acceptMs>=0);
  assert.ok(Number.isFinite(event.finalizeMs)&&event.finalizeMs>=0);
  assert.ok(Number.isFinite(event.responseBuildMs)&&event.responseBuildMs>=0);
  assert.ok(Number.isFinite(event.requestDurationMs)&&event.requestDurationMs>=0);
  assert.doesNotMatch(JSON.stringify(event),/synthetic failure|11111111-1111-4111-8111-111111111111|Bearer/);

  flipRows=[{id,status:'accepted'}];
  calls.length=0;
  const status=await route.GET(new Request(`https://app.test/api/diamond-flip?flipId=${id}`));
  assert.equal((await status.json()).status,'accepted');
  assert.equal(calls.some(call=>call.name==='diamond_flip_finalize'&&call.args.p_id===id),false);
  flipRows=[{id,status:'completed',choice:'heads',outcome:'tails',wager:'10',fee:'1',payout:'0',fee_bps:1000,protocol_version:'diamond-flip:v1',accepted_receipt:null,commitment:'a'.repeat(64),seed_reveal:'b'.repeat(64),client_seed:'c'.repeat(64),created_at:'2026-01-01T00:00:00Z'}];
  const completedStatus=await route.GET(new Request(`https://app.test/api/diamond-flip?flipId=${id}`));
  assert.equal((await completedStatus.json()).status,'completed');
  const [,statusEvent]=diagnostics.find(([name,value])=>name==='[diamond-flip-settlement]'&&value.event==='status_result');
  assert.equal(statusEvent.wagerCorrelationId,event.wagerCorrelationId);
  assert.ok(Number.isFinite(statusEvent.responseBuildMs)&&statusEvent.responseBuildMs>=0);

  // A broken logger must not change a successful financial response.
  failSettlement=false;
  flipRows=[{id,status:'completed',choice:'heads',outcome:'heads',wager:'10',fee:'1',payout:'18',fee_bps:1000,protocol_version:'diamond-flip:v1',accepted_receipt:null,commitment:'a'.repeat(64),seed_reveal:'b'.repeat(64),client_seed:'c'.repeat(64),created_at:'2026-01-01T00:00:00Z'}];
  console.info=()=>{throw new Error('logger unavailable');};console.warn=()=>{throw new Error('logger unavailable');};
  const settled=await route.POST(request({action:'flip',id,wager:'10',feeBps:1000,choice:'heads',clientSeed:'11'.repeat(32)}));
  assert.equal(settled.status,200);
  assert.equal((await settled.json()).pending,false);
 } finally {failSettlement=false;console.warn=originalWarn;console.info=originalInfo;}
});

test('direct participation cannot override a backend terms rejection with frontend acceptance flags',async()=>{
 calls.length=0;user='11111111-1111-4111-8111-111111111111';denyTerms=true;
 try {
  for(const body of [{action:'prepare'},{action:'flip',id,wager:'10',feeBps:1000,choice:'heads',clientSeed:'11'.repeat(32)},{action:'deposit',key:id,amount:'10',auto:true}]) {
   const response=await route.POST(request({...body,termsAccepted:true,userId:'forged-user'}));
   assert.equal(response.status,409);assert.equal((await response.json()).code,'TERMS_VERSION_STALE');
   assert.equal(calls.at(-1).args.p_user,user);
  }
  assert.ok(calls.every(call=>call.name!=='diamond_flip_finalize'));
 } finally {denyTerms=false;}
});

test('claims require a server quote and ignore forged gross, fee, net and owner fields',async()=>{
 calls.length=0;user='11111111-1111-4111-8111-111111111111';
 assert.equal((await route.POST(request({action:'claim',key:id,amount:'100',auto:true}))).status,400);
 assert.equal(calls.length,0);
 assert.equal((await route.POST(request({action:'claim-preview',userId:'someone-else'}))).status,200);
 assert.deepEqual(calls.at(-1),{name:'diamond_flip_claim_preview',args:{p_user:user}});
 assert.equal((await route.POST(request({action:'claim',id,userId:'someone-else',gross:'9999',feeBps:0,fee:0,net:'9999'}))).status,200);
 assert.deepEqual(calls.at(-1),{name:'diamond_flip_claim',args:{p_user:user,p_id:id}});
 const stale=server.flipFailure(new Error('Claim preview changed. Please review a fresh confirmation.'));
 assert.equal(stale.status,409);assert.equal((await stale.json()).code,'FEE_CONFIRMATION_STALE');
});

test('terms acceptance rejects untrusted origins, requires auth, and is safe to retry for the same user/version',async()=>{
 calls.length=0;user=null;const previousOrigins=process.env.TRUSTED_MUTATION_ORIGINS;process.env.TRUSTED_MUTATION_ORIGINS='https://app.test';
 try {
  const denied=await route.POST(request({action:'terms',version:'2026-11-10-v2'},'https://evil.test'));
  assert.equal(denied.status,403);assert.equal((await denied.json()).requestProcessed,false);
  assert.equal((await route.POST(request({action:'terms',version:'2026-11-10-v2'},'https://app.test'))).status,401);
  assert.equal(calls.length,0);
  user='11111111-1111-4111-8111-111111111111';
  assert.equal((await route.POST(request({action:'terms',version:'2026-11-10-v2',userId:'forged-user'},'https://app.test'))).status,200);
  assert.deepEqual(calls.at(-1),{name:'diamond_flip_accept_terms',args:{p_user:user,p_version:'2026-11-10-v2'}});
  assert.equal((await route.POST(request({action:'terms',version:'2026-11-10-v2'},'https://app.test'))).status,200);
  assert.deepEqual(calls.at(-1),{name:'diamond_flip_accept_terms',args:{p_user:user,p_version:'2026-11-10-v2'}});
  assert.ok(calls.every(call=>call.name==='diamond_flip_accept_terms'));
 } finally {if(previousOrigins===undefined)delete process.env.TRUSTED_MUTATION_ORIGINS;else process.env.TRUSTED_MUTATION_ORIGINS=previousOrigins;}
});

test('terms acceptance reports stale versions and database errors without claiming success',async()=>{
 calls.length=0;user='11111111-1111-4111-8111-111111111111';const previousOrigins=process.env.TRUSTED_MUTATION_ORIGINS;const previousError=console.error;let diagnostic;process.env.TRUSTED_MUTATION_ORIGINS='https://app.test';console.error=(...args)=>{diagnostic=args;};
 try {
  rejectTermsVersion=true;
  const stale=await route.POST(request({action:'terms',version:'old-version'},'https://app.test'));
  assert.equal(stale.status,409);assert.equal((await stale.json()).message,'These terms are no longer current. Please review and accept the latest version.');
  rejectTermsVersion=false;failTerms=true;
  const failure=await route.POST(request({action:'terms',version:'2026-11-10-v2'},'https://app.test'));
  assert.equal(failure.status,503);const body=await failure.json();assert.equal(body.code,'DIAMOND_FLIP_PERMISSION_DENIED');assert.ok(body.diagnosticId);
  assert.doesNotMatch(JSON.stringify(body)+JSON.stringify(diagnostic),/private database detail/);
  assert.equal(calls.length,2);
 } finally {rejectTermsVersion=false;failTerms=false;console.error=previousError;if(previousOrigins===undefined)delete process.env.TRUSTED_MUTATION_ORIGINS;else process.env.TRUSTED_MUTATION_ORIGINS=previousOrigins;}
});

test('preference saves forward explicit OFF and ON for the authenticated user without defaulting away OFF',async()=>{
 calls.length=0;user='11111111-1111-4111-8111-111111111111';
 for(const auto of [false,true]) {
  assert.equal((await route.POST(request({action:'mode',key:id,amount:'0',auto,preferenceRevision:'1',userId:'forged-user'}))).status,200);
  assert.equal(calls.at(-1).name,'diamond_flip_set_preference');
  assert.equal(calls.at(-1).args.p_expected_revision,'1');
  assert.equal(calls.at(-1).args.p_user,user);
  assert.equal(calls.at(-1).args.p_auto,auto);
 }
 const before=calls.length;
 assert.equal((await route.POST(request({action:'mode',key:id,amount:'0'}))).status,400);
 assert.equal(calls.length,before);
});

test('admin launch changes enforce staff role and MFA before calling the database',async()=>{
 calls.length=0;const req=()=>request({revision:'1',values:{state:'paused'},reason:'Emergency pause test'});
 context={userId:user,role:'moderator',aal2:true};assert.equal((await admin.PATCH(req())).status,403);
 context={userId:user,role:'super_admin',aal2:false};assert.equal((await admin.PATCH(req())).status,403);
 assert.equal(calls.length,0);
 context={userId:user,role:'super_admin',aal2:true};assert.equal((await admin.PATCH(req())).status,200);
 assert.equal(calls[0].args.p_actor,user);
});

test('testing aliases and production use the same database availability state',async()=>{
 process.env.DIAMOND_FLIP_ENABLED='true';
 process.env.DIAMOND_FLIP_BUILD_CONTEXT='branch-deploy';process.env.DIAMOND_FLIP_BUILD_BRANCH='testing';
 flipRows=[{id,status:'completed',choice:'heads',outcome:'heads',wager:'10',fee:'1',payout:'18',fee_bps:1000,protocol_version:'diamond-flip:v1',commitment:'a'.repeat(64),seed_reveal:'b'.repeat(64),client_seed:'c'.repeat(64),created_at:'2026-01-01T00:00:00Z'}];
 assert.deepEqual(server.flipArgs(),{p_allow:true,p_testing:false});
 assert.equal((await route.POST(request({action:'flip',id,wager:'10',feeBps:1000,choice:'heads',clientSeed:'11'.repeat(32),testing:true,p_testing:true}))).status,200);
 assert.equal(calls.find(call=>call.name==='diamond_flip_accept').args.p_testing,false);
 process.env.DIAMOND_FLIP_BUILD_CONTEXT='production';process.env.DIAMOND_FLIP_BUILD_BRANCH='main';
 assert.deepEqual(server.flipArgs(),{p_allow:true,p_testing:false});
});

test('remediation refuses revision-free admin and preference mutations and maps conflicts without retry',async()=>{
 context={userId:user,role:'super_admin',aal2:true};calls.length=0;
 assert.equal((await admin.PATCH(request({values:{fee_bps:2000},reason:'Revisionless overwrite'}))).status,400);
 assert.equal((await route.POST(request({action:'mode',key:id,auto:false}))).status,400);
 assert.equal(calls.length,0);
 const response=server.flipFailure(new Error('Settings changed in another session. Refresh before saving.'));
 assert.equal(response.status,409);assert.equal((await response.json()).code,'REVISION_CONFLICT');
 const paused=server.flipFailure(new Error('Explicit resume required'));assert.equal(paused.status,409);
 const limited=server.flipFailure(new Error('Request budget exceeded. Please retry shortly.'));
 assert.equal(limited.status,429);assert.equal(limited.headers.get('Retry-After'),'60');
});

test('admin schema errors produce useful sanitized messages and safe diagnostics',async(t)=>{
 const originalError=console.error;let logged;console.error=(...args)=>{logged=args;};t.after(()=>console.error=originalError);
 const result=server.flipAdminFailure(Object.assign(new Error('private SQL containing credentials'),{databaseCode:'42703',status:400}),'save');
 assert.equal(result.status,503);const body=await result.json();assert.match(body.message,/current Diamond Flip migrations/i);assert.ok(body.diagnosticId);
 assert.doesNotMatch(JSON.stringify(body)+JSON.stringify(logged),/private SQL|credentials/);
});

test('scheduler processes obligations when disabled and fails visibly without exposing secrets',async(t)=>{
 const originalFetch=globalThis.fetch;t.after(()=>globalThis.fetch=originalFetch);
 process.env.SUPABASE_URL='https://isolated.test';process.env.SUPABASE_SERVICE_ROLE_KEY='synthetic-key';process.env.DIAMOND_FLIP_ENABLED='false';
 let payload;globalThis.fetch=async(_url,init)=>{payload=JSON.parse(init.body);return Response.json({processed:2,failed:0});};
 assert.equal((await scheduled()).status,200);assert.deepEqual(payload,{});
 globalThis.fetch=async()=>Response.json({processed:0,failed:1});await assert.rejects(scheduled(),/RECOVERY_REQUIRES_ATTENTION/);
 globalThis.fetch=async()=>Response.json({processed:-1,failed:0});await assert.rejects(scheduled(),/INVALID_RESULT/);
 globalThis.fetch=async()=>Response.json({message:'private financial data'},{status:500});await assert.rejects(scheduled(),{message:'DIAMOND_FLIP_TICK_FAILED_500'});
});

test.after(()=>{Module._load=originalLoad;require.extensions['.ts']=originalLoader;});
