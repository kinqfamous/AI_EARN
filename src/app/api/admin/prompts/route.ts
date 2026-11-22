import { z } from 'zod';
import { revalidateTag } from 'next/cache';
import { adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';
import { generatePromptBatch } from '@/lib/prompts/generate';
import { generationEnabled, libraryEnabled, promptFailure, promptJson } from '@/lib/prompts/server';
import { canonicalSlug, promptFields, unsuitablePrompt } from '@/lib/prompts/validation';

export const dynamic = 'force-dynamic';
const settings = z.object({ generate:z.boolean(),auto_publish:z.boolean(),trending_announcements:z.boolean(),free_limit:z.number().int().min(1).max(20) });
const item = promptFields.extend({id:z.string().uuid().optional(),state:z.enum(['pending','published','archived','rejected']),featured:z.boolean(),indexable:z.boolean()});
const change = z.discriminatedUnion('action',[
  z.object({action:z.literal('generate'),data:z.object({}).optional().default({})}),
  z.object({action:z.literal('settings'),data:settings}),
  z.object({action:z.literal('write'),data:item}),
  z.object({action:z.literal('delete'),data:z.object({id:z.string().uuid()})}),
  z.object({action:z.literal('retry'),data:z.object({day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)})}),
]);
export async function GET(request: Request) {
  if (!libraryEnabled()) return promptJson('NOT_FOUND',404);
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return promptJson('SUPER_ADMIN_REQUIRED',403);
  const params = new URL(request.url).searchParams;
  const offset = Number(params.get('offset')??0);
  if (!Number.isInteger(offset) || offset<0 || offset>10000) return promptJson('INVALID_FILTER',400);
  try {
    const result = await adminRpc<Record<string,unknown>>('prompt_library_admin',{
      p_actor:context.userId,p_action:'read',p_data:{query:(params.get('q')??'').slice(0,120),state:params.get('state')||null,offset},
    });
    const deploymentContext = process.env.CONTEXT ?? 'unknown';
    return Response.json({...result,generationEnabled:generationEnabled(),schedule:{cron:'0 0 * * *',timezone:'UTC',
      automaticRunsSupported:deploymentContext==='production',deploymentContext}}, {headers:noStoreHeaders()});
  } catch (error) { return promptFailure(error); }
}
export async function POST(request: Request) {
  if (!libraryEnabled()) return promptJson('NOT_FOUND',404);
  if (!isAllowedMutationOrigin(request)) return promptJson('INVALID_ORIGIN',403);
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context) || !context.aal2) return promptJson('SUPER_ADMIN_MFA_REQUIRED',403,'Administrator MFA is required.');
  const parsed = change.safeParse(await request.json().catch(()=>null));
  if (!parsed.success) return promptJson('INVALID_REQUEST',400,'Check the prompt fields and try again.');
  try {
    const {action,data}=parsed.data;
    if (action==='generate') {
      if (!generationEnabled()) return promptJson('GENERATION_DISABLED',409,'Generation is disabled for this deployment.');
      const day=new Date().toISOString().slice(0,10);
      const result=await generatePromptBatch(day,context.userId);
      revalidateTag('prompt-library');
      return Response.json({...result,day},{headers:noStoreHeaders()});
    }
    if (action==='retry') {
      if (!generationEnabled()) return promptJson('GENERATION_DISABLED',409,'Generation is disabled for this deployment.');
      const result = await generatePromptBatch(data.day,context.userId);
      return Response.json(result,{headers:noStoreHeaders()});
    }
    if (action==='write' && unsuitablePrompt(data)) return promptJson('UNSUITABLE_PROMPT',400,'This prompt asks for an unsupported or unsafe action.');
    const payload = action==='write' ? {...data,slug:`${canonicalSlug(data.title)}-${crypto.randomUUID().slice(0,8)}`} : data;
    const result = await adminRpc('prompt_library_admin',{p_actor:context.userId,p_action:action,p_data:payload});
    revalidateTag('prompt-library');
    return Response.json(result,{headers:noStoreHeaders()});
  } catch (error) { return promptFailure(error); }
}
