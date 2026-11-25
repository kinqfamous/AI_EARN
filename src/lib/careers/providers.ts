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
const providerOutput=z.object({jobs:z.array(z.record(z.unknown())).max(250)});
const providerFailureCodes=new Set([
 'CAREERS_PROVIDER_AUTH','CAREERS_PROVIDER_RATE_LIMIT','CAREERS_PROVIDER_UNAVAILABLE',
 'CAREERS_PROVIDER_HTTP_ERROR','CAREERS_PROVIDER_RESPONSE_INVALID','CAREERS_PROVIDER_TIMEOUT','CAREERS_PROVIDER_NETWORK',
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
async function queryProvider(provider:Provider,params:{keyword:string;location:string;country:string},timeout:number,onRejected?:(reasons:Record<string,number>)=>void) {
 const cacheKey=createHash('sha256').update(JSON.stringify(params)).digest('hex');
 const ticket=await adminRpc<{allowed:boolean;cached?:Job[]}>('careers_provider_request',{p_provider:provider,p_key:cacheKey});
 if(!ticket.allowed)throw new Error('CAREERS_PROVIDER_QUOTA');
 if(ticket.cached)return ticket.cached;
 const started=Date.now();
 let jobs:Job[]|null=null;
 try {
  const url=provider==='jooble'?new URL('https://ng.jooble.org/api/'+encodeURIComponent(process.env.JOOBLE_NG_API_KEY!.trim())):
   new URL('https://himalayas.app/jobs/api/search');
  if(provider==='himalayas'){url.searchParams.set('q',params.keyword);url.searchParams.set('country',params.country);}
  const himalayasKey=process.env.HIMALAYAS_API_KEY?.trim();
  const response=await fetch(url,{...(provider==='jooble'?{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({keywords:params.keyword,location:params.location,page:'1'})}:
   {headers:himalayasKey?{Authorization:'Bearer '+himalayasKey}:{}}),
   redirect:'error',cache:'no-store',signal:AbortSignal.timeout(timeout)});
  if(!response.ok)throw new Error(providerStatus(response.status));
  let payload:unknown;
  try{payload=await response.json();}catch{throw new Error('CAREERS_PROVIDER_RESPONSE_INVALID');}
  const parsed=providerOutput.safeParse(payload);
  if(!parsed.success)throw new Error('CAREERS_PROVIDER_RESPONSE_INVALID');
  const rows=parsed.data.jobs;
  const rejectionReasons:Record<string,number>={};
  jobs=rows.flatMap(row=>{
   const result=normalizeProviderJobWithReason(provider,row);
   if(!result.job)rejectionReasons[result.reason]=(rejectionReasons[result.reason]||0)+1;
   return result.job?[result.job]:[];
  });
  onRejected?.(rejectionReasons);
  return jobs;
 }catch(error){
  if(error instanceof Error&&providerFailureCodes.has(error.message))throw error;
  if(error instanceof Error&&['AbortError','TimeoutError'].includes(error.name))throw new Error('CAREERS_PROVIDER_TIMEOUT');
  throw new Error('CAREERS_PROVIDER_NETWORK');
 } finally {
  await adminRpc('careers_provider_request',{p_provider:provider,p_key:cacheKey,p_store:jobs,p_elapsed:Math.max(1,Date.now()-started),
   p_error:jobs===null,p_cache_seconds:provider==='himalayas'?600:0}).catch(()=>{});
 }
}

function fingerprint(job:Job) {
 const url=new URL(job.url);
 for(const key of [...url.searchParams.keys()])if(/^(utm_|ref$|source$)/i.test(key))url.searchParams.delete(key);
 url.hash='';
 return createHash('sha256').update(url.href).digest('hex');
}

const active=new Map<string,Promise<Job[]>>();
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
 const available=results.filter(r=>r.status==='fulfilled');
 const ranked=available.flatMap(r=>r.value.flatMap(job=>rankJob(job,profile,p)||[])).sort((a,b)=>b.score-a.score);
 const seen=new Set<string>();
 const identities=new Set<string>();
 const jobs=ranked.flatMap(item=>{
  const key=fingerprint(item.job), id=item.job.provider+':'+item.job.id;
  if(seen.has(key)||identities.has(id))return [];
  seen.add(key);identities.add(id);
  return [{...item,fingerprint:key}];
 });
 return {jobs,partial:available.length!==providers.length,failed:available.length===0};
}

export async function refreshAvailableInventory(provider:Provider,country:string,term:string,timeout:number) {
 let rejectionReasons:Record<string,number>={};
 const jobs=await queryProvider(provider,{keyword:term,location:provider==='jooble'?'Nigeria':'',country},timeout,reasons=>{rejectionReasons=reasons;});
 return {jobs:jobs.map(job=>({fingerprint:fingerprint(job),job})),rejected:Object.values(rejectionReasons).reduce((a,b)=>a+b,0),rejectionReasons};
}
