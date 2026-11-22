import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import ts from 'typescript';

test('real session, conversation and wallet handlers ignore critical scores and monitoring outage, preserving admin restrictions', async t => {
  const require = createRequire(import.meta.url);
  const oldLoad=Module._load, oldResolve=Module._resolveFilename, oldTs=require.extensions['.ts'], oldFetch=global.fetch, oldEnv={...process.env};
  const user='22222222-2222-4222-8222-222222222222';
  let score=0, outage=false, restricted=false, fraudRequests=0, minted=0, replay=false;
  let observed;
  Module._resolveFilename=function(specifier,...args){return oldResolve.call(this,specifier.startsWith('@/')?path.resolve('src',specifier.slice(2))+'.ts':specifier,...args);};
  Module._load=function(specifier,...args){
    if(specifier==='server-only')return {};
    if(specifier==='@google/genai')return { GoogleGenAI: class { models={generateContentStream:async()=> (async function*(){yield {text:'Four.'};})()}; } };
    return oldLoad.call(this,specifier,...args);
  };
  require.extensions['.ts']=(mod,filename)=>mod._compile(ts.transpileModule(readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,filename);
  Object.assign(process.env,{SUPABASE_URL:'http://fraud-fixture.test',NEXT_PUBLIC_SUPABASE_URL:'http://fraud-fixture.test',SUPABASE_SERVICE_ROLE_KEY:'fixture-service',NEXT_PUBLIC_SUPABASE_ANON_KEY:'fixture-anon',GEMINI_API_KEY:'fixture-model'});
  global.fetch=async(input,init)=>{
    const url=new URL(String(input)), name=url.pathname.split('/').at(-1);
    if(/fraud|risk/.test(url.pathname)){
      fraudRequests++; observed=JSON.parse(init.body); if(outage)throw new Error('Monitoring offline');
      return Response.json({score,severity:'critical'});
    }
    if(url.pathname==='/auth/v1/user')return Response.json({id:user,email:'user@example.invalid',email_confirmed_at:'2026-01-01T00:00:00Z',created_at:'2026-01-01T00:00:00Z'});
    if(name==='platform_wallet_is_treasury')return Response.json(false);
    if(name==='admin_user_is_restricted')return Response.json(restricted);
    if(name==='admin_platform_settings')return Response.json([{setting_value:{enabled:false}}]);
    if(name==='reserve_eligible_chat_request')return Response.json(replay ? {state:'completed'} : {state:'reserved',claimed:true});
    if(name==='complete_eligible_chat_reward'){minted++;return Response.json(1);}
    if(name==='get_authoritative_chat_entitlements')return Response.json({dailyChatLimit:10,remainingChatsToday:10});
    if(name==='diamond_wallets')return Response.json([{available_diamonds:'900',reserved_diamonds:'100'}]);
    if(['admin_chat_quota_resets','chat_reward_ledger','chat_reward_requests','admin_reward_adjustments','referral_reward_ledger','user_subscriptions'].includes(name))return Response.json([]);
    if(['chat_conversations','chat_messages'].includes(name))return new Response(null,{status:204});
    throw new Error(`Unexpected upstream request: ${url.pathname}`);
  };
  const oldInfo=console.info; console.info=()=>{};
  t.after(()=>{Module._load=oldLoad;Module._resolveFilename=oldResolve;require.extensions['.ts']=oldTs;global.fetch=oldFetch;process.env=oldEnv;console.info=oldInfo;});
  const {getVerifiedSession}=require('../src/lib/admin/auth.ts');
  const chat=require('../src/app/api/chat/route.ts'), wallet=require('../src/app/api/diamonds/route.ts');
  const request=(pathname,body)=>new Request(`http://localhost${pathname}`,{headers:{Authorization:'Bearer fixture-user-token','Content-Type':'application/json'},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  let baseline;
  for(const scenario of ['baseline','critical','outage']){
    score=scenario==='baseline'?0:100;outage=scenario==='outage';
    const session=await getVerifiedSession(request('/api/chat'));assert.equal(session.userId,user);
    assert.equal((await chat.GET(request('/api/chat'))).status,200);
    const now=new Date().toISOString();
    const response=await chat.POST(request('/api/chat',{conversationId:randomUUID(),chatRequestId:randomUUID(),assistantMessageId:randomUUID(),utcDate:now.slice(0,10),conversationTitle:'Arithmetic',conversationCreatedAt:now,userMessageCreatedAt:now,messages:[{role:'user',content:'What is two plus two?'}]}));
    assert.equal(response.status,200);assert.match(await response.text(),/"diamondsCredited":1/);
    const balance=await wallet.GET(request('/api/diamonds'));assert.equal(balance.status,200);
    const value=await balance.json();if(!baseline)baseline=value;else assert.deepEqual(value,baseline);
  }
  assert.equal(minted,3);assert.equal(fraudRequests,0,'legitimate requests must not depend on monitoring, even when it is healthy');
  process.env.FRAUD_MONITORING_ENABLED='true';
  replay=true;
  const at=new Date().toISOString(), chatRequestId=randomUUID(), conversationId=randomUUID();
  const attempt=await chat.POST(request('/api/chat',{conversationId,chatRequestId,assistantMessageId:randomUUID(),utcDate:at.slice(0,10),conversationTitle:'Arithmetic',conversationCreatedAt:at,userMessageCreatedAt:at,messages:[{role:'user',content:'Private replay input'}]}));
  assert.equal(attempt.status,409);
  assert.equal((await attempt.json()).code,'CHAT_ALREADY_REWARDED');
  assert.deepEqual(observed,{p_user_id:user,p_type:'reward_replay',p_reference:chatRequestId,p_context:{conversationId}});
  assert.equal(minted,3);
  restricted=true;
  const response=await chat.POST(request('/api/chat',{}));
  assert.equal(response.status,403);assert.equal((await response.json()).code,'ACCOUNT_RESTRICTED');
});
