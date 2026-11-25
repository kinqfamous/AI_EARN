import {z} from 'zod';
import {adminRpc,getManagementContext,isSuperAdmin,noStoreHeaders} from '@/lib/admin/auth';
import {isAllowedMutationOrigin} from '@/lib/security/request-origin';
import {providerApproved,providerConfigured} from '@/lib/careers/providers';
import {fee,operationId} from '@/lib/careers/schema';
import {revalidateTag} from 'next/cache';
export const dynamic='force-dynamic';
const send=(data:unknown,status=200)=>Response.json(data,{status,headers:noStoreHeaders()});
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
const providers=()=>Object.fromEntries((['jooble','himalayas'] as const).map(p=>[p,{configured:providerConfigured(p),approved:providerApproved(p)}]));
export async function GET(request:Request){
 const context=await getManagementContext(request).catch(()=>null);
 if(!isSuperAdmin(context)||!context.aal2)return send({code:'MFA_SUPER_ADMIN_REQUIRED'},403);
 try{return send({...(await adminRpc<Record<string,unknown>>('careers_admin',{p_actor:context.userId})),configuration:providers()});}
 catch{return send({code:'CAREERS_ADMIN_UNAVAILABLE'},503);}
}
export async function POST(request:Request){
 if(!isAllowedMutationOrigin(request))return send({code:'INVALID_ORIGIN'},403);
 const context=await getManagementContext(request).catch(()=>null);
 if(!isSuperAdmin(context)||!context.aal2)return send({code:'MFA_SUPER_ADMIN_REQUIRED'},403);
 const body=input.safeParse(await request.json().catch(()=>null));
 if(!body.success)return send({code:'INVALID_REQUEST'},400);
 const update=body.data;
 if('settings'in update&&(update.settings.jooble_enabled&&!providerApproved('jooble')||
  update.settings.himalayas_enabled&&!providerApproved('himalayas')))return send({code:'PAID_PROVIDER_APPROVAL_REQUIRED'},409);
 try{
  const result=await adminRpc<Record<string,unknown>>('careers_admin',{p_actor:context.userId,p_reason:update.reason,
   ...('settings'in update?{p_config:update.settings}:{p_review:update.review,p_moderation:update.moderation})});
  revalidateTag('careers-public');return send({...result,configuration:providers()});
 }catch(error){
  return error instanceof Error&&error.message==='CAREERS_SETTINGS_CHANGED'?send({code:error.message},409):
   send({code:'CAREERS_ADMIN_UNAVAILABLE'},503);
 }
}
