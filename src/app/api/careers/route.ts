import { createHash } from 'node:crypto';
import { z } from 'zod';
import {revalidateTag} from 'next/cache';
import { adminRpc, noStoreHeaders } from '@/lib/admin/auth';
import { requireUser } from '@/lib/public-api';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';
import { careerProfile,registeredProfile,cvOptions,cvRecord,preferences,operationId,fee } from '@/lib/careers/schema';
import { careerFile,careerStorage,careersRead,clearPendingFiles,operationsEnabled,requireCareerProfile,stagingAccess } from '@/lib/careers/server';
import { providerSelection } from '@/lib/careers/matching';
import { providerConfigured,scanProviders } from '@/lib/careers/providers';
import { extractProfile,generateCV } from '@/lib/careers/ai';
export const dynamic='force-dynamic';
const response=(data:unknown,status=200)=>Response.json(data,{status,headers:noStoreHeaders()});
const actions=z.discriminatedUnion('action',[
 z.object({action:z.literal('draft'),profile:careerProfile,step:z.number().int().min(0).max(6)}),
 z.object({action:z.literal('register'),profile:registeredProfile,id:operationId,fee}),
 z.object({action:z.literal('generate'),options:cvOptions,id:operationId,fee,consent:z.literal(true)}),
 z.object({action:z.literal('scan'),preferences:preferences.optional(),id:operationId,fee}),
 z.object({action:z.literal('extract'),text:z.string().trim().min(50).max(24000),consent:z.literal(true)}),
 z.object({action:z.literal('edit_cv'),id:operationId,cv:cvRecord}),
 z.object({action:z.literal('delete_cv'),id:operationId}),
 z.object({action:z.literal('delete_profile'),confirm:z.literal(true)}),
 z.object({action:z.literal('job'),fingerprint:z.string().regex(/^[a-f0-9]{64}$/),status:z.enum(['discovered','saved','applied','interviewing','hired','rejected']),notes:z.string().max(2000)}),
 z.object({action:z.literal('feedback'),rating:z.number().int().min(1).max(5),body:z.string().trim().max(1000),consent:z.boolean()}),
]);
const errors:Record<string,number>={CAREERS_UNAVAILABLE:503,CAREERS_RESTRICTED:403,CAREERS_PROFILE_REQUIRED:409,CAREERS_INSUFFICIENT_DIAMONDS:409,
 CAREERS_FEE_CHANGED:409,CAREERS_BUSY:409,CAREERS_RATE_LIMIT:429,CAREERS_NOT_FOUND:404,CAREERS_OPERATION_CONFLICT:409,
 CAREERS_INVALID_UPLOAD:400,CAREERS_UPLOAD_EXPIRED:409,CAREERS_FEEDBACK_INELIGIBLE:403,CAREERS_UNSUPPORTED_COVERAGE:422,
 CAREERS_PROVIDERS_DISABLED:503,CAREERS_PROVIDER_KEY_MISSING:503,CAREERS_DEPLOYMENT_DISABLED:503,CAREERS_AI_UNAVAILABLE:503,CAREERS_INVALID_PAGE:400};
const failure=(error:unknown)=>{
 const code=error instanceof Error?error.message:'';
 return Object.prototype.hasOwnProperty.call(errors,code)?response({code},errors[code]):response({code:'CAREERS_REQUEST_UNAVAILABLE'},503);
};
const eligible=(state:string,testing:boolean)=>state!=='maintenance'&&(testing||(operationsEnabled()&&state==='live'));
const availability=(settings:Awaited<ReturnType<typeof careersRead>>,testing:boolean)=>({
 ...settings,available:eligible(settings.state,testing),
 providers:{jooble:settings.providers.jooble&&providerConfigured('jooble'),
  himalayas:settings.providers.himalayas&&providerConfigured('himalayas')},
});

export async function GET(request:Request) {
 const user=await requireUser(request).catch(()=>null);
 if(!user)return response({code:'AUTH_REQUIRED'},401);
 const args=new URL(request.url).searchParams;
 const section=args.get('section')||'discover', offset=Number(args.get('offset')||0), filter=args.get('filter')||'', id=args.get('id'), query=(args.get('q')||'').trim().slice(0,80);
 if(!['discover','profile','cv','jobs','feedback','operation','upload'].includes(section)||
  !Number.isInteger(offset)||offset<0||offset>10000||!['','discovered','saved','applied','interviewing','hired','rejected','expired'].includes(filter)||
  (id&&!operationId.safeParse(id).success))return response({code:'INVALID_REQUEST'},400);
 try {
  const testing=stagingAccess(user);
  const settings=await careersRead(user,section==='upload'?'profile':section,offset,filter,id,query);
  if(section==='upload'){
   const upload=z.object({upload:z.object({path:z.string()}).nullable()}).parse(settings.data).upload;
   if(!upload||!upload.path.startsWith(user+'/'))return response({code:'CAREERS_NOT_FOUND'},404);
   const signed=await careerStorage().createSignedUrl(upload.path,60,{download:'career-cv.pdf'});
   return signed.error?response({code:'CAREERS_REQUEST_UNAVAILABLE'},503):response({url:signed.data.signedUrl});
  }
  if(section==='profile'){
   const cleanup=await careerFile(user,'pending').catch(()=>null);
   if(cleanup?.paths?.length)await clearPendingFiles(user,cleanup.paths);
  }
  return response(availability(settings,testing));
 }catch(error){return failure(error);}
}

async function upload(request:Request,user:string,testing:boolean) {
 const settings=await careersRead(user,'profile');
 if(!eligible(settings.state,testing))return response({code:'CAREERS_UNAVAILABLE'},503);
 if(Number(request.headers.get('content-length')||0)>settings.pdfBytes+16000)return response({code:'CAREERS_INVALID_UPLOAD'},413);
 const form=await request.formData().catch(()=>null), file=form?.get('file');
 if(!(file instanceof File)||file.type!=='application/pdf'||!/\.pdf$/i.test(file.name)||file.size<8||file.size>settings.pdfBytes)return response({code:'CAREERS_INVALID_UPLOAD'},400);
 const registration=form?.get('registration');
 let register: {profile:z.infer<typeof registeredProfile>;id:string;fee:number}|null=null;
 if(registration!=null){
  try{register=z.object({profile:registeredProfile,id:operationId,fee}).parse(JSON.parse(String(registration)));}
  catch{return response({code:'INVALID_REQUEST'},400);}
 }
 if(!register&&!settings.registered)return response({code:'CAREERS_PROFILE_REQUIRED'},409);
 const data=Buffer.from(await file.arrayBuffer());
 if(!data.subarray(0,8).toString().startsWith('%PDF-'))return response({code:'CAREERS_INVALID_UPLOAD'},400);
 const pdf=await import('pdf-lib').then(m=>m.PDFDocument.load(data,{updateMetadata:false})).catch(()=>null);
 if(!pdf||pdf.getPageCount()<1||pdf.getPageCount()>settings.pdfPages)return response({code:'CAREERS_INVALID_UPLOAD'},400);
 const path=user+'/'+crypto.randomUUID()+'.pdf', digest=createHash('sha256').update(data).digest('hex');
 const ready=await careerFile(user,'prepare',path,digest,testing);
 if(ready.duplicate)return response({ok:true,duplicate:true});
 try {
  const result=await careerStorage().upload(path,data,{contentType:'application/pdf',upsert:false});
  if(result.error)throw new Error('CAREERS_UPLOAD_FAILED');
  const done=register?await adminRpc<{paths?:string[]}>('careers_register_upload',{
   p_user:user,p_id:register.id,p_profile:register.profile,p_fee:register.fee,p_path:path,p_testing:testing,
  }):await careerFile(user,'confirm',path,digest,testing);
  await clearPendingFiles(user,done.paths);
 }catch(error) {
  // A confirmed upload no longer has an uploading record, so retries cannot remove it.
  const cleanup=await careerFile(user,'failed',path).catch(()=>null);
  await clearPendingFiles(user,cleanup?.paths).catch(()=>{});
  throw error;
 }
 return response({ok:true});
}

export async function POST(request:Request) {
 if(!isAllowedMutationOrigin(request))return response({code:'INVALID_ORIGIN'},403);
 const user=await requireUser(request).catch(()=>null);
 if(!user)return response({code:'AUTH_REQUIRED'},401);
 const testing=stagingAccess(user);
 try {
  if(request.headers.get('content-type')?.startsWith('multipart/form-data'))return await upload(request,user,testing);
  if(Number(request.headers.get('content-length')||0)>80000)return response({code:'INVALID_REQUEST'},413);
  const raw=await request.text();
  let json:unknown=null;
  try{if(raw.length<=80000)json=JSON.parse(raw);}catch{}
  const parsed=actions.safeParse(json);
  if(!parsed.success)return response({code:'INVALID_REQUEST',message:parsed.error.issues[0]?.message},400);
  const body=parsed.data;
  if(body.action==='delete_profile'){
   const result=await careerFile(user,'delete_profile');
   await clearPendingFiles(user,result.paths);
   revalidateTag('careers-public');
   return response({ok:true});
  }
  if(!testing&&!operationsEnabled())return response({code:body.action==='scan'?'CAREERS_DEPLOYMENT_DISABLED':'CAREERS_UNAVAILABLE'},503);
  if(body.action==='register')return response(await adminRpc('careers_save_profile',{
   p_user:user,p_id:body.id,p_profile:body.profile,p_fee:body.fee,p_testing:testing,
  }));
  if(body.action==='extract'){
   if(!await adminRpc<boolean>('careers_allow_extraction',{p_user:user,p_testing:testing}))return response({code:'CAREERS_RATE_LIMIT'},429);
   return response({profile:await extractProfile(body.text)});
  }
  if(body.action!=='scan'&&body.action!=='generate'){
   const result=await adminRpc('careers_change',{p_user:user,p_action:body.action,p_payload:body,p_testing:testing});
   if(body.action==='feedback')revalidateTag('careers-public');
   return response(result);
  }
  const {state,providers,requestTimeout,data}=await careersRead(user,'discover');
  if(!eligible(state,testing))return response({code:'CAREERS_UNAVAILABLE'},503);
  const old=await careersRead(user,'operation',0,'',body.id);
  if(old.data)return response(old.data);
  const profile=requireCareerProfile(data);
  const selected=body.action==='scan'?(body.preferences||profile.preferences):profile.preferences;
  const coverage=providerSelection(profile,selected);
  const active=coverage.filter(provider=>providers[provider]);
  const enabled=active.filter(providerConfigured);
  if(body.action==='scan'&&!coverage.length)throw new Error('CAREERS_UNSUPPORTED_COVERAGE');
  if(body.action==='scan'&&!active.length)throw new Error('CAREERS_PROVIDERS_DISABLED');
  if(body.action==='scan'&&!enabled.length)throw new Error('CAREERS_PROVIDER_KEY_MISSING');
  const op=await adminRpc<{id:string;state:string;lease?:string}>('careers_begin',{
   p_user:user,p_id:body.id,p_kind:body.action==='scan'?'scan':'cv',p_fee:body.fee,p_testing:testing,
  });
  if(!op.lease)return response(op);
  let payload:unknown=null, partial=false, failed=false;
  let scanError:string|undefined;
  let liveInventory:Awaited<ReturnType<typeof scanProviders>>['liveInventory']=[];
  try{
   if(body.action==='generate')payload=await generateCV(profile,body.options);
   else{
    const result=await scanProviders(enabled,profile,selected,requestTimeout);
    payload=result.jobs;partial=result.partial||enabled.length!==coverage.length;failed=result.failed;
    scanError=result.errors[0]?.code;
    liveInventory=result.liveInventory;
   }
  }catch{failed=true;}
  const result=await adminRpc<{state:string;count?:number}>('careers_finish',{
   p_user:user,p_id:op.id,p_lease:op.lease,p_payload:payload,p_partial:partial,p_failed:failed,
  });
  if(liveInventory.length){
   await adminRpc<number>('careers_stock_himalayas',{p_jobs:liveInventory})
    .then(published=>console.info('[careers-scan-inventory]',{published}))
    .catch(()=>console.error('[careers-scan-inventory]',{code:'CAREERS_INVENTORY_STORE_FAILED'}));
  }
  if(body.action==='scan')console.info('[careers-scan-settlement]',{state:result.state,delivered:result.count,partial,scanError});
  return response(scanError?{...result,scanError}:result);
 }catch(error){return failure(error);}
}
