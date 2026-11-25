import 'server-only';
import { adminRpc } from '@/lib/admin/auth';
import { createClient } from '@supabase/supabase-js';
import { deadlineSignal } from '@/lib/security/request-deadline';
import { supabasePublicApiConfig } from '@/lib/public-api';
import { careerProfile,type CareerProfile } from './schema';
import type { Provider } from './matching';

type State='coming_soon'|'live'|'maintenance';
export type CareerRead={state:State;availableJobsEnabled?:boolean;registered:boolean;entitled:boolean;balance:string;fees:{registration:number;cv:number;scan:number};
 tier:string;limit:number;providers:Record<Provider,boolean>;requestTimeout:number;pdfBytes:number;pdfPages:number;data:unknown};
export function careersRead(user:string,section:string,offset=0,filter='',id:string|null=null,query='') {
 return adminRpc<CareerRead>('careers_read',{p_user:user,p_section:section,p_offset:offset,p_filter:filter,p_action_id:id,p_query:query});
}
export function stagingAccess(user:string) {
 return process.env.CAREERS_STAGING_ACCESS==='true' &&
  (process.env.CAREERS_BUILD_CONTEXT==='branch-deploy'||process.env.CAREERS_BUILD_CONTEXT==='deploy-preview'||process.env.NODE_ENV==='development') &&
  (process.env.CAREERS_STAGING_TESTERS||'').split(',').map(x=>x.trim()).includes(user);
}
export function operationsEnabled() {
 return process.env.CAREERS_OPERATIONS_ENABLED==='true' || process.env.NODE_ENV==='development';
}
export function requireCareerProfile(value:unknown):CareerProfile {
 const profile=careerProfile.safeParse(value);
 if(!profile.success)throw new Error('CAREERS_PROFILE_REQUIRED');
 return profile.data;
}
export function careerStorage() {
 const config=supabasePublicApiConfig();
 return createClient(config.supabaseUrl,config.serviceKey,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(input,init)=>fetch(input,{...init,signal:deadlineSignal(9000,init?.signal)})}}).storage.from('careers-cvs');
}
export async function careerFile(user:string,action:string,path:string|null=null,digest:string|null=null,testing=false) {
 return adminRpc<{paths?:string[];duplicate?:boolean}>('careers_file',{p_user:user,p_action:action,p_path:path,p_digest:digest,p_testing:testing});
}
export async function clearPendingFiles(user:string,paths:string[] = []) {
 const storage=careerStorage();
 for(const path of paths) {
  const response=await storage.remove([path]);
  if(!response.error)await careerFile(user,'purged',path).catch(()=>{});
 }
}
