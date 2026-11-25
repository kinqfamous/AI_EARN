import {adminRpc,noStoreHeaders} from '@/lib/admin/auth';
import {requireUser} from '@/lib/public-api';
import {isAllowedMutationOrigin} from '@/lib/security/request-origin';
import {operationsEnabled,stagingAccess} from '@/lib/careers/server';

export const dynamic='force-dynamic';
const send=(data:unknown,status=200)=>Response.json(data,{status,headers:noStoreHeaders()});

async function browse(request:Request){
 if(!isAllowedMutationOrigin(request))return send({code:'INVALID_ORIGIN'},403);
 const user=await requireUser(request).catch(()=>null);
 if(!user)return send({code:'AUTH_REQUIRED'},401);
 const testing=stagingAccess(user);
 if(!testing&&!operationsEnabled())return send({code:'CAREERS_UNAVAILABLE'},503);
 try{
  return send(await adminRpc('careers_available_jobs',{
   p_user:user,p_testing:testing,p_allocate:true,
  }));
 }catch(error){
  const code=error instanceof Error?error.message:'';
  if(code==='CAREERS_RESTRICTED')return send({code},403);
  if(code==='CAREERS_UNAVAILABLE')return send({code},503);
  return send({code:'CAREERS_AVAILABLE_LOAD_FAILED'},503);
 }
}
export const POST=(request:Request)=>browse(request);
export const GET=()=>send({code:'METHOD_NOT_ALLOWED'},405);
