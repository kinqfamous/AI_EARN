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
