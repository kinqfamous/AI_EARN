import {adminRpc,noStoreHeaders} from '@/lib/admin/auth';
import {requireUser} from '@/lib/public-api';
import {isAllowedMutationOrigin} from '@/lib/security/request-origin';
import {requestCorrelationId} from '@/lib/supabase/server-auth';
import {operationsEnabled,stagingAccess} from '@/lib/careers/server';

export const dynamic='force-dynamic';
const send=(data:unknown,status=200)=>Response.json(data,{status,headers:noStoreHeaders()});

async function browse(request:Request){
 if(!isAllowedMutationOrigin(request))return send({code:'INVALID_ORIGIN'},403);
 const user=await requireUser(request).catch(()=>null);
 if(!user)return send({code:'AUTH_REQUIRED'},401);
 const testing=stagingAccess(user);
 if(!testing&&!operationsEnabled())return send({code:'CAREERS_DEPLOYMENT_DISABLED'},503);
 try{
  return send(await adminRpc('careers_available_jobs',{
   p_user:user,p_testing:testing,p_allocate:true,
  }));
 }catch(error){
  const code=error instanceof Error?error.message:'';
  if(code==='CAREERS_RESTRICTED')return send({code},403);
  if(code==='CAREERS_UNAVAILABLE')return send({code},503);
  const requestId=requestCorrelationId(request);
  const cause=error as {databaseCode?:unknown;status?:unknown}|null;
  const databaseCode=typeof cause?.databaseCode==='string'&&/^[A-Z0-9]{4,8}$/.test(cause.databaseCode)?cause.databaseCode:undefined;
  console.error('[careers-available]',{requestId,databaseCode,status:Number.isInteger(cause?.status)?cause?.status:undefined});
  return send({code:'CAREERS_AVAILABLE_LOAD_FAILED',requestId},503);
 }
}
export const POST=(request:Request)=>browse(request);
export const GET=()=>send({code:'METHOD_NOT_ALLOWED'},405);
