import {z} from 'zod';
import {adminDbConfig,adminRpc,getManagementContext,isSuperAdmin,noStoreHeaders} from '@/lib/admin/auth';
import type {ManagementContext} from '@/lib/admin/auth';
import {isAllowedMutationOrigin} from '@/lib/security/request-origin';
import {providerConfigured} from '@/lib/careers/providers';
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
 pdf_bytes:z.number().int().min(1024).max(8388608),pdf_pages:z.number().int().min(1).max(30),
});
const input=z.union([
 z.object({settings,reason:z.string().trim().min(8).max(250)}),
 z.object({review:operationId,moderation:z.enum(['approved','pending','invalid']),reason:z.string().trim().min(8).max(250)}),
]);
const providers=()=>Object.fromEntries((['jooble','himalayas'] as const).map(p=>[p,{configured:providerConfigured(p)}]));
function projectRef(){try{return new URL(adminDbConfig().url).hostname.split('.')[0]||'unknown';}catch{return 'unknown';}}
function safeFailure(error:unknown,operation:'read'|'save',requestId:string){
 const cause=error as (Error&{status?:number;databaseCode?:string})|null;
 const message=error instanceof Error?error.message:'';
 const databaseCode=typeof cause?.databaseCode==='string'&&/^[A-Z0-9]{4,8}$/.test(cause.databaseCode)?cause.databaseCode:'unknown';
 const databaseStatus=Number.isInteger(cause?.status)?cause?.status:'unknown';
 const rpcCode=/^CAREERS_[A-Z0-9_]{1,80}$/.test(message)?message:null;
 console.error('[careers-admin]',{requestId,operation,projectRef:projectRef(),databaseStatus,databaseCode,rpcCode});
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
 try{
  const result=await adminRpc<Record<string,unknown>>('careers_admin',{p_actor:context.userId,p_reason:update.reason,
   ...('settings'in update?{p_config:update.settings}:{p_review:update.review,p_moderation:update.moderation})});
  if(!result||typeof result!=='object'||!result.settings||!result.stats)throw new Error('CAREERS_ADMIN_INVALID_RESPONSE');
  revalidateTag('careers-public');return send({...result,configuration:providers(),deployment:deployment(),requestId},200,requestId);
 }catch(error){return safeFailure(error,'save',requestId);}
}
