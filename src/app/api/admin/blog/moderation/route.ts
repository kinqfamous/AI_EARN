import { z } from 'zod';
import { adminSessionRpc, getManagementContext, isSuperAdmin } from '@/lib/admin/auth';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';
import { blogIdPattern, engagementFailure, engagementJson, readEngagementBody } from '@/lib/blog/engagement-api';

export const dynamic = 'force-dynamic';
const uuid=z.string().regex(blogIdPattern);
const reason=z.string().trim().min(8).max(250);
const mutation=z.union([
  z.object({action:z.enum(['approve','reject','hide','restore','delete','dismiss_reports']),commentId:uuid,reason}).strict(),
  z.object({action:z.literal('reply'),commentId:uuid,body:z.string().trim().min(2).max(2500),reason}).strict(),
  z.object({action:z.enum(['restrict','unrestrict']),userId:uuid,reason}).strict(),
  z.object({action:z.enum(['restrict','unrestrict']),username:z.string().trim().min(3).max(20).regex(/^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$/),reason}).strict(),
  z.object({action:z.literal('settings'),reason,moderation:z.enum(['manual','automatic']),likes_enabled:z.boolean(),comments_enabled:z.boolean()}).strict(),
]);

export async function GET(request: Request) {
  const context=await getManagementContext(request);
  if(!isSuperAdmin(context)||!context.aal2)return engagementJson({code:'BLOG_ADMIN_REQUIRED'},403);
  const params=new URL(request.url).searchParams;
  const input=z.object({
    page:z.string().regex(/^(0|[1-9]\d{0,3})$/).default('0'),
    q:z.string().trim().max(120).default(''),article:uuid.optional(),user:uuid.optional(),
    status:z.enum(['approved','pending','rejected','hidden','deleted','reported']).optional(),
    section:z.enum(['overview','list','read_settings']).default('list'),
  }).safeParse(Object.fromEntries(params));
  if(!input.success||Number(input.data.page)>5000)return engagementJson({code:'BLOG_BAD_REQUEST'},400);
  const {page,q,article,user,status,section}=input.data;
  try{
    return engagementJson(await adminSessionRpc(context,'admin_blog_moderation',{
      p_action:section,p_offset:Number(page)*20,p_query:q,p_article:article,p_user:user,p_status:status,
    }));
  }catch(error){return engagementFailure(error);}
}

export async function POST(request:Request){
  if(!isAllowedMutationOrigin(request))return engagementJson({code:'INVALID_ORIGIN'},403);
  const context=await getManagementContext(request);
  if(!isSuperAdmin(context)||!context.aal2)return engagementJson({code:'BLOG_ADMIN_REQUIRED'},403);
  const input=mutation.safeParse(await readEngagementBody(request));
  if(!input.success)return engagementJson({code:'BLOG_BAD_REQUEST'},400);
  const {action,...values}=input.data;
  try{
    return engagementJson(await adminSessionRpc(context,'admin_blog_moderation',{
      p_action:action,p_comment:'commentId' in values?values.commentId:null,
      p_user:'userId' in values?values.userId:null,p_input:values,
    }));
  }catch(error){return engagementFailure(error);}
}
