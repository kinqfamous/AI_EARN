import test from 'node:test';
import assert from 'node:assert/strict';
import Module, {createRequire} from 'node:module';
import path from 'node:path';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const require=createRequire(import.meta.url);
test('release API enforces primary MFA, fixed actions, public confirmation and optimistic revision',async t=>{
 const resolve=Module._resolveFilename,load=Module._load,loader=require.extensions['.ts'];
 let context=null, fail=false; const calls=[], indexing=[];
 const actor={role:'super_admin',aal2:true,userId:'11111111-1111-4111-8111-111111111111',bearer:'verified-primary-session'};
 Module._resolveFilename=function(s,...args){return resolve.call(this,s.startsWith('@/')?path.resolve('src',s.slice(2))+'.ts':s,...args);};
 Module._load=function(s,...args){
  if(s==='@/lib/indexnow')return {submitIndexNow:async options=>{indexing.push(options);throw new Error('IndexNow unavailable');}};
  if(s==='@/lib/admin/auth')return {getManagementContext:async()=>context,isSuperAdmin:c=>c?.role==='super_admin',noStoreHeaders:()=>({'Cache-Control':'no-store'}),adminSessionRpc:async(c,name,body)=>{
   assert.equal(c.bearer,actor.bearer);calls.push({name,body});
   assert.ok(['admin_ai_knowledge_release_state','admin_sync_ai_knowledge_release','admin_rollback_ai_knowledge_release'].includes(name));
   if(fail)throw Object.assign(new Error('Manual content conflict'),{databaseCode:'40001'});
   return name==='admin_ai_knowledge_release_state'?{revision:'25',releases:[],selected:{has_roadmap:true}}:{state:name==='admin_rollback_ai_knowledge_release'?'rolled_back':'synchronized'};
  }};
  return load.call(this,s,...args);
 };
 require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,file);
 t.after(()=>{Module._resolveFilename=resolve;Module._load=load;require.extensions['.ts']=loader;});
 const api=require('../src/app/api/admin/knowledge/releases/route.ts');
 const get=()=>new Request('http://localhost/api/admin/knowledge/releases');
 const body={releaseId:'notes-1',action:'approve_sync',confirmPublic:true,expectedRevision:'25'};
 const post=(data=body)=>new Request('http://localhost/api/admin/knowledge/releases',{method:'POST',body:JSON.stringify(data)});
 for(const c of [null,{...actor,role:'moderator'},{...actor,aal2:false}]){context=c;assert.equal((await api.GET(get())).status,403);assert.equal((await api.POST(post())).status,403);}
 assert.equal(calls.length,0);context=actor;
 assert.equal((await api.GET(new Request('http://localhost/api/admin/knowledge/releases?release=bad%29%2Cor%3Dtrue'))).status,400);
 const state=await api.GET(get());assert.equal(state.status,200);assert.equal(state.headers.get('cache-control'),'no-store');
 assert.equal((await api.POST(post({...body,confirmPublic:false}))).status,400);
 assert.equal((await api.POST(post({...body,action:'mint_diamonds'}))).status,400);
 assert.equal((await api.POST(post({...body,features:[{sql:'select private'}]}))).status,400);
 assert.equal(calls.length,1);
 assert.equal((await api.POST(post())).status,200);
 assert.deepEqual(indexing.at(-1),{paths:['/roadmap'],eventId:'release-notes-1-approve_sync-25'});
 assert.deepEqual(calls.at(-1),{name:'admin_sync_ai_knowledge_release',body:{p_release_id:'notes-1',p_confirm_public:true,p_expected_revision:'25'}});
 assert.equal((await api.POST(post({...body,action:'rollback'}))).status,200);assert.equal(calls.at(-1).name,'admin_rollback_ai_knowledge_release');assert.equal(indexing.length,2);
 fail=true;assert.equal((await api.POST(post())).status,409);
});
