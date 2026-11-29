import { adminRpc } from '@/lib/admin/auth';
import { blogId } from '@/lib/blog/schema';
import { blogAdminAccess, blogAdminResponse, blogAdminFailure } from '@/lib/blog/admin';
import { renderBlogMedia, type BlogMedia } from '@/lib/blog/media';

export const dynamic='force-dynamic';
export const runtime='nodejs';

export async function GET(request:Request,{params}:{params:{id:string}}) {
  const actor=await blogAdminAccess(request);
  if (actor instanceof Response) return actor;
  const id=blogId.safeParse(params.id);
  if (!id.success) return blogAdminResponse({code:'BLOG_NOT_FOUND'},404);
  try {
    const media=await adminRpc<BlogMedia>('blog_media_admin',{p_actor:actor.userId,p_action:'read',p_id:id.data});
    return await renderBlogMedia(request,media,false);
  } catch (error) { return blogAdminFailure(error); }
}
