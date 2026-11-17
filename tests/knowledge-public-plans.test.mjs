import test from 'node:test';
import assert from 'node:assert/strict';
import Module, {createRequire} from 'node:module';
import path from 'node:path';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const require=createRequire(import.meta.url);
test('reused public plan projection preserves active policy totals and propagates the knowledge deadline',async t=>{
 const resolve=Module._resolveFilename,load=Module._load,loader=require.extensions['.ts'];
 const ids=['free','starter','basic','pro','business','elite'];
 const calls=[];let fail=false, livePrice=5, liveBudget=20;
 Module._resolveFilename=function(s,...args){return resolve.call(this,s.startsWith('@/')?path.resolve('src',s.slice(2))+'.ts':s,...args);};
 Module._load=function(s,...args){
  if(s==='@/lib/admin/auth')return {adminDbConfig:()=>({configured:true}),adminDb:async (url,init)=>{
   calls.push({url,signal:init.signal}); if(fail)throw new DOMException('Aborted','AbortError');
   if(url.startsWith('membership_plans?'))return ids.map(id=>({id,name:id,price_usdc:id==='free'?0:livePrice,daily_chat_limit:99,diamonds_per_chat:2,monthly_diamond_cap:5000,enabled:true,referral_limit:5}));
   if(url.startsWith('withdrawal_settings?'))return [{diamonds_per_usdc:100}];
   if(url.startsWith('subscription_promotions?'))return [];
   if(url==='rpc/reward_policy_public_state')return {serverTime:'2026-11-16T00:00:00Z',activationAt:'2026-01-01T00:00:00Z',sentinel:'9999-12-31T00:00:00Z',policies:ids.map((id,index)=>({id:index,plan_id:id,daily_chat_slots:id==='free'?10:5,daily_diamond_budget:id==='free'?10:liveBudget,thirty_day_diamond_cap:id==='free'?300:600,effective_at:'2026-01-01T00:00:00Z'}))};
   throw new Error(url);
  }};
  return load.call(this,s,...args);
 };
 require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
 t.after(()=>{Module._resolveFilename=resolve;Module._load=load;require.extensions['.ts']=loader;});
 const {GET}=require('../src/app/api/plans/route.ts');
 const controller=new AbortController();const request=new Request('http://local.test/api/plans',{signal:controller.signal});
 const response=await GET(request);assert.equal(response.status,200);
 const data=await response.json();assert.equal(data.plans.length,6);
 assert.equal(data.plans[0].maxChatsPerUtcDay,10);assert.equal(data.plans[0].totalDiamondsPerUtcDay,10);
 for(const plan of data.plans.slice(1)){assert.equal(plan.maxChatsPerUtcDay,15);assert.equal(plan.totalDiamondsPerUtcDay,30);assert.equal(plan.monthlyDiamondCap,900);assert.equal(plan.dailyDiamondBudget,20);}
 assert.equal(calls.length,4);assert.ok(calls.every(c=>c.signal===request.signal));
 livePrice=7;liveBudget=24;
 const changed=await (await GET()).json();assert.equal(changed.plans[1].monthlyPriceUsdc,7);assert.equal(changed.plans[1].totalDiamondsPerUtcDay,34);
 calls.length=0;await GET();assert.ok(calls.every(c=>c.signal===undefined));
 fail=true;controller.abort();assert.equal((await GET(request)).status,503);
});
