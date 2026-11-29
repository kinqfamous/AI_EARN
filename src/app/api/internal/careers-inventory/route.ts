import { timingSafeEqual } from 'node:crypto';
import { revalidateTag } from 'next/cache';
import { adminRpc } from '@/lib/admin/auth';
import { providerConfigured, refreshDailyInventory } from '@/lib/careers/providers';
import type { Provider } from '@/lib/careers/matching';

export const dynamic = 'force-dynamic';

function response(data: unknown, status = 200) {
 return Response.json(data,{ status, headers: { 'Cache-Control':'no-store' } });
}

export async function POST(request: Request) {
 const expected=process.env.CAREERS_INVENTORY_SCHEDULER_SECRET?.trim();
 const provided=request.headers.get('X-Careers-Scheduler-Secret') ?? '';
 if(process.env.CAREERS_INVENTORY_DAILY_ENABLED!=='true'||!expected||expected.length<32)
  return response({code:'SCHEDULER_DISABLED'},503);
 const candidate=Buffer.from(provided);
 const secret=Buffer.from(expected);
 if(candidate.length!==secret.length||!timingSafeEqual(candidate,secret))return response({code:'UNAUTHORIZED'},401);

 try {
  const lease=await adminRpc<{ lease?:string; day:string; timeout:number; providers?:Provider[]; skipped?:string }>(
   'careers_daily_inventory_claim',{},
  );
  if(!lease.lease||!lease.providers)return response({skipped:lease.skipped??'not_due'});
  const batches=await Promise.all(lease.providers.map(async provider=>({
   provider,
   batch:providerConfigured(provider)
    ? await refreshDailyInventory(provider,lease.day,lease.timeout)
    : {jobs:[],rejected:0,error:'CAREERS_PROVIDER_KEY_MISSING',warning:null},
  })));
  let count=0;
  let publicationFailures=0;
  for(const {provider,batch} of batches){
   let error=batch.warning??batch.error;
   let published=0;
   try{
    const result=await adminRpc<{published:number}>('careers_available_refresh',{
     p_actor:null,p_provider:provider,p_country:provider==='jooble'?'NG':'ZZ',p_term:'Daily inventory',
     p_reason:'Scheduled daily inventory',p_lease:lease.lease,p_jobs:batch.jobs,p_rejected:batch.rejected,p_error:batch.error,
    });
    published=result.published;
   }catch{
    publicationFailures++;
    error='CAREERS_PROVIDER_DATABASE';
   }
   await adminRpc('careers_daily_inventory_result',{
    p_lease:lease.lease,p_provider:provider,p_error:error,p_count:published,
   }).catch(()=>{publicationFailures++;});
   count+=published;
  }
  await adminRpc('careers_daily_inventory_result',{p_lease:lease.lease});
  if(count)(revalidateTag as (tag:string,profile:{expire:number})=>void)('careers-public',{expire:0});
  return response({day:lease.day,providers:batches.length,published:count,publicationFailures},publicationFailures?503:200);
 }catch{
  console.error('[careers-inventory]',{code:'DAILY_REFRESH_FAILED'});
  return response({code:'DAILY_REFRESH_FAILED'},503);
 }
}
