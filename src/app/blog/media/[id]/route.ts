import { adminRpc } from '@/lib/admin/auth';
import { blogId } from '@/lib/blog/schema';
import { renderBlogMedia, type BlogMedia } from '@/lib/blog/media';

export const dynamic='force-dynamic';
export const runtime='nodejs';

export async function GET(request:Request,{params}:{params:{id:string}}) {
  const id=blogId.safeParse(params.id);
  const failure=(status:number)=>new Response(null,{status,headers:{'Cache-Control':'no-store'}});
  if (!id.success) return failure(404);
  try {
    const media=await adminRpc<BlogMedia|null>('blog_media_public',{p_id:id.data});
    return media?await renderBlogMedia(request,media,true):failure(404);
  } catch { return failure(503); }
}
