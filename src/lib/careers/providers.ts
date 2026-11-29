import 'server-only';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { adminRpc } from '@/lib/admin/auth';
import { normalize,rankJob,type Job,type Provider } from './matching';
import { normalizeProviderJobWithReason } from './provider-normalization';
import type { CareerProfile, Preferences } from './schema';

export const providerKeyConfigured = (provider:Provider) => Boolean((provider==='jooble'?process.env.JOOBLE_NG_API_KEY:process.env.HIMALAYAS_API_KEY)?.trim());
// Himalayas documents its JSON API as public; its key is optional and only
// raises provider-side rate limits. Jooble requires a country-specific key.
export const providerConfigured = (provider:Provider) => provider==='himalayas'||providerKeyConfigured(provider);
const providerOutput=z.object({jobs:z.array(z.unknown()).max(250)});
const providerRow=z.record(z.string(),z.unknown());
const providerFailureCodes=new Set([
 'CAREERS_PROVIDER_AUTH','CAREERS_PROVIDER_RATE_LIMIT','CAREERS_PROVIDER_UNAVAILABLE',
 'CAREERS_PROVIDER_HTTP_ERROR','CAREERS_PROVIDER_RESPONSE_INVALID','CAREERS_PROVIDER_TIMEOUT','CAREERS_PROVIDER_NETWORK',
 'CAREERS_PROVIDER_QUOTA','CAREERS_PROVIDER_DATABASE',
]);
export function providerFailureCode(error:unknown) {
 const code=error instanceof Error?error.message:'';
 return providerFailureCodes.has(code)?code:'CAREERS_PROVIDER_NETWORK';
}
function providerStatus(status:number) {
 if(status===401||status===403)return 'CAREERS_PROVIDER_AUTH';
 if(status===429)return 'CAREERS_PROVIDER_RATE_LIMIT';
 if(status>=500)return 'CAREERS_PROVIDER_UNAVAILABLE';
 return 'CAREERS_PROVIDER_HTTP_ERROR';
}
type ProviderBatch={jobs:Job[];raw:number;rejectionReasons:Record<string,number>;cached:boolean};
const maxBodyBytes=4*1024*1024;

async function providerPayload(response:Response):Promise<unknown>{
 const reader=response.body?.getReader();
 if(!reader)throw new Error('CAREERS_PROVIDER_RESPONSE_INVALID');
 const decoder=new TextDecoder();
 let length=0;
 let body='';
 for(;;){
  const {done,value}=await reader.read();
  if(done)break;
  length+=value.byteLength;
  if(length>maxBodyBytes){
   await reader.cancel().catch(()=>{});
   throw new Error('CAREERS_PROVIDER_RESPONSE_INVALID');
  }
  body+=decoder.decode(value,{stream:true});
 }
 try{return JSON.parse(body+decoder.decode());}
 catch{throw new Error('CAREERS_PROVIDER_RESPONSE_INVALID');}
}

async function queryProvider(provider:Provider,params:{keyword:string;location:string;country:string;browse?:boolean;pageSize?:number},timeout:number,manual=false):Promise<ProviderBatch> {
 const cacheKey=createHash('sha256').update(JSON.stringify([2,manual,params])).digest('hex');
 const ticket=await adminRpc<{allowed:boolean;cached?:Job[]}>('careers_provider_request',{p_provider:provider,p_key:cacheKey})
  .catch(()=>{throw new Error('CAREERS_PROVIDER_DATABASE');});
 if(!ticket.allowed)throw new Error('CAREERS_PROVIDER_QUOTA');
 if(ticket.cached)return {jobs:ticket.cached,raw:ticket.cached.length,rejectionReasons:{},cached:true};
 const started=Date.now();
 let batch:ProviderBatch|null=null;
 let status:number|undefined,errorCode:string|undefined,raw:number|undefined;
 const rejectionReasons:Record<string,number>={};
 try {
  const url=provider==='jooble'?new URL('https://ng.jooble.org/api/'+encodeURIComponent(process.env.JOOBLE_NG_API_KEY!.trim())):
   new URL(params.browse?'https://himalayas.app/jobs/api':'https://himalayas.app/jobs/api/search');
  if(provider==='himalayas'){
   if(params.browse)url.searchParams.set('limit','20');
   else {
    if(params.keyword)url.searchParams.set('q',params.keyword);
    if(params.country)url.searchParams.set('country',params.country);
   }
  }
  const himalayasKey=process.env.HIMALAYAS_API_KEY?.trim();
  const response=await fetch(url,{...(provider==='jooble'?{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({keywords:params.keyword,location:params.location,page:'1',
    ...(params.pageSize?{ResultOnPage:params.pageSize}:{})})}:
   {headers:himalayasKey?{Authorization:'Bearer '+himalayasKey}:{}}),
   redirect:'error',cache:'no-store',signal:AbortSignal.timeout(timeout)});
  status=response.status;
  if(!response.ok)throw new Error(providerStatus(status));
  const parsed=providerOutput.safeParse(await providerPayload(response));
  if(!parsed.success)throw new Error('CAREERS_PROVIDER_RESPONSE_INVALID');
  const rows=parsed.data.jobs;
  raw=rows.length;
  const jobs=rows.flatMap(row=>{
   const parsedRow=providerRow.safeParse(row);
   if(!parsedRow.success){
    rejectionReasons.invalid_listing=(rejectionReasons.invalid_listing||0)+1;
    return [];
   }
   const result=normalizeProviderJobWithReason(provider,parsedRow.data);
   if(!result.job)rejectionReasons[result.reason]=(rejectionReasons[result.reason]||0)+1;
   return result.job?[result.job]:[];
  });
  if(rows.length&&!jobs.length)throw new Error('CAREERS_PROVIDER_RESPONSE_INVALID');
  batch={jobs,raw:rows.length,rejectionReasons,cached:false};
  return batch;
 }catch(error){
  errorCode=error instanceof Error&&['AbortError','TimeoutError'].includes(error.name)?'CAREERS_PROVIDER_TIMEOUT':providerFailureCode(error);
  throw new Error(errorCode);
 } finally {
  const elapsed=Math.max(1,Date.now()-started);
  console.info('[careers-provider]',{provider,status,elapsed,errorCode,raw,normalized:batch?.jobs.length,rejections:rejectionReasons});
  await adminRpc('careers_provider_request',{p_provider:provider,p_key:cacheKey,p_store:batch?.jobs??null,p_elapsed:elapsed,
   p_error:batch===null,p_cache_seconds:!manual&&provider==='himalayas'&&batch?.jobs.length?600:0})
   .catch(()=>{console.error('[careers-provider-metrics]',{provider,code:'CAREERS_PROVIDER_DATABASE'});});
 }
}

function fingerprint(job:Job) {
 const url=new URL(job.url);
 for(const key of [...url.searchParams.keys()])if(/^(utm_|ref$|source$)/i.test(key))url.searchParams.delete(key);
 url.hash='';
 return createHash('sha256').update(url.href).digest('hex');
}

const active=new Map<string,Promise<ProviderBatch>>();
export async function scanProviders(providers:Provider[],profile:CareerProfile,p:Preferences,timeout:number) {
 const title=normalize(p.titles[0]||profile.title).slice(0,100);
 const results=await Promise.allSettled(providers.map(provider=>{
  const params={keyword:title,location:p.cities[0]?.replace(/[^\p{L}\p{N} .'-]/gu,'').slice(0,80)||'Nigeria',country:p.relocate?(p.countries[0]||profile.country):profile.country};
  const key=JSON.stringify([provider,params]);
  const existing=active.get(key);
  if(existing)return existing;
  const current=queryProvider(provider,params,timeout).finally(()=>active.delete(key));
  active.set(key,current);
  return current;
 }));
 const available=results.flatMap(r=>r.status==='fulfilled'?[r.value]:[]);
 const errors=results.flatMap((r,index)=>r.status==='rejected'?[{provider:providers[index],code:providerFailureCode(r.reason)}]:[]);
 const liveInventory=available.filter(batch=>!batch.cached).flatMap(batch=>batch.jobs)
  .filter(job=>job.provider==='himalayas').map(job=>({job,fingerprint:fingerprint(job)}));
 const exclusions={eligibility:0,qualification:0,relevance:0};
 const ranked=available.flatMap(batch=>batch.jobs.flatMap(job=>rankJob(job,profile,p,undefined,undefined,reason=>{exclusions[reason]++;})||[]))
  .sort((a,b)=>b.score-a.score);
 const seen=new Set<string>();
 const identities=new Set<string>();
 const jobs=ranked.flatMap(item=>{
  const key=fingerprint(item.job), id=item.job.provider+':'+item.job.id;
  if(seen.has(key)||identities.has(id))return [];
  seen.add(key);identities.add(id);
  return [{...item,fingerprint:key}];
 });
 console.info('[careers-scan-matching]',{providers,errors,normalized:available.reduce((count,batch)=>count+batch.jobs.length,0),
  cacheHits:available.filter(batch=>batch.cached).length,exclusions,candidateDuplicates:ranked.length-jobs.length,matched:jobs.length});
 return {jobs,liveInventory,errors,partial:errors.length>0,failed:available.length===0};
}

export async function refreshAvailableInventory(provider:Provider,country:string,term:string,timeout:number) {
 const batch=await queryProvider(provider,{keyword:term,location:provider==='jooble'?'Nigeria':'',country},timeout,true);
 return {...batch,jobs:batch.jobs.map(job=>({fingerprint:fingerprint(job),job})),rejected:batch.raw-batch.jobs.length};
}


const dailyTerms:Record<Provider,string[][]>={
 jooble:[
  ['administrative assistant','customer service','graduate trainee'],
  ['accountant','healthcare','sales representative'],
  ['logistics','teacher','human resources'],
  ['operations officer','marketing','information technology'],
  ['finance','graphic designer','customer service'],
  ['administrative assistant','hospitality','healthcare'],
  ['logistics','sales representative','entry level'],
 ],
 himalayas:[
  ['customer support','marketing'],
  ['accounting','sales'],
  ['operations','human resources'],
  ['customer success','design'],
  ['finance','content writer'],
  ['customer support','recruiter'],
  ['administrative assistant','sales'],
 ],
};

export async function refreshDailyInventory(provider:Provider,day:string,timeout:number) {
 const weekday=new Date(day+'T00:00:00Z').getUTCDay();
 const queries=provider==='jooble'
  ? dailyTerms.jooble[weekday].map(keyword=>({keyword,location:'Nigeria',country:'NG',pageSize:20}))
  : [{keyword:'',location:'',country:'',browse:true},
     ...dailyTerms.himalayas[weekday].map(keyword=>({keyword,location:'',country:''}))];
 const results=await Promise.allSettled(queries.map(params=>queryProvider(provider,params,timeout,true)));
 const batches=results.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
 const errors=results.flatMap(result=>result.status==='rejected'?[providerFailureCode(result.reason)]:[]);
 const unique=new Map<string,{fingerprint:string;job:Job}>();
 for(const batch of batches)for(const job of batch.jobs){
  const id=fingerprint(job);
  unique.set(id,{fingerprint:id,job});
 }
 const rejected=batches.reduce((sum,batch)=>sum+batch.raw-batch.jobs.length,0);
 return {jobs:[...unique.values()].slice(0,250),rejected,error:!batches.length?errors[0]??'CAREERS_PROVIDER_NETWORK':null,warning:errors[0]??null};
}
