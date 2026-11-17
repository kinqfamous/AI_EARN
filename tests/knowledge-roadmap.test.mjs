import test from 'node:test';
import assert from 'node:assert/strict';
import { bundledRoadmap, roadmapReference, validRoadmap } from '../src/lib/roadmap/published.ts';
import { createRoadmapReader } from '../src/lib/roadmap/published-source.ts';
import { routeKnowledge, buildKnowledgeContext, MAX_KNOWLEDGE_CHARS } from '../src/lib/knowledge/core.ts';

test('roadmap routing handles Market, NFT and native token without hijacking general questions',()=>{
 for(const question of ['What is AI EARN roadmap?','What is the Diamond Market?','What are AI EARN community NFT utilities?','Explain AI EARN native token vision','AI EARN ecosystem expansion','AI EARN future halving','Will AI EARN launch a token?','AI EARN marketplace']) assert.equal(routeKnowledge([{role:'user',content:question}])[0],'roadmap',question);
 for(const question of ['Explain NFT metadata in JavaScript','Explain native tokens in general','What are NFTs?']) assert.deepEqual(routeKnowledge([{role:'user',content:question}]),[]);
 assert.equal(routeKnowledge([{role:'user',content:'AI EARN roadmap'},{role:'assistant',content:'AI EARN public roadmap.'},{role:'user',content:'What about the NFT?'}])[0],'roadmap');
});
test('reference comes from original public paragraphs, labels plans correctly and remains bounded',()=>{
 assert.equal(validRoadmap(bundledRoadmap),true);
 for(const [question,phrase] of [['Diamond Market','peer-to-peer Diamond Market'],['community NFT','NFT supply, utility'],['native token',"technical architecture"],['AI EARN token',"technical architecture"],['ecosystem expansion','native on-chain AI EARN token']]) {
  const reference=roadmapReference(bundledRoadmap,question);assert.match(reference,/planned; not launched/);assert.ok(reference.includes(phrase),question);
  const context=buildKnowledgeContext([],reference);assert.ok(context.length<=MAX_KNOWLEDGE_CHARS);assert.match(context,/Do not infer launch dates/);
 }
 assert.match(roadmapReference(bundledRoadmap,'foundation'),/launched; current eligibility and availability still apply/);
 const updated=structuredClone(bundledRoadmap);updated.version=2;updated.facts[1].status='in_development';
 assert.match(roadmapReference(updated,'Diamond Market'),/in development; not launched/);
 updated.facts[1].status='retired';const retired=roadmapReference(updated,'Diamond Market');assert.match(retired,/retired; not available/);assert.doesNotMatch(retired,/Participants will be able/);
 assert.equal(validRoadmap({...updated,facts:[{...updated.facts[1],blocks:[9999]}]}),false);
});
test('database publication invalidates the shared roadmap cache, and outages fail closed',async()=>{
 const read=createRoadmapReader(), config={url:'https://public-project.test',key:'public-key'}, signal=AbortSignal.timeout(2000);
 let revision='1', document=structuredClone(bundledRoadmap), mode='ok', calls=0;
 const fetcher=async (url,init)=>{
  calls++;assert.equal(url,config.url+'/rest/v1/rpc/public_ai_roadmap');assert.equal(init.cache,'no-store');assert.equal(init.headers.apikey,config.key);
  if(mode==='missing')return Response.json({code:'PGRST202'},{status:404});
  if(mode==='outage')return Response.json({code:'XX000'},{status:503});
  if(mode==='invalid')return Response.json({revision,document:{private:'Never model this'}});
  return Response.json(JSON.parse(init.body).p_revision===revision?{revision,unchanged:true}:{revision,document});
 };
 assert.equal((await read(config,signal,fetcher)).document.version,1);
 assert.equal((await read(config,signal,fetcher)).source,'database');
 revision='2';document={...document,version:2};assert.equal((await read(config,signal,fetcher)).document.version,2);
 mode='outage';assert.deepEqual(await read(config,signal,fetcher),{document:null,source:'unavailable'});
 mode='invalid';assert.equal((await read(config,signal,fetcher)).document,null);
 mode='missing';assert.equal((await read(config,signal,fetcher)).source,'bundled');
 const before=calls;assert.equal((await read({url:'',key:''},signal,fetcher)).source,'bundled');assert.equal(calls,before);
});
test('roadmap source uses no Gemini, private database or recurrent synchronization',async()=>{
 const {readFileSync}=await import('node:fs');
 for(const file of ['src/lib/roadmap/published-source.ts','src/lib/roadmap/published-server.ts']) assert.doesNotMatch(readFileSync(file,'utf8'),/GoogleGenAI|generateContent|SERVICE_ROLE|setInterval/);
 const sql=readFileSync('supabase/migrations/202611160004_public_knowledge_release_sync.sql','utf8');
 assert.doesNotMatch(sql,/\bexecute\s+(?:format|p_|f->)|create\s+(?:or replace\s+)?function public\.(?:mint|complete_eligible|reserve_eligible|assign_subscription)/i);
 assert.doesNotMatch(sql,/(?:update|insert into|delete from) public\.(?:diamond_wallets|withdrawals|chat_reward_requests|user_subscriptions|referral)/i);
});
