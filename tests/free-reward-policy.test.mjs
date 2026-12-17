import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as policy from '../src/lib/plans/reward-policy.ts';
import { buildRewardSchedule } from '../src/lib/subscriptions/reward-allocation.ts';

const values = [
  ['free',10,10,300], ['starter',9,9,270], ['basic',11,22,660],
  ['pro',29,86,2580], ['business',78,310,9300], ['elite',132,660,19800],
].map(([planId,dailyChatSlots,dailyDiamondBudget,thirtyDayDiamondCap]) => ({ planId,dailyChatSlots,dailyDiamondBudget,thirtyDayDiamondCap }));

test('UTC date validation rejects rollover dates, local times, past dates and insufficient lead time', () => {
  const now = Date.parse('2028-02-27T17:30:00Z');
  assert.equal(policy.policyDateToUtc('2028-02-29', now), '2028-02-29T00:00:00.000Z');
  for (const date of ['2028-02-28','2028-02-30','2028-02-29T00:00','2028-02-29T00:00+01:00','2027-12-31','not-a-date']) {
    assert.equal(policy.policyDateToUtc(date, now), null, date);
  }
  const original = process.env.TZ;
  try {
    for (const timezone of ['Africa/Lagos','Pacific/Honolulu','Pacific/Auckland']) {
      process.env.TZ = timezone;
      assert.equal(policy.policyDateToUtc('2028-02-29', now), '2028-02-29T00:00:00.000Z');
    }
  } finally { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; }
});

test('policy selection changes exactly at midnight and excludes cancelled versions', () => {
  const rows = [
    { id:1,plan_id:'free',daily_chat_slots:10,daily_diamond_budget:10,thirty_day_diamond_cap:300,effective_at:'2026-01-01T00:00:00Z' },
    { id:2,plan_id:'free',daily_chat_slots:7,daily_diamond_budget:7,thirty_day_diamond_cap:210,effective_at:'2026-12-01T00:00:00Z' },
    { id:3,plan_id:'free',daily_chat_slots:1,daily_diamond_budget:1,thirty_day_diamond_cap:30,effective_at:'2026-12-02T00:00:00Z',lifecycle:'cancelled' },
  ];
  const before = policy.selectRewardPolicies(rows, Date.parse('2026-11-30T23:59:59.999Z'), '9999-12-31T00:00:00Z');
  assert.equal(before.current.get('free').daily_chat_slots, 10);
  assert.equal(before.scheduled.get('free').daily_chat_slots, 7);
  const after = policy.selectRewardPolicies(rows, Date.parse('2026-12-03T00:00:00Z'), '9999-12-31T00:00:00Z');
  assert.equal(after.current.get('free').daily_chat_slots, 7);
  assert.equal(after.upcomingAt, null);
});

test('every tier loses exactly one shared Free reduction and paid allocation remains interleaved', () => {
  const oldFree = values[0], newFree = { ...oldFree,dailyChatSlots:7,dailyDiamondBudget:7,thirtyDayDiamondCap:210 };
  assert.equal(policy.validRewardPolicyDrafts([newFree,...values.slice(1)]), true);
  for (const paid of [[], ...values.slice(1).map(row => [row]), values.slice(1,4)]) {
    const before = policy.combinedRewardImpact(paid, oldFree), after = policy.combinedRewardImpact(paid,newFree);
    assert.equal(before.chats-after.chats,3); assert.equal(before.diamonds-after.diamonds,3); assert.equal(before.thirtyDayCap-after.thirtyDayCap,90);
  }
  const schedule = buildRewardSchedule([newFree,...values.slice(1,4)].map(row => ({ key:row.planId,kind:row.planId==='free'?'free':'paid',dailyChatSlots:row.dailyChatSlots,dailyDiamondBudget:row.dailyDiamondBudget,monthlyRemaining:row.thirtyDayDiamondCap })));
  assert.equal(schedule.length,56); assert.equal(schedule.reduce((sum,row)=>sum+row.diamonds,0),124);
  assert.equal(schedule.filter(row=>row.kind==='free').length,7);
  assert.ok(schedule.slice(0,7).some(row=>row.kind==='paid'));
  assert.ok(schedule.slice(0,7).some(row=>row.kind==='free'));
});

test('malformed, duplicate, fractional, zero, overflow and inconsistent reward configurations are rejected', () => {
  for (const changed of [
    {dailyChatSlots:0}, {dailyDiamondBudget:0}, {dailyChatSlots:1.5}, {dailyDiamondBudget:1000001},
    {dailyChatSlots:11}, {thirtyDayDiamondCap:210}, {planId:'basic'},
  ]) assert.equal(policy.validRewardPolicyDrafts([{...values[0],...changed},...values.slice(1)]),false);
});

const require = createRequire(import.meta.url);
const calls = [];
let context = null, rpcError = null;
const originalLoad = Module._load, originalTs = require.extensions['.ts'];
Module._load = function(name,...args) {
  if(name==='@/lib/plans/reward-policy') return policy;
  if(name==='@/lib/admin/auth') return {
    getManagementContext: async()=>context, isSuperAdmin: value=>value?.role==='super_admin', noStoreHeaders:()=>({}),
    adminSessionRpc: async(context,name,args)=>{calls.push({name,args,bearer:context.bearer});if(rpcError)throw rpcError;return {effectiveAt:args.p_effective_at};},
    adminDb: async()=>[], adminRpc: async(name,args)=>{calls.push({name,args});if(rpcError)throw rpcError;return {effectiveAt:args.p_effective_at};},
  };
  return originalLoad.call(this,name,...args);
};
require.extensions['.ts']=(module,filename)=>module._compile(ts.transpileModule(readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);
const route=require('../src/app/api/admin/plans/route.ts');
Module._load=originalLoad;
if(originalTs)require.extensions['.ts']=originalTs;else delete require.extensions['.ts'];
const request=body=>new Request('https://aiearn.chat/api/admin/plans',{method:'POST',body:JSON.stringify(body)});
const future = new Date(Date.now()+10*86400000).toISOString().slice(0,10);
const body={policies:values,effectiveDate:future,expectedVersions:Object.fromEntries(values.map((row,index)=>[row.planId,String(index+1)])),requestId:'11111111-1111-4111-8111-111111111111',reason:'Reviewed economics',confirmed:true};

test('admin API requires authorization, explicit confirmation and complete validated publication input', async()=>{
  for (const role of [null,'moderator']) {
    context=role?{role,userId:'admin'}:null;calls.length=0;
    assert.equal((await route.POST(request(body))).status,403);assert.equal(calls.length,0);
  }
  context={role:'super_admin',userId:'verified-admin',aal2:true,bearer:'verified-session'};
  for (const invalid of [{confirmed:false},{effectiveDate:'yesterday'},{requestId:'invalid'},{expectedVersions:{}},{policies:[values[0]]}]) {
    calls.length=0;assert.equal((await route.POST(request({...body,...invalid}))).status,400);assert.equal(calls.length,0);
  }
  calls.length=0;
  assert.equal((await route.POST(request({planId:'free',priceUsdc:0,dailyChatLimit:7,diamondsPerChat:1,monthlyCap:210,reason:'Bypass attempt'}))).status,400);
  assert.equal(calls.length,0);
  assert.equal((await route.POST(request({...body,actor:'forged-admin'}))).status,200);
  assert.equal(calls[0].args.p_actor,'verified-admin');
  assert.equal(calls[0].args.p_effective_at,`${future}T00:00:00.000Z`);
  assert.deepEqual(calls[0].args.p_expected_versions,body.expectedVersions);
  rpcError=new Error('Stale reward policy; refresh and review again');
  const stale=await route.POST(request(body));assert.equal(stale.status,400);assert.match((await stale.json()).message,/Stale reward policy/);
  rpcError=null;
});

test('existing hourly maintenance authenticates requests and reports audit failures for safe retry', async () => {
  let handler;
  const runtime = { env: { get: key => ({ SUPABASE_URL:'https://fixture.supabase.co', SUPABASE_SERVICE_ROLE_KEY:'fixture-service-key', EMAIL_CRON_SECRET:'fixture-cron-secret' })[key] }, serve: callback => { handler=callback; } };
  const javascript = ts.transpileModule(readFileSync(new URL('../supabase/functions/expire-subscriptions/index.ts',import.meta.url),'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('require','Deno','exports',javascript)(()=>({verifySchedulerRequest:async(request,secret)=>request.headers.get('authorization')===`Bearer ${secret}`}),runtime,{});
  const oldFetch=globalThis.fetch;const requests=[];let auditFails=true;
  globalThis.fetch=async(url)=>{requests.push(String(url));return String(url).endsWith('record_reward_policy_activations') && auditFails ? new Response('{}',{status:503}) : Response.json(2);};
  try {
    assert.equal((await handler(new Request('https://edge.test',{method:'POST'}))).status,401);
    assert.equal(requests.length,0);
    const request=()=>new Request('https://edge.test',{method:'POST',headers:{authorization:'Bearer fixture-cron-secret'}});
    const failed=await handler(request());assert.equal(failed.status,503);assert.equal((await failed.json()).error,'REWARD_POLICY_AUDIT_RETRY_REQUIRED');
    auditFails=false;assert.equal((await handler(request())).status,200);
    assert.deepEqual(requests.map(url=>url.split('/').at(-1)),[
      'expire_due_subscriptions','record_reward_policy_activations',
      'expire_due_subscriptions','record_reward_policy_activations','cleanup_chat_reliability_events',
    ]);
  } finally { globalThis.fetch=oldFetch; }
});
