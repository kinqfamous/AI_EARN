import { z } from 'zod';
import { getVerifiedSession } from '@/lib/admin/auth';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';
import { blogIdPattern, engagementFailure, engagementJson, engagementRpc, readEngagementBody } from '@/lib/blog/engagement-api';
import type { EngagementPage } from '@/lib/blog/engagement';

export const dynamic = 'force-dynamic';

const uuid = z.string().regex(blogIdPattern);
const mutation = z.discriminatedUnion('action',[
  z.object({ action:z.literal('like'), articleId:uuid, enabled:z.boolean() }).strict(),
  z.object({ action:z.literal('post'), articleId:uuid, commentId:uuid.optional(), body:z.string().trim().min(2).max(2500) }).strict(),
  z.object({ action:z.literal('edit'), articleId:uuid, commentId:uuid, body:z.string().trim().min(2).max(2500) }).strict(),
  z.object({ action:z.literal('delete'), articleId:uuid, commentId:uuid }).strict(),
  z.object({ action:z.literal('report'), articleId:uuid, commentId:uuid, body:z.string().trim().min(3).max(350) }).strict(),
]);

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('article');
  const parent = searchParams.get('parent');
  const page = searchParams.get('page') ?? '0';
  if (!id || !blogIdPattern.test(id) || (parent !== null && !blogIdPattern.test(parent)) || !/^(0|[1-9]\d{0,3})$/.test(page)) {
    return engagementJson({ code:'BLOG_BAD_REQUEST' },400);
  }
  const session = request.headers.has('authorization') ? await getVerifiedSession(request) : null;
  try {
    return engagementJson(await engagementRpc<EngagementPage>('get_blog_engagement',{
      p_article:id,p_parent:parent,p_offset:Number(page)*10,p_include_private:Boolean(session),
    },session?.bearer));
  } catch (error) { return engagementFailure(error); }
}

export async function POST(request: Request) {
  if (!isAllowedMutationOrigin(request)) return engagementJson({ code:'INVALID_ORIGIN' },403);
  const session = await getVerifiedSession(request);
  if (!session) return engagementJson({ code:'BLOG_SIGN_IN' },401);
  const parsed = mutation.safeParse(await readEngagementBody(request));
  if (!parsed.success) return engagementJson({ code:'BLOG_BAD_REQUEST' },400);
  const data = parsed.data;
  try {
    return engagementJson(await engagementRpc('mutate_blog_engagement',{
      p_article:data.articleId,p_action:data.action,p_comment:'commentId' in data ? data.commentId : null,
      p_enabled:'enabled' in data ? data.enabled : null,p_body:'body' in data ? data.body : null,
    },session.bearer));
  } catch(error) { return engagementFailure(error); }
}
