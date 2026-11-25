import { NextRequest, NextResponse } from 'next/server';
import { checkMutationOrigin } from '@/lib/security/request-origin';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const scannerPaths = new Set(['/wp-admin/install.php', '/wp-login.php', '/xmlrpc.php']);

export function middleware(request: NextRequest) {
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

  const response = isApiRequest
    ? NextResponse.next({ request: { headers: forwardedHeaders } })
    : NextResponse.next();
  if (isApiRequest) response.headers.set('X-Correlation-ID', correlationId);
  if (process.env.CONTEXT && process.env.CONTEXT !== 'production' && (request.nextUrl.pathname === '/roadmap' || request.nextUrl.pathname === '/careers' || request.nextUrl.pathname === '/prompts' || request.nextUrl.pathname.startsWith('/prompts/'))) {
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  const googleAuthPage = request.nextUrl.pathname === '/auth/callback/google' || request.nextUrl.pathname === '/auth/onboarding';
  if (googleAuthPage) {
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    response.headers.set('Cache-Control', 'no-store');
  }
  response.headers.set('X-Content-Type-Options', 'nosniff');
  const adminOperationsFrame = request.nextUrl.pathname === '/admin-operations-center/index.html';
  if (adminOperationsFrame) response.headers.set('Content-Security-Policy', "frame-ancestors 'self'");
  else response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Referrer-Policy', googleAuthPage ? 'no-referrer' : 'strict-origin-when-cross-origin');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (request.nextUrl.protocol === 'https:') response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  return response;
}

export const config = {
  matcher: ['/api/:path*', '/((?!_next/static|_next/image|favicon.ico|sitemap\\.xml$|robots\\.txt$).*)'],
};
