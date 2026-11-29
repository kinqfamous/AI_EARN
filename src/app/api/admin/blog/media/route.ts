import { randomUUID } from 'node:crypto';
import { adminRpc } from '@/lib/admin/auth';
import { blogId } from '@/lib/blog/schema';
import { blogAdminAccess, blogAdminResponse, blogAdminFailure, readBlogBytes } from '@/lib/blog/admin';
import { blogMediaLimit, optimizeBlogImage, removeBlogMedia, uploadBlogMedia } from '@/lib/blog/media';

export const dynamic='force-dynamic';
export const runtime='nodejs';

export async function GET(request:Request) {
  const actor=await blogAdminAccess(request);
  if (actor instanceof Response) return actor;
  const params=new URL(request.url).searchParams;
  const page=Number(params.get('page')??'1');
  if (!Number.isInteger(page)||page<1||page>10000) return blogAdminResponse({code:'BLOG_INVALID_REQUEST'},400);
  try { return blogAdminResponse(await adminRpc('blog_media_admin',{
    p_actor:actor.userId,p_action:'list',p_page:page,p_orphaned:params.get('orphaned')==='1',
  })); }
  catch (error) { return blogAdminFailure(error); }
}

export async function POST(request:Request) {
  const actor=await blogAdminAccess(request,true);
  if (actor instanceof Response) return actor;
  const contentType=request.headers.get('content-type');
  if (!contentType?.startsWith('multipart/form-data;')) return blogAdminResponse({code:'BLOG_INVALID_REQUEST'},400);
  let file:FormDataEntryValue|null;
  try {
    const body=await readBlogBytes(request,blogMediaLimit+64_000);
    const form=await new Response(new Uint8Array(body),{headers:{'Content-Type':contentType}}).formData();
    file=form.get('file');
  } catch (error) {
    return blogAdminResponse({code:'BLOG_INVALID_REQUEST'},error instanceof Error&&error.message==='BLOG_REQUEST_TOO_LARGE'?413:400);
  }
  if (!file||typeof file==='string'||file.size>blogMediaLimit) return blogAdminResponse({code:'BLOG_INVALID_MEDIA'},400);
  try {
    const image=await optimizeBlogImage(Buffer.from(await file.arrayBuffer()));
    const id=randomUUID();
    await adminRpc('blog_media_admin',{
      p_actor:actor.userId,p_action:'reserve',p_id:id,p_mime:'image/webp',p_width:image.width,p_height:image.height,
    });
    await uploadBlogMedia(id,image.data);
    await adminRpc('blog_media_admin',{p_actor:actor.userId,p_action:'ready',p_id:id});
    return blogAdminResponse({id,url:'/blog/media/'+id,width:image.width,height:image.height},201);
  } catch (error) { return blogAdminFailure(error); }
}

export async function DELETE(request:Request) {
  const actor=await blogAdminAccess(request,true);
  if (actor instanceof Response) return actor;
  const id=blogId.safeParse(new URL(request.url).searchParams.get('id'));
  if (!id.success) return blogAdminResponse({code:'BLOG_INVALID_REQUEST'},400);
  try {
    const args={p_actor:actor.userId,p_id:id.data};
    await adminRpc('blog_media_admin',{...args,p_action:'remove'});
    await removeBlogMedia(id.data);
    await adminRpc('blog_media_admin',{...args,p_action:'removed'});
    return blogAdminResponse({deleted:true});
  } catch (error) { return blogAdminFailure(error); }
}
