import { NextRequest, NextResponse } from 'next/server';
import { checkMutationOrigin } from '@/lib/security/request-origin';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const scannerPaths = new Set(['/wp-admin/install.php', '/wp-login.php', '/xmlrpc.php']);

export async function middleware(request: NextRequest) {
  // Defense in depth for direct Next.js hosts or a missing static redirect.
  if (scannerPaths.has(request.nextUrl.pathname)) return new NextResponse('Not found.', {
    status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=300' },
  });
  const isApiRequest = request.nextUrl.pathname.startsWith('/api/');
  const suppliedCorrelationId = request.headers.get('x-correlation-id') || request.headers.get('x-nf-request-id');
  const correlationId = !isApiRequest ? '' : (
    suppliedCorrelationId && /^[0-9a-f-]{36}$/i.test(suppliedCorrelationId)
      ? suppliedCorrelationId : globalThis.crypto.randomUUID()
  );
  const forwardedHeaders = new Headers(request.headers);
  if (isApiRequest) forwardedHeaders.set('x-correlation-id', correlationId);
  const correlationHeaders: Record<string, string> = {};
  if (isApiRequest) correlationHeaders['X-Correlation-ID'] = correlationId;
  // Only public reporting routes bypass stale-token checks.
  const publicRoadmapRead = ['GET', 'HEAD'].includes(request.method) &&
    ['/roadmap', '/api/public/roadmap/supply', '/api/public/roadmap/ecosystem-stats'].includes(request.nextUrl.pathname);
  const isHeliusWebhook = request.nextUrl.pathname === '/api/webhooks/helius';
  const freshLoginAfter = Number(process.env.AUTH_FRESH_LOGIN_AFTER || process.env.NEXT_PUBLIC_AUTH_FRESH_LOGIN_AFTER || 0);
  const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (request.nextUrl.pathname.startsWith('/api/') && !publicRoadmapRead && freshLoginAfter > 0 && bearer && bearer !== process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const part = (bearer.split('.')[1] || '').replace(/-/g, '+').replace(/_/g, '/');
      const normalized = part + '='.repeat((4 - part.length % 4) % 4);
      const claims = JSON.parse(atob(normalized)) as { iat?: unknown };
      if (typeof claims.iat !== 'number' || claims.iat < freshLoginAfter) {
        return NextResponse.json({ code: 'FRESH_LOGIN_REQUIRED', message: 'Sign in again to continue.' }, { status: 401, headers: { 'Cache-Control': 'no-store', ...correlationHeaders } });
      }
    } catch {
      return NextResponse.json({ code: 'FRESH_LOGIN_REQUIRED', message: 'Sign in again to continue.' }, { status: 401, headers: { 'Cache-Control': 'no-store', ...correlationHeaders } });
    }
  }
  const mutationOrigin = request.nextUrl.pathname.startsWith('/api/') && !isHeliusWebhook && MUTATING_METHODS.has(request.method)
    ? checkMutationOrigin(request) : { allowed: true as const };
  if (!mutationOrigin.allowed) {
    console.warn('[request-origin-rejected]', { diagnosticId: correlationId, path: request.nextUrl.pathname, reason: mutationOrigin.reason, hasOrigin: Boolean(request.headers.get('origin')), hasReferer: Boolean(request.headers.get('referer')), hasHost: Boolean(request.headers.get('host')) });
    if (request.nextUrl.pathname.startsWith('/api/diamond-flip') || request.nextUrl.pathname.startsWith('/api/admin/diamond-flip')) {
      return NextResponse.json({ code: 'INVALID_ORIGIN', message: 'Unable to verify this request. Please refresh the page and try again.', requestProcessed: false, diagnosticId: correlationId }, { status: 403, headers: { 'Cache-Control': 'no-store', ...correlationHeaders } });
    }
    return NextResponse.json({ code: 'CROSS_ORIGIN_REQUEST_REJECTED' }, { status: 403, headers: { 'Cache-Control': 'no-store', ...correlationHeaders } });
  }

  const blogRedirect = ['GET','HEAD'].includes(request.method) ? await resolveBlogRedirect(request.nextUrl.pathname) : null;
  const response = blogRedirect
    ? NextResponse.redirect(new URL('/blog/' + blogRedirect, request.url), 301)
    : isApiRequest
    ? NextResponse.next({ request: { headers: forwardedHeaders } })
    : NextResponse.next();
  if (isApiRequest) response.headers.set('X-Correlation-ID', correlationId);
  const context = process.env.CONTEXT?.trim() || process.env.AI_EARN_OPERATIONS_BUILD_CONTEXT?.trim();
  const host = request.headers.get('host')?.split(':',1)[0].toLowerCase().replace(/\.$/,'');
  const isNetlifyAlias = host?.endsWith('.netlify.app') || request.nextUrl.hostname.endsWith('.netlify.app');
  if ((context && context !== 'production') || isNetlifyAlias) {
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  const googleAuthPage = request.nextUrl.pathname === '/auth/callback/google' || request.nextUrl.pathname === '/auth/onboarding';
  const emailAction = ['/api/newsletter/confirm','/api/newsletter/preferences'].includes(request.nextUrl.pathname);
  if (googleAuthPage || emailAction) {
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    response.headers.set('Cache-Control', 'no-store');
  }
  response.headers.set('X-Content-Type-Options', 'nosniff');
  const adminOperationsFrame = request.nextUrl.pathname === '/admin-operations-center/index.html';
  if (adminOperationsFrame) response.headers.set('Content-Security-Policy', "frame-ancestors 'self'");
  else response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Referrer-Policy', googleAuthPage || emailAction ? 'no-referrer' : 'strict-origin-when-cross-origin');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (request.nextUrl.protocol === 'https:') response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  return response;
}

async function resolveBlogRedirect(path: string): Promise<string|null> {
  const slug = /^\/blog\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(path)?.[1];
  if (!slug || slug.length > 100) return null;
  const base = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
  const key = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)?.trim();
  if (!base || !key) return null;
  try {
    const response = await fetch(new URL('/rest/v1/rpc/blog_slug_redirect', base), {
      method:'POST', headers:{apikey:key,'Content-Type':'application/json', ...(key.startsWith('sb_publishable_') ? {} : {Authorization:'Bearer '+key})},
      body:JSON.stringify({p_slug:slug}), signal:AbortSignal.timeout(1600), cache:'no-store',
    });
    const target:unknown = response.ok ? await response.json() : null;
    return typeof target === 'string' && target !== slug && target.length <= 100 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(target) ? target : null;
  } catch { return null; }
}

export const config = {
  matcher: ['/api/:path*', '/((?!_next/static|_next/image|favicon.ico|sitemap\\.xml$|robots\\.txt$).*)'],
};
