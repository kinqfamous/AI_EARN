import test from 'node:test';
import assert from 'node:assert/strict';
import { flipDeploymentChecks } from '../src/lib/diamond-flip/deployment.ts';

const base={DIAMOND_FLIP_ENABLED:'true',SUPABASE_URL:'https://shared.supabase.co',NEXT_PUBLIC_SUPABASE_URL:'https://shared.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'synthetic-secret',NEXT_PUBLIC_SUPABASE_ANON_KEY:'synthetic-public-key'};

test('availability diagnostics verify shared Supabase configuration without exposing values',()=>{
 const result=flipDeploymentChecks(base);
 assert.deepEqual(result,{participationEnabled:true,databaseConfigured:true,browserProjectMatchesServer:true,browserAuthConfigured:true,sharedDatabaseReady:true});
 assert.ok(Object.values(result).every(value=>typeof value==='boolean'));
 const supportedFallback={...base,SUPABASE_URL:undefined};
 assert.equal(flipDeploymentChecks(supportedFallback).sharedDatabaseReady,true);
});

test('missing keys or mismatched projects fail diagnostics closed without deployment allowlists',()=>{
 assert.equal(flipDeploymentChecks({...base,SUPABASE_SERVICE_ROLE_KEY:undefined}).sharedDatabaseReady,false);
 assert.equal(flipDeploymentChecks({...base,NEXT_PUBLIC_SUPABASE_URL:'https://different.supabase.co'}).sharedDatabaseReady,false);
 assert.equal(flipDeploymentChecks({...base,NEXT_PUBLIC_SUPABASE_ANON_KEY:undefined}).sharedDatabaseReady,false);
 assert.equal(flipDeploymentChecks({...base,DIAMOND_FLIP_ENABLED:'false'}).participationEnabled,false);
 for (const key of ['SITE_ID','CONTEXT','BRANCH','DIAMOND_FLIP_BUILD_CONTEXT','DIAMOND_FLIP_BUILD_BRANCH']) {
  assert.deepEqual(flipDeploymentChecks({...base,[key]:'anything'}),flipDeploymentChecks(base));
 }
});

test('existing settlement worker emits monitoring only for recorded failures and preserves its outcome', async t => {
 const { default: run } = await import('../netlify/functions/diamond-flip-scheduled.mjs');
 const { config } = await import('../netlify/functions/diamond-flip-scheduled.mjs');
 assert.equal(config.schedule,'*/5 * * * *');
 const oldEnv = { ...process.env };
 const originalFetch = globalThis.fetch;
 const originalWarn = console.warn;
 const originalLog = console.log;
 t.after(() => { process.env = oldEnv; globalThis.fetch = originalFetch; console.warn = originalWarn; console.log = originalLog; });
 Object.assign(process.env, base, { FRAUD_MONITORING_ENABLED: 'true' });
 const calls = [];
 let failed = 0;
 let monitoringStatus = 204;
 console.log = () => {};
 console.warn = () => {};
 globalThis.fetch = async (url, init) => {
  calls.push([new URL(url).pathname, JSON.parse(init.body)]);
  return url.endsWith('/diamond_flip_tick')
   ? Response.json({ processed: 0, failed })
   : new Response(null, { status: monitoringStatus });
 };
 assert.equal((await run()).status, 200);
 assert.deepEqual(calls, [['/rest/v1/rpc/diamond_flip_tick', {}]]);
 failed = 1;
 await assert.rejects(run(), /DIAMOND_FLIP_RECOVERY_REQUIRES_ATTENTION/);
 assert.deepEqual(calls.at(-1), ['/rest/v1/rpc/fraud_record_committed_signal', { p_source: 'game_retry', p_references: [] }]);
 monitoringStatus = 503;
 await assert.rejects(run(), /DIAMOND_FLIP_RECOVERY_REQUIRES_ATTENTION/);
 process.env.FRAUD_MONITORING_ENABLED = 'false';
 await assert.rejects(run(), /DIAMOND_FLIP_RECOVERY_REQUIRES_ATTENTION/);
 assert.deepEqual(calls.at(-1), ['/rest/v1/rpc/diamond_flip_tick', {}]);
});
