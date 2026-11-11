import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash,createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { readFileSync,existsSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { timestampMillis,normalizeTimestamps,safeCountdown } from '../src/lib/diamond-flip/dates.ts';
import { countdownSeconds,quoteWager } from '../src/lib/diamond-flip/rules.ts';
import { verifyAcceptedFlip } from '../src/lib/diamond-flip/verify.ts';
import { changedConfigFields } from '../src/lib/diamond-flip/config-patch.ts';
import { deadlineSignal,REQUEST_DEADLINES } from '../src/lib/security/request-deadline.ts';
import { bindDialogFocus } from '../src/lib/security/dialog-focus.ts';

const id='12345678-1234-4123-8123-123456789abc',clientSeed='ab'.repeat(32);
function proof(byte=1){const seed=Buffer.alloc(32,byte);const commitment=createHash('sha256').update(seed).digest('hex');const bit=createHmac('sha256',seed).update(`diamond-flip:v1:${id}:${clientSeed}`).digest()[0]&1;const outcome=bit?'tails':'heads';return {roundId:id,clientSeed,commitment,serverSeed:seed.toString('hex'),outcome,choice:'heads',wager:'10',fee:'1',feeBps:1000,payout:outcome==='heads'?'18':'0'};}
function receipt(p){return{id,commitment:p.commitment,protocol:'diamond-flip:v1',clientSeed:p.clientSeed,choice:p.choice,wager:p.wager,fee:p.fee,feeBps:p.feeBps,netWager:'9'};}
test('DF-01 original receipt binds commitment, identity, request, protocol and exact payout',async()=>{
 const p=proof(),r=receipt(p);assert.equal(await verifyAcceptedFlip(p,r),'verified');
 assert.equal(await verifyAcceptedFlip(proof(2),r),'invalid');
 for(const [key,value]of Object.entries({commitment:'00'.repeat(32),id:'different',clientSeed:'cd'.repeat(32),choice:'tails',wager:'20',fee:'2',feeBps:2000,netWager:'10',protocol:'future'}))assert.equal(await verifyAcceptedFlip(p,{...r,[key]:value}),'invalid',key);
 assert.equal(await verifyAcceptedFlip({...p,payout:'999'},r),'invalid');
 assert.equal(await verifyAcceptedFlip(p,null),'receipt-missing');
 assert.equal(await verifyAcceptedFlip(p,JSON.parse(JSON.stringify(r))),'verified','serialized restart/recovery receipt');
});
test('DF-02 trader floor pricing and approved 10-diamond increments remain unchanged',()=>{
 for(const w of [10n,20n,50n,100n,110n,500n,1000n]){const q=quoteWager(w);assert.equal(q.fee,w/10n);assert.equal(q.winningPayout,18n*w/10n);}
 assert.equal(quoteWager(10n,333n).fee,0n);assert.equal(quoteWager(100n,333n).fee,3n);
});
test('DF-03 intended-field patches do not include saved state or unrelated fees',()=>{
 const saved={state:'active',fee_bps:1000,claim_fee_bps:1000,revision:'2'};
 assert.deepEqual(changedConfigFields(saved,{...saved,fee_bps:1200}),{fee_bps:1200});
 assert.deepEqual(changedConfigFields(saved,{...saved,state:'paused'}),{state:'paused'});
 assert.deepEqual(changedConfigFields(saved,{...saved,revision:'1'}),{});
});
test('DF-04 PostgreSQL timezone offsets, microseconds and exact eligibility boundary',()=>{
 const variants=['2026-11-12T12:00:00Z','2026-11-12T12:00:00+00:00','2026-11-12T13:00:00+01:00','2026-11-12T07:00:00-05:00','2026-11-12T12:00:00.000000+00:00'];
 for(const value of variants){const at=Date.parse('2026-11-12T12:00:00Z');assert.equal(timestampMillis(value),at);assert.equal(countdownSeconds(value,at-1),1);assert.equal(countdownSeconds(value,at),0);}
 assert.equal(timestampMillis('2026-11-12T12:00:00.123456+00:00'),Date.parse('2026-11-12T12:00:00.123Z'));
 for(const invalid of ['2026-11-12T12:00:00','2026-02-30T12:00:00Z','2026-11-12T25:00:00Z','invalid',null,undefined]){assert.equal(timestampMillis(invalid),null);assert.equal(safeCountdown(invalid,0),null);}
 assert.deepEqual(normalizeTimestamps({withdrawals:[{eligible_at:'2026-11-12T13:00:00.123456+01:00'}]}),{withdrawals:[{eligible_at:'2026-11-12T12:00:00.123Z'}]});
});

// Actual React server rendering; no browser layout or hydration is claimed.
const require=createRequire(import.meta.url),originalLoad=Module._load;
Module._load=function(name,...args){
 if(name.endsWith('.module.css'))return new Proxy({},{get:(_,key)=>String(key)});
 if(name==='server-only')return {};
 if(name==='@/lib/supabase/auth')return {getAccessToken:()=>null};
 if(name.startsWith('@/')){const path=resolve('src',name.slice(2));return require(path+(existsSync(path+'.ts')?'.ts':'.tsx'));}
 return originalLoad.call(this,name,...args);
};
for(const extension of ['.ts','.tsx'])require.extensions[extension]=(module,filename)=>module._compile(ts.transpileModule(readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,filename);
const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const {WithdrawalTiming}=require('../src/components/diamond-flip/WithdrawalTiming.tsx');
const {GoldCoin}=require('../src/components/diamond-flip/GoldCoin.tsx');
const {AccessibleDialog}=require('../src/components/AccessibleDialog.tsx');
test('DF-04 actual pending-withdrawal markup survives invalid and PostgreSQL dates',()=>{
 for(const eligibleAt of ['2026-11-12T12:00:00.123456+00:00','invalid',null]){
  const html=renderToStaticMarkup(React.createElement(WithdrawalTiming,{requestedAt:'invalid',eligibleAt,completed:false,now:Date.parse('2026-11-11T12:00:00Z')}));
  assert.match(html,/Requested:/);assert.match(html,/Eligible after:/);if(eligibleAt===null||eligibleAt==='invalid')assert.match(html,/Your withdrawal remains recorded/);
 }
});
test('DF-10 shared coin renders an inverted diamond group, upright text and correct landing',()=>{
 const html=renderToStaticMarkup(React.createElement(GoldCoin,{face:'tails',motion:'settled'}));
 assert.match(html,/<g transform="rotate\(180 40 40\)">/);assert.match(html,/<small>HEADS<\/small>/);assert.match(html,/<small>TAILS<\/small>/);assert.match(html,/2340deg/);assert.doesNotMatch(html,/m14 24 15 13/);
});
test('DF-11 financial dialog renders named modal and busy semantics',()=>{
 const html=renderToStaticMarkup(React.createElement(AccessibleDialog,{titleId:'title',descriptionId:'description',busy:true,onClose:()=>{}},React.createElement('h3',{id:'title'},'Confirm claim')));
 for(const pattern of [/role="dialog"/,/aria-modal="true"/,/aria-busy="true"/,/aria-labelledby="title"/,/aria-describedby="description"/,/tabindex="-1"/])assert.match(html,pattern);
});
test('DF-11 actual focus handlers contain Tab, block busy Escape, restore initiating focus',()=>{
 const listeners=new Map();const doc={activeElement:null,addEventListener:(k,v)=>listeners.set(k,v),removeEventListener:k=>listeners.delete(k)};
 const element=()=>({hidden:false,isConnected:true,focus(){doc.activeElement=this;}});
 const trigger=element(),first=element(),last=element(),outside=element();doc.activeElement=trigger;
 const node={...element(),querySelectorAll:()=>[first,last],contains:x=>x===node||x===first||x===last};
 let busy=false,closed=0;const release=bindDialogFocus(node,doc,()=>busy,()=>closed++);assert.equal(doc.activeElement,first);
 const key=(key,shiftKey=false)=>{let prevented=false;listeners.get('keydown')({key,shiftKey,preventDefault(){prevented=true;},stopPropagation(){}});return prevented;};
 last.focus();assert.ok(key('Tab'));assert.equal(doc.activeElement,first);
 assert.ok(key('Tab',true));assert.equal(doc.activeElement,last);
 outside.focus();listeners.get('focusin')({target:outside});assert.equal(doc.activeElement,first);
 busy=true;key('Escape');assert.equal(closed,0);busy=false;key('Escape');assert.equal(closed,1);
 release();assert.equal(doc.activeElement,trigger);assert.equal(listeners.size,0);
});
test('DF-09 deadline abort and caller cancellation are bounded and do not start a second request',async()=>{
 const signal=deadlineSignal(5);await new Promise(r=>setTimeout(r,15));assert.ok(signal.aborted);
 const original=new AbortController();original.abort();assert.ok(deadlineSignal(1000,original.signal).aborted);
 assert.ok(REQUEST_DEADLINES.auth<REQUEST_DEADLINES.read);assert.ok(REQUEST_DEADLINES.read<REQUEST_DEADLINES.mutation);assert.ok(REQUEST_DEADLINES.mutation<REQUEST_DEADLINES.browserMutation);
 const {flipPost}=require('../src/components/diamond-flip/client.ts');const originalFetch=globalThis.fetch;let calls=0,body;
 globalThis.fetch=async(_,init)=>{calls++;body=JSON.parse(init.body);assert.ok(init.signal instanceof AbortSignal);throw new DOMException('Synthetic ambiguous acknowledgement','TimeoutError');};
 try{await assert.rejects(flipPost({action:'flip',id}),/existing request/);assert.equal(calls,1);assert.equal(body.id,id);}finally{globalThis.fetch=originalFetch;}
});

test('DF-09 actual Auth and RPC adapters apply their operation deadlines',async()=>{
 const envKeys=['SUPABASE_URL','NEXT_PUBLIC_SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','NEXT_PUBLIC_SUPABASE_ANON_KEY','NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'];
 const saved=Object.fromEntries(envKeys.map(k=>[k,process.env[k]]));
 process.env.SUPABASE_URL='https://deadline-fixture.invalid';process.env.NEXT_PUBLIC_SUPABASE_URL='https://deadline-fixture.invalid';process.env.SUPABASE_SERVICE_ROLE_KEY='synthetic-service';process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY='synthetic-anon';
 const originalTimeout=AbortSignal.timeout,originalFetch=globalThis.fetch;const durations=[];let calls=0;
 AbortSignal.timeout=ms=>{durations.push(ms);return originalTimeout(5);};
 globalThis.fetch=async(_,init)=>{calls++;return new Promise((_,reject)=>{const keep=setTimeout(()=>reject(new Error('Missing deadline')),100);init.signal.addEventListener('abort',()=>{clearTimeout(keep);reject(new DOMException('Synthetic timeout','TimeoutError'));},{once:true});});};
 try{
  const auth=require('../src/lib/supabase/server-auth.ts');const service=require('../src/lib/admin/auth.ts');
  const result=await auth.verifySupabaseAccessToken('https://deadline-fixture.invalid','synthetic-token','synthetic-correlation','deadline-test');
  assert.equal(result.ok,false);assert.equal(result.status,503);assert.ok(durations.includes(6000));
  await assert.rejects(service.adminRpc('diamond_flip_snapshot',{p_user:id}),/timeout/i);assert.ok(durations.includes(10000));
  await assert.rejects(service.adminRpc('diamond_flip_claim',{p_user:id,p_id:id}),/timeout/i);assert.ok(durations.includes(20000));
  assert.equal(calls,3,'no implicit financial retries');
 }finally{AbortSignal.timeout=originalTimeout;globalThis.fetch=originalFetch;for(const k of envKeys){if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];}}
});
