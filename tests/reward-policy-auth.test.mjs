import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const originalResolve = Module._resolveFilename, originalLoad = Module._load, originalTs = require.extensions['.ts'];
Module._resolveFilename = function(name,...args) {
  return originalResolve.call(this,name.startsWith('@/') ? path.join(root,'src',name.slice(2))+'.ts' : name,...args);
};
Module._load = function(name,...args) { return name==='server-only' ? {} : originalLoad.call(this,name,...args); };
require.extensions['.ts'] = (module,filename) => module._compile(ts.transpileModule(readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);
const route = require('../src/app/api/admin/plans/route.ts');
Module._resolveFilename=originalResolve;Module._load=originalLoad;
if(originalTs)require.extensions['.ts']=originalTs;else delete require.extensions['.ts'];
const user='11111111-1111-4111-8111-111111111111';
const jwt = (aal='aal2',exp=Math.floor(Date.now()/1000)+3600) => `e30.${Buffer.from(JSON.stringify({sub:user,role:'authenticated',aal,exp})).toString('base64url')}.fixture-signature`;
const policies=[['free',7,7,210],['starter',9,9,270],['basic',11,22,660],['pro',29,86,2580],['business',78,310,9300],['elite',132,660,19800]].map(([planId,dailyChatSlots,dailyDiamondBudget,thirtyDayDiamondCap])=>({planId,dailyChatSlots,dailyDiamondBudget,thirtyDayDiamondCap}));
const date=new Date(Date.now()+10*86400000).toISOString().slice(0,10);
const operations=[
 {policies,effectiveDate:date,expectedVersions:Object.fromEntries(policies.map((p,i)=>[p.planId,String(i+1)])),requestId:user,confirmed:true,reason:'Reviewed economics'},
 {cancelScheduleId:user,confirmed:true,reason:'Reviewed cancellation'},
 {activationAt:date,confirmed:true,reason:'Reviewed activation'},
 {planId:'basic',priceUsdc:5,dailyChatLimit:16,diamondsPerChat:2,monthlyCap:960,reason:'Reviewed price update'},
];

test('all economic mutations require verified Super Admin MFA and forward the actual bearer to PostgreSQL', async t => {
 const oldFetch=globalThis.fetch, previous={...process.env};
 t.after(()=>{globalThis.fetch=oldFetch;process.env=previous;});
 process.env.SUPABASE_URL='https://fixture.supabase.co';process.env.NEXT_PUBLIC_SUPABASE_URL='https://fixture.supabase.co';
 process.env.SUPABASE_SERVICE_ROLE_KEY='fixture-service';process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY='fixture-public';
 process.env.AI_EARN_ADMIN_EMAIL='admin@example.test';
 let role='super_admin',rejectToken=false; const writes=[];
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input));
    if (url.pathname === '/rest/v1/rpc/platform_wallet_is_treasury') return Response.json(false);
  if(url.pathname==='/auth/v1/user')return rejectToken ? Response.json({code:'bad_jwt'},{status:401}) : Response.json({id:user,email:'admin@example.test',email_confirmed_at:'2026-01-01T00:00:00Z'});
  if(url.pathname==='/rest/v1/admin_staff_roles')return Response.json(role ? [{role}] : []);
  if(url.pathname==='/rest/v1/rpc/admin_user_is_restricted')return Response.json(false);
  if(url.pathname.startsWith('/rest/v1/rpc/admin_')){writes.push({path:url.pathname,headers:new Headers(init.headers),body:JSON.parse(init.body)});return Response.json(1);}
  throw new Error(`Unexpected test request ${url.pathname}`);
 };
 const request=(body,token)=>new Request('https://fixture.test/api/admin/plans',{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});
 for(const body of operations){
  for(const token of [null,jwt('aal1'),jwt(null),jwt('aal2',null),jwt('aal2',1),'not-a-jwt']){
   writes.length=0;const response=await route.POST(request({...body,aal2:true,mfaVerified:true},token));
   assert.equal(response.status,403);assert.equal(writes.length,0);
  }
  for(const staff of ['moderator',null]){role=staff;writes.length=0;assert.equal((await route.POST(request(body,jwt()))).status,403);assert.equal(writes.length,0);}
  role='super_admin';rejectToken=true;writes.length=0;
  assert.equal((await route.POST(request(body,jwt()))).status,403);assert.equal(writes.length,0);rejectToken=false;
  const token=jwt();writes.length=0;
  assert.equal((await route.POST(request({...body,actor:'forged-actor'},token))).status,200);
  assert.equal(writes.length,1);assert.equal(writes[0].headers.get('authorization'),`Bearer ${token}`);
  assert.equal(writes[0].body.p_actor,user);
 }
});
