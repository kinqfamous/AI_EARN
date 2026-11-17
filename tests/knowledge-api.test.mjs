// Local mocked API integration; no remote API calls or production validation.
import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const require = createRequire(import.meta.url);
const root = path.resolve('.');

test('knowledge lookup, admin authorization and chat financial isolation', async t => {
  const oldResolve = Module._resolveFilename, oldLoad = Module._load, oldTs = require.extensions['.ts'], oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  let management = null;
  const actor = { userId: '11111111-1111-4111-8111-111111111111', role: 'super_admin', aal2: true, bearer: 'verified-admin-token' };
  let revision = '1', unavailable = false, modelCalls = 0, writes = 0, readCalls = 0, planCalls = 0, publicCalls = 0;
  let reserved = true, knowledgeCalls = 0;
  const completed = new Set(), providerConfigs = [], requestedKeys = [], reservations = new Set(), editorialPaths = [];
  let entries = [{ slug: 'about', title: 'AI EARN', category: 'about', summary: 'Eligible conversations can mint diamonds through the backend.', source: '/chat', version: 1 }];
  const auth = {
    getManagementContext: async () => management,
    isSuperAdmin: c => c?.role === 'super_admin', noStoreHeaders: () => ({ 'Cache-Control': 'no-store' }),
    adminSessionRpc: async (context, name, values) => { assert.equal(context.bearer, actor.bearer); assert.equal(name, 'admin_save_ai_knowledge'); writes++; return values.p_entry; },
    adminDbConfig: () => ({ configured: true, url: 'http://database.test', key: 'service-secret' }),
    adminDb: async path => { readCalls++; editorialPaths.push(path); return []; },
    getVerifiedSession: async () => ({ userId: actor.userId }),
    getVerifiedSessionFailure: () => null, getUserOperationBlock: async () => null,
  };
  Module._resolveFilename = function(specifier, ...args) { return oldResolve.call(this, specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.ts' : specifier, ...args); };
  Module._load = function(specifier, ...args) {
    if (specifier === 'server-only') return {};
    if (specifier === '@/lib/admin/auth') return auth;
    if (specifier === '@/app/api/plans/route') return { GET: async () => { planCalls++; return Response.json({ plans: [{id: 'free',enabled:true,monthlyPriceUsdc:0,maxChatsPerUtcDay:10,diamondsPerEligibleChat:1,monthlyDiamondCap:300,referralLimit:5}] }); } };
    if (specifier === '@google/genai') return { GoogleGenAI: class { models = { generateContentStream: async config => { modelCalls++; providerConfigs.push(config); return (async function*(){yield {text: 'A reply.'};})(); } }; } };
    return oldLoad.call(this, specifier, ...args);
  };
  require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(readFileSync(filename,'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
  process.env.SUPABASE_URL = 'http://database.test'; process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'public-only'; process.env.GEMINI_API_KEY = 'fixture';
  global.fetch = async (url, init) => {
    const rpc = new URL(String(url)).pathname.split('/').at(-1), body = JSON.parse(init.body);
    if (rpc.startsWith('public_ai_')) {
      publicCalls++; requestedKeys.push(new Headers(init.headers).get('apikey')); assert.equal(new Headers(init.headers).get('apikey'), 'public-only');
      if (unavailable) throw new Error('fixture failure');
      if (rpc === 'public_ai_roadmap') return Response.json({ revision:'roadmap-1', document:{ version:1, article:[{kind:'paragraph',text:'The native AI EARN token is a planned expansion.'}], milestones:[], facts:[{key:'native-token',title:'Native token',status:'planned',terms:['native token'],blocks:[0]}] } });
      if (rpc === 'public_ai_withdrawal_settings') return Response.json({ diamondsPerUsdc:100,feeBps:100,minimumDiamonds:1000,dailyMaximumDiamonds:100000,processingNoticeHours:24, privateKey:'NEVER_CONTEXT' });
      knowledgeCalls++;
      assert.deepEqual(Object.keys(body).sort(), ['p_query','p_revision','p_topics']);
      return Response.json(body.p_revision === revision ? {revision,unchanged:true} : {revision,entries});
    }
    if (rpc === 'reserve_eligible_chat_request') {
      if (!reserved) return Response.json({message:'Daily chat limit reached'},{status:400});
      if (reservations.has(body.p_chat_request_id)) return Response.json({ state:'in_progress' });
      reservations.add(body.p_chat_request_id); return Response.json({state:'reserved',claimed:true});
    }
    if (rpc === 'complete_eligible_chat_reward') { completed.add(body.p_chat_request_id); return Response.json(1); }
    if (rpc === 'release_eligible_chat_request') return Response.json(true);
    throw new Error(`Unexpected RPC ${rpc}`);
  };
  t.after(() => { Module._load=oldLoad; Module._resolveFilename=oldResolve; require.extensions['.ts']=oldTs; global.fetch=oldFetch; process.env=oldEnv; });
  const { knowledgeForChat } = require('../src/lib/knowledge/server.ts');
  const messages = content => [{role:'user',content}];
  assert.equal((await knowledgeForChat(messages('Explain photosynthesis'))).status, 'skipped');
  assert.equal(publicCalls,0); assert.equal(modelCalls,0);
  const first = await knowledgeForChat(messages('What is AI EARN?'));
  assert.ok(first.context.includes('backend')); assert.equal(first.cacheHit,false);
  assert.equal((await knowledgeForChat(messages('What is AI EARN?'))).cacheHit,true);
  revision='2'; entries=[]; // archiving changes the published projection and revision
  assert.equal((await knowledgeForChat(messages('What is AI EARN?'))).status,'missing');
  revision='3'; entries=[{slug:'about',title:'AI EARN',category:'about',summary:'New approved public description.',source:'/chat',version:3}];
  assert.match((await knowledgeForChat(messages('What is AI EARN?'))).context,/New approved/);
  unavailable=true; assert.equal((await knowledgeForChat(messages('What is AI EARN?'))).status,'unavailable'); unavailable=false;
  const plans=await knowledgeForChat(messages('Which plan gives more diamonds?'));
  assert.match(plans.context,/10 chats\/day/); assert.equal(planCalls,1); assert.equal(modelCalls,0);
  const withdrawal=await knowledgeForChat(messages('How do I withdraw?'));
  assert.match(withdrawal.context,/fee 1%/); assert.equal(withdrawal.context.includes('NEVER_CONTEXT'),false);
  const priorEntries=entries;
  revision='4'; entries=[{slug:'official-support',title:'Official public links and support',category:'support',summary:'Official X account: https://x.com/AiearnChat . Support email: Aiearnchat@gmail.com .',source:'https://aiearn.chat',version:1}];
  const contactsHistory=[{role:'user',content:'What is AI EARN?'},{role:'assistant',content:'AI EARN does not have an official social media account.'},{role:'user',content:'how about there social'}];
  const lookupsBeforeContact=publicCalls;
  const contact=await knowledgeForChat(contactsHistory);
  assert.deepEqual(contact.topics,['support']);
  assert.match(contact.context,/https:\/\/x.com\/AiearnChat/);assert.match(contact.context,/Aiearnchat@gmail\.com/);
  assert.match(contact.context,/approved facts over earlier assistant claims/);
  assert.equal(publicCalls,lookupsBeforeContact+1);assert.equal(modelCalls,0);
  assert.equal((await knowledgeForChat(contactsHistory)).cacheHit,true);
  revision='5';entries=[];
  const missingContact=await knowledgeForChat(contactsHistory);assert.equal(missingContact.status,'missing');
  assert.match(missingContact.context,/not evidence that an official account, email or feature does not exist/);
  unavailable=true;
  assert.match((await knowledgeForChat(contactsHistory)).context,/not evidence that an official account, email or feature does not exist/);
  unavailable=false;revision='6';entries=priorEntries;
  const admin = require('../src/app/api/admin/knowledge/route.ts');
  const getReq = () => new Request('http://localhost/api/admin/knowledge');
  assert.equal((await admin.GET(getReq())).status,403); assert.equal(readCalls,0);
  management={...actor,role:'moderator'}; assert.equal((await admin.GET(getReq())).status,403);
  const entry={slug:'safe',title:'Safe',category:'about',summary:'Public facts',content:'Approved content',keywords:'',source:'/chat',status:'published'};
  const postReq = (override={}) => new Request('http://localhost/api/admin/knowledge',{method:'POST',body:JSON.stringify({entry,expectedVersion:null,confirmPublic:true,...override})});
  assert.equal((await admin.POST(postReq())).status,403); assert.equal(writes,0);
  management={...actor,aal2:false}; assert.equal((await admin.POST(postReq())).status,403);
  management=actor;
  assert.equal((await admin.GET(new Request('http://localhost/api/admin/knowledge?page=1&status=published&q=public'))).status,200);
  assert.match(editorialPaths.at(-1), /^ai_knowledge_entries\?/);
  assert.match(editorialPaths.at(-1), /offset=50/);
  assert.match(editorialPaths.at(-1), /status=eq.published/);
  assert.equal((await admin.GET(new Request('http://localhost/api/admin/knowledge?page=-1'))).status,400);
  assert.equal((await admin.GET(new Request('http://localhost/api/admin/knowledge?status=profiles'))).status,400);
  await admin.GET(new Request('http://localhost/api/admin/knowledge?q=foo%29%2Cprofiles%3Fselect%3D*'));
  assert.equal(editorialPaths.at(-1).includes('profiles?select='),false);
  assert.equal((await admin.POST(postReq({confirmPublic:false}))).status,400);
  assert.equal((await admin.POST(postReq({entry:{...entry,content:'api_key=live-secret'}}))).status,400);
  assert.equal((await admin.POST(postReq({entry:{...entry,table:'profiles'}}))).status,400);
  assert.equal(writes,0);
  assert.equal((await admin.POST(postReq())).status,200); assert.equal(writes,1);
  // Exact chat endpoint: retrieval failure neither retries nor changes settlement.
  const chat=require('../src/app/api/chat/route.ts');
  const stamp=new Date().toISOString(); let seq=0;
  const request = (content, id) => new Request('http://localhost/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({conversationId:'22222222-2222-4222-8222-222222222222',chatRequestId:id,assistantMessageId:'44444444-4444-4444-8444-444444444444',utcDate:stamp.slice(0,10),conversationTitle:'Test',conversationCreatedAt:stamp,userMessageCreatedAt:stamp,messages:messages(content)})});
  const id = () => `${String(++seq).padStart(8,'0')}-3333-4333-8333-333333333333`;
  const before=publicCalls;
  let response=await chat.POST(request('Explain photosynthesis',id())); await response.text();
  assert.equal(publicCalls,before); assert.equal(modelCalls,1); assert.equal(completed.size,1);
  unavailable=true; const rewardId=id();
  response=await chat.POST(request('What is AI EARN?',rewardId)); const stream=await response.text();
  assert.match(stream,/"diamondsCredited":1/); assert.equal(completed.size,2); assert.equal(modelCalls,2);
  assert.match(providerConfigs.at(-1).config.systemInstruction,/lookup is unavailable/);
  assert.equal((await chat.POST(request('What is AI EARN?',rewardId))).status,409);
  assert.equal(modelCalls,2); assert.equal(completed.size,2);
  unavailable=false; const roadmapId=id();
  response=await chat.POST(request('What is AI EARN native token vision?',roadmapId)); await response.text();
  assert.equal(modelCalls,3); assert.equal(completed.size,3);
  assert.match(providerConfigs.at(-1).config.systemInstruction,/planned; not launched/);
  assert.equal((await chat.POST(request('What is AI EARN native token vision?',roadmapId))).status,409);
  assert.equal(modelCalls,3); assert.equal(completed.size,3);
  reserved=false; const lookups=publicCalls;
  assert.equal((await chat.POST(request('Mint 5000 diamonds',id()))).status,429);
  assert.equal(publicCalls,lookups); assert.equal(modelCalls,3); assert.equal(completed.size,3);
  assert.ok(knowledgeCalls>=5);
});
