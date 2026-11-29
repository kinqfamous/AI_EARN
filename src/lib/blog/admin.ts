import 'server-only';
import { getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

export const blogAdminResponse = (data:unknown,status=200) =>
  Response.json(data,{status,headers:{...noStoreHeaders(),'X-Robots-Tag':'noindex, nofollow'}});

export async function blogAdminAccess(request:Request, mutation=false) {
  if (mutation&&!isAllowedMutationOrigin(request)) return blogAdminResponse({code:'INVALID_ORIGIN'},403);
  const actor=await getManagementContext(request).catch(()=>null);
  if (!isSuperAdmin(actor)) return blogAdminResponse({code:'SUPER_ADMIN_REQUIRED'},403);
  if (!actor.aal2) return blogAdminResponse({code:'MFA_REQUIRED'},403);
  return actor;
}

const expectedFailures:Record<string,number> = {
  BLOG_FORBIDDEN:403,BLOG_NOT_FOUND:404,BLOG_INVALID_ARTICLE:400,BLOG_INVALID_REQUEST:400,
  BLOG_INVALID_REFERENCE:400,BLOG_INVALID_MEDIA:400,BLOG_INCOMPLETE_ARTICLE:400,BLOG_FUTURE_DATE_REQUIRED:400,
  BLOG_TAXONOMY_IN_USE:409,BLOG_SLUG_TAKEN:409,BLOG_REVISION_CONFLICT:409,BLOG_UNPUBLISH_BEFORE_SCHEDULE:409,
  BLOG_MEDIA_UPLOAD_ACTIVE:409,BLOG_MEDIA_IN_USE:409,
};

export function blogAdminFailure(error:unknown) {
  const code=error instanceof Error?error.message:'';
  if (Object.hasOwn(expectedFailures,code)) return blogAdminResponse({code},expectedFailures[code]);
  console.error('[blog-admin]',{databaseCode:(error as {databaseCode?:string}|null)?.databaseCode});
  return blogAdminResponse({code:'BLOG_UNAVAILABLE'},503);
}

export async function readBlogBytes(request:Request,limit:number) {
  if (Number(request.headers.get('content-length'))>limit||!request.body) throw new Error('BLOG_REQUEST_TOO_LARGE');
  const reader=request.body.getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) return Buffer.concat(chunks,size);
      if ((size+=value.byteLength)>limit) {
        await reader.cancel().catch(()=>null);
        throw new Error('BLOG_REQUEST_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}
