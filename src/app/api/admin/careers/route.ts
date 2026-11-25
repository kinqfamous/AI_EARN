import {z} from 'zod';
import {adminDbConfig,adminRpc,getManagementContext,isSuperAdmin,noStoreHeaders} from '@/lib/admin/auth';
import type {ManagementContext} from '@/lib/admin/auth';
import {isAllowedMutationOrigin} from '@/lib/security/request-origin';
import {providerConfigured,providerFailureCode,providerKeyConfigured,refreshAvailableInventory} from '@/lib/careers/providers';
import {fee,operationId} from '@/lib/careers/schema';
import {operationsEnabled} from '@/lib/careers/server';
import {requestCorrelationId} from '@/lib/supabase/server-auth';
import {revalidateTag} from 'next/cache';
export const dynamic='force-dynamic';
const send=(data:unknown,status=200,requestId?:string)=>Response.json(data,{status,headers:{...noStoreHeaders(),...(requestId?{'X-Correlation-ID':requestId}:{})}});
const settings=z.object({
 state:z.enum(['coming_soon','live','maintenance']),revision:z.number().int().positive(),
 registration_fee:fee,cv_fee:fee,scan_fee:fee,limits:z.array(z.number().int().min(1).max(50)).length(6),
 jooble_enabled:z.boolean(),himalayas_enabled:z.boolean(),
 daily_provider_budget:z.number().int().min(1).max(10000),request_timeout_ms:z.number().int().min(1000).max(10000),
 available_jobs_enabled:z.boolean().optional(),
 available_free_limit:z.number().int().min(0).max(50).optional(),
 available_paid_limit:z.number().int().min(0).max(50).optional(),
 pdf_bytes:z.number().int().min(1024).max(8388608),pdf_pages:z.number().int().min(1).max(30),
});
const refresh=z.object({
 provider:z.enum(['jooble','himalayas']),country:z.string().regex(/^[A-Z]{2}$/),
 term:z.string().trim().min(1).max(100),
}).refine(value=>value.provider!=='jooble'||value.country==='NG',{path:['country']});
const input=z.union([
 z.object({refresh,reason:z.string().trim().min(8).max(250)}),
 z.object({settings,reason:z.string().trim().min(8).max(250)}),
 z.object({review:operationId,moderation:z.enum(['approved','pending','invalid']),reason:z.string().trim().min(8).max(250)}),
]);
const providers=()=>Object.fromEntries((['jooble','himalayas'] as const).map(p=>[p,{configured:providerConfigured(p),keyRequired:p==='jooble',apiKeyConfigured:providerKeyConfigured(p)}]));
function projectRef(){try{return new URL(adminDbConfig().url).hostname.split('.')[0]||'unknown';}catch{return 'unknown';}}
function safeFailure(error:unknown,operation:'read'|'save',requestId:string){
 const cause=error as (Error&{status?:number;databaseCode?:string;databaseDetails?:string;databaseHint?:string})|null;
 const message=error instanceof Error?error.message:'';
 const databaseCode=typeof cause?.databaseCode==='string'&&/^[A-Z0-9]{4,8}$/.test(cause.databaseCode)?cause.databaseCode:'unknown';
 const databaseStatus=Number.isInteger(cause?.status)?cause?.status:'unknown';
 const rpcCode=/^CAREERS_[A-Z0-9_]{1,80}$/.test(message)?message:null;
 // PostgREST's message/details/hint are needed to diagnose database constraint and
 // cardinality failures. Capture them server-side for SQLSTATE 21000 only; never
 // include them in the HTTP response sent to the admin browser.
 const cardinalityDiagnostic=databaseCode==='21000'?{
  databaseMessage:message.slice(0,1000),
  databaseDetails:typeof cause?.databaseDetails==='string'?cause.databaseDetails.slice(0,1000):null,
  databaseHint:typeof cause?.databaseHint==='string'?cause.databaseHint.slice(0,1000):null,
 }:{};
 console.error('[careers-admin]',{requestId,operation,projectRef:projectRef(),databaseStatus,databaseCode,rpcCode,...cardinalityDiagnostic});
 if(message==='CAREERS_REFRESH_BUSY'||message==='CAREERS_PROVIDER_DISABLED')return send({code:message,requestId},409,requestId);
 if(message==='CAREERS_SETTINGS_CHANGED')return send({code:message,operation,requestId},409,requestId);
 if(message==='CAREERS_FORBIDDEN')return send({code:'CAREERS_ADMIN_FORBIDDEN',operation,requestId},403,requestId);
 if(message==='CAREERS_REASON_REQUIRED')return send({code:'CAREERS_REASON_REQUIRED',operation,requestId},400,requestId);
 if(message==='CAREERS_NOT_FOUND')return send({code:'CAREERS_REVIEW_NOT_FOUND',operation,requestId},404,requestId);
 if(databaseCode==='PGRST202'||databaseCode==='42883')return send({code:'CAREERS_ADMIN_RPC_UNAVAILABLE',operation,requestId},503,requestId);
 if(databaseCode==='42501')return send({code:'CAREERS_ADMIN_RPC_PERMISSION_DENIED',operation,requestId},503,requestId);
 return send({code:operation==='read'?'CAREERS_ADMIN_READ_FAILED':'CAREERS_ADMIN_SAVE_FAILED',operation,requestId,databaseStatus},503,requestId);
}
function deployment(){
 const context=process.env.CAREERS_BUILD_CONTEXT?.trim()||process.env.CONTEXT?.trim()||'';
 const stagingContext=context==='branch-deploy'||context==='deploy-preview'||process.env.NODE_ENV==='development';
 return {operationsEnabled:operationsEnabled(),stagingAccessConfigured:process.env.CAREERS_STAGING_ACCESS==='true'&&stagingContext,databaseProject:projectRef(),
  context:context|| (process.env.NODE_ENV==='development'?'development':'unknown')};
}
export async function GET(request:Request){
 const requestId=requestCorrelationId(request);
 let context:ManagementContext|null;
 try{context=await getManagementContext(request);}
 catch(error){return safeFailure(error,'read',requestId);}
 if(!isSuperAdmin(context))return send({code:'SUPER_ADMIN_REQUIRED',operation:'read',requestId},403,requestId);
 if(!context.aal2)return send({code:'MFA_REQUIRED',operation:'read',requestId},403,requestId);
 try{
  const result=await adminRpc<Record<string,unknown>>('careers_admin',{p_actor:context.userId});
  if(!result||typeof result!=='object'||!result.settings||!result.stats)throw new Error('CAREERS_ADMIN_INVALID_RESPONSE');
  return send({...result,configuration:providers(),deployment:deployment(),requestId},200,requestId);
 }catch(error){return safeFailure(error,'read',requestId);}
}
export async function POST(request:Request){
 const requestId=requestCorrelationId(request);
 if(!isAllowedMutationOrigin(request))return send({code:'INVALID_ORIGIN',operation:'save',requestId},403,requestId);
 let context:ManagementContext|null;
 try{context=await getManagementContext(request);}
 catch(error){return safeFailure(error,'save',requestId);}
 if(!isSuperAdmin(context))return send({code:'SUPER_ADMIN_REQUIRED',operation:'save',requestId},403,requestId);
 if(!context.aal2)return send({code:'MFA_REQUIRED',operation:'save',requestId},403,requestId);
 const body=input.safeParse(await request.json().catch(()=>null));
 if(!body.success)return send({code:'INVALID_REQUEST',operation:'save',requestId,fields:[...new Set(body.error.issues.flatMap(issue=>issue.path.map(String)))]},400,requestId);
 const update=body.data;
 if('settings' in update&&update.settings.available_free_limit!==undefined&&update.settings.available_paid_limit!==undefined&&
  update.settings.available_free_limit>update.settings.available_paid_limit)
  return send({code:'INVALID_REQUEST',operation:'save',requestId,fields:['available_paid_limit']},400,requestId);
 try{
  if('refresh' in update){
   const {provider,country,term}=update.refresh;
   if(!providerConfigured(provider))return send({code:'CAREERS_PROVIDER_KEY_MISSING',requestId},409,requestId);
   const args={p_actor:context.userId,p_provider:provider,p_country:country,p_term:term,p_reason:update.reason};
   const lease=await adminRpc<{lease:string;timeout:number}>('careers_available_refresh',args);
   let batch:{jobs:unknown[];rejected:number;rejectionReasons:Record<string,number>}|null=null;
   let providerError:string|null=null;
   try{batch=await refreshAvailableInventory(provider,country,term,lease.timeout);}
   catch(error){providerError=error instanceof Error&&error.message==='CAREERS_PROVIDER_QUOTA'?'CAREERS_PROVIDER_QUOTA':providerFailureCode(error);}
   const inventoryResult=await adminRpc<Record<string,unknown>>('careers_available_refresh',{
    ...args,p_lease:lease.lease,p_jobs:batch?.jobs??null,p_rejected:batch?.rejected??0,p_error:providerError,
   });
   if(providerError){
    const status=providerError==='CAREERS_PROVIDER_QUOTA'||providerError==='CAREERS_PROVIDER_RATE_LIMIT'?429:
     providerError==='CAREERS_PROVIDER_AUTH'?502:providerError==='CAREERS_PROVIDER_TIMEOUT'?504:502;
    return send({code:providerError,requestId},status,requestId);
   }
   const newCount=Number(inventoryResult.new)||0,duplicates=Number(inventoryResult.duplicates)||0,
    expired=Number(inventoryResult.expired)||0,rejected=Number(inventoryResult.rejected)||0;
   const inventoryRefresh={...inventoryResult,retrieved:newCount+duplicates+expired+rejected,
    stored:newCount+duplicates,rejectionReasons:{...(batch?.rejectionReasons||{}),...(rejected>(batch?.rejected||0)?{database_validation:rejected-(batch?.rejected||0)}:{})}};
   const result=await adminRpc<Record<string,unknown>>('careers_admin',{p_actor:context.userId});
   revalidateTag('careers-public');
   return send({...result,inventoryRefresh,configuration:providers(),deployment:deployment(),requestId},200,requestId);
  }
  const result=await adminRpc<Record<string,unknown>>('careers_admin',{p_actor:context.userId,p_reason:update.reason,
   ...('settings'in update?{p_config:update.settings}:{p_review:update.review,p_moderation:update.moderation})});
  if(!result||typeof result!=='object'||!result.settings||!result.stats)throw new Error('CAREERS_ADMIN_INVALID_RESPONSE');
  revalidateTag('careers-public');return send({...result,configuration:providers(),deployment:deployment(),requestId},200,requestId);
 }catch(error){return safeFailure(error,'save',requestId);}
}
