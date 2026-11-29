import 'server-only';
import { adminDb, noStoreHeaders } from '@/lib/admin/auth';
import { engagementMessages } from './engagement';

export const blogIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const engagementJson = (value: unknown, status = 200) => Response.json(value, { status, headers: noStoreHeaders() });

export function engagementFailure(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  const code = Object.hasOwn(engagementMessages, message) ? message : 'BLOG_UNAVAILABLE';
  const status = code === 'BLOG_NOT_FOUND' ? 404 : code === 'BLOG_RATE_LIMITED' ? 429
    : code === 'BLOG_SIGN_IN' ? 401 : ['BLOG_ACCOUNT_RESTRICTED','BLOG_ADMIN_REQUIRED','BLOG_COMMENT_RESTRICTED','BLOG_SELF_MODERATION'].includes(code) ? 403
    : ['BLOG_DUPLICATE_COMMENT','BLOG_COMMENTS_DISABLED','BLOG_LIKES_DISABLED','BLOG_MODERATION_CONFLICT'].includes(code) ? 409
    : code === 'BLOG_UNAVAILABLE' ? 503 : 400;
  return engagementJson({ code }, status);
}

export async function engagementRpc<T>(name: string, args: Record<string, unknown>, bearer?: string) {
  return adminDb<T>('rpc/' + name, {
    method: 'POST',
    body: JSON.stringify(args),
    headers: bearer ? { Authorization: 'Bearer ' + bearer } : undefined,
  });
}

export async function readEngagementBody(request: Request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  let size = 0;
  let body = '';
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(body + decoder.decode()) as unknown;
      size += chunk.value.byteLength;
      if (size > 16_000) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(chunk.value,{stream:true});
    }
  } catch { return null; }
}
