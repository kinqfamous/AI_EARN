import { createHash, randomBytes } from 'node:crypto';
import { adminRpc, noStoreHeaders } from '@/lib/admin/auth';
import { blogIdPattern } from '@/lib/blog/engagement-api';

export const dynamic = 'force-dynamic';
const cookieName = 'aiearn_blog_viewer';
const headers = () => ({ ...noStoreHeaders(), 'Cache-Control': 'private, no-store, max-age=0' });
const cookieToken = (request: Request) => request.headers.get('cookie')?.match(new RegExp(`(?:^|;\\s*)${cookieName}=([0-9a-f]{64})(?:;|$)`))?.[1] ?? null;
const setCookie = (token: string) => `${cookieName}=${token}; Path=/api/blog/views; HttpOnly; SameSite=Lax${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;

function articleId(request: Request) {
  const id = new URL(request.url).searchParams.get('article');
  return id && blogIdPattern.test(id) ? id : null;
}

export async function GET(request: Request) {
  const article = articleId(request);
  if (!article) return Response.json({ code: 'BLOG_BAD_REQUEST' }, { status: 400, headers: headers() });
  try {
    const views = await adminRpc<number>('blog_public_view_count', { p_article: article });
    const token = cookieToken(request);
    return Response.json({ views }, { headers: { ...headers(), ...(token ? {} : { 'Set-Cookie': setCookie(randomBytes(32).toString('hex')) }) } });
  } catch {
    return Response.json({ code: 'BLOG_UNAVAILABLE' }, { status: 503, headers: headers() });
  }
}

export async function POST(request: Request) {
  const article = articleId(request);
  if (!article) return Response.json({ code: 'BLOG_BAD_REQUEST' }, { status: 400, headers: headers() });
  const token = cookieToken(request);
  if (!token) return Response.json({ code: 'BLOG_VIEW_SESSION_REQUIRED' }, { status: 403, headers: headers() });
  const visitorHash = createHash('sha256').update(token).digest('hex');
  try {
    const views = await adminRpc<number>('record_blog_view', { p_article: article, p_visitor_hash: visitorHash });
    return Response.json({ views }, { headers: {
      ...headers(),
    } });
  } catch {
    return Response.json({ code: 'BLOG_UNAVAILABLE' }, { status: 503, headers: headers() });
  }
}
