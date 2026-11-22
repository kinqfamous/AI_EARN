import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const originalLoad = Module._load;
const originalLoader = require.extensions['.ts'];
const player = '11111111-1111-4111-8111-111111111111';
const key = '22222222-2222-4222-8222-222222222222';
const entitlement = '33333333-3333-4333-8333-333333333333';
const calls = [];
let account = player;
let context = null;
let sameOrigin = true;
let rpcError = null;
let results = {};

Module._load = function (name, ...args) {
  if (name === 'server-only') return {};
  if (name === '@/lib/diamond-spin/server') return require('../src/lib/diamond-spin/server.ts');
  if (name === '@/lib/earn-more/server') {
    return { gameUser: async () => account, uuidPattern: /^[a-f0-9-]{36}$/i };
  }
  if (name === '@/lib/security/request-origin') return { isAllowedMutationOrigin: () => sameOrigin };
  if (name === '@/lib/admin/auth') {
    return {
      getManagementContext: async () => context,
      isSuperAdmin: user => user?.role === 'super_admin',
      noStoreHeaders: () => ({ 'Cache-Control': 'no-store' }),
      adminRpc: async (name, params) => {
        calls.push({ name, params });
        if (rpcError) throw rpcError;
        return results[name] ?? { ok:true };
      },
    };
  }
  return originalLoad.call(this, name, ...args);
};
require.extensions['.ts'] = (module, path) => module._compile(ts.transpileModule(readFileSync(path,'utf8'), {
  compilerOptions: { module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022 },
}).outputText,path);

const spin = require('../src/app/api/diamond-spin/route.ts');
const stake = require('../src/app/api/stake/route.ts');
const admin = require('../src/app/api/admin/diamond-spin/route.ts');
const req = (body, path = '/api/diamond-spin') => new Request('https://aiearn.chat'+path,
  body === undefined ? undefined : { method:'POST',body:JSON.stringify(body) });

test.beforeEach(() => {
  account = player;
  context = null;
  sameOrigin = true;
  rpcError = null;
  results = {};
  calls.length = 0;
  process.env.DIAMOND_SPIN_ENABLED='true';
  process.env.STAKE_ENABLED='true';
});
test.after(() => {
  Module._load = originalLoad;
  require.extensions['.ts'] = originalLoader;
});

test('Spin admits only the server-known user and one valid wager or entitlement', async () => {
  const wager = { action:'play',key,wager:'100',userId:entitlement,grid:[1,1,1],fee:'0' };
  assert.equal((await spin.POST(req(wager))).status,200);
  assert.deepEqual(calls.pop(), {
    name:'diamond_spin_play', params:{p_user:player,p_request:key,p_wager:'100',p_entitlement:null,p_enabled:true},
  });
  for (const invalid of ['0','-10','10.5','15','1e2','0010','1000000000010',100,null]) {
    assert.equal((await spin.POST(req({...wager,wager:invalid}))).status,400);
  }
  assert.equal((await spin.POST(req({...wager,entitlement}))).status,400);
  assert.equal((await spin.POST(req({ action:'play',key,entitlement }))).status,200);
  assert.deepEqual(calls.pop(), {
    name:'diamond_spin_play',params:{p_user:player,p_request:key,p_wager:null,p_entitlement:entitlement,p_enabled:true},
  });
  assert.equal(calls.length,0);
});

test('Spin reads an authenticated result and recognizes the liquidity rejection', async () => {
  results.diamond_spin_snapshot={result:{id:key},freeSpins:1,respins:0,pendingGold:[]};
  process.env.DIAMOND_SPIN_ENABLED='false';
  const response=await spin.GET(req(undefined,`/api/diamond-spin?requestId=${key}`));
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal((await response.json()).result.id,key);
  assert.deepEqual(calls.pop().params,{p_user:player,p_request:key});
  results.diamond_spin_snapshot={result:null,freeSpins:0,respins:0,pendingGold:[]};
  assert.equal((await spin.GET(req())).status,404);
  rpcError=new Error('Not Enough Liquidity');
  const rejected=await spin.POST(req({action:'play',key,entitlement}));
  assert.equal(rejected.status,409);
  assert.equal((await rejected.json()).code,'INSUFFICIENT_LIQUIDITY');
});

test('financial routes check authentication and trusted origin before database access', async () => {
  const spinRequest={action:'play',key,wager:'100'};
  const stakeRequest={action:'deposit',key,pool:'general',amount:'10'};
  sameOrigin=false;
  assert.equal((await spin.POST(req(spinRequest))).status,403);
  assert.equal((await stake.POST(req(stakeRequest))).status,403);
  sameOrigin=true;
  account=null;
  assert.equal((await spin.POST(req(spinRequest))).status,401);
  assert.equal((await stake.POST(req(stakeRequest))).status,401);
  assert.equal(calls.length,0);
});

test('Stake sends the current user and continues to allow existing unstake finalization while deposits are paused', async () => {
  process.env.STAKE_ENABLED='false';
  assert.equal((await stake.POST(req({action:'deposit',pool:'general',key,amount:'10',userId:entitlement}))).status,200);
  assert.equal(calls[0].params.p_user,player);
  assert.equal(calls[0].params.p_allow_deposit,false);
  assert.equal((await stake.POST(req({action:'finalize',pool:'diamond_flip',key,unstake:entitlement}))).status,200);
  assert.deepEqual(calls[1],{name:'stake_finalize_flip',params:{p_user:player,p_id:entitlement}});
});

test('free spin management requires super-admin access and MFA for writes', async () => {
  const body={action:'grant',key,values:{users:[entitlement],spins:1,denomination:'50'}};
  context={userId:player,role:'moderator',aal2:true};
  assert.equal((await admin.POST(req(body))).status,403);
  assert.equal((await admin.GET(req())).status,403);
  context={userId:player,role:'super_admin',aal2:false};
  assert.equal((await admin.POST(req(body))).status,403);
  assert.equal(calls.length,0);
  context.aal2=true;
  assert.equal((await admin.POST(req(body))).status,200);
  assert.deepEqual(calls[0],{name:'diamond_spin_admin',params:{p_actor:player,p_key:key,p_action:'grant',p_values:body.values}});
});
