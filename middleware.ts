import { NextRequest, NextResponse } from 'next/server';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function middleware(request: NextRequest) {
  const isHeliusWebhook = request.nextUrl.pathname === '/api/webhooks/helius';
  const freshLoginAfter = Number(process.env.AUTH_FRESH_LOGIN_AFTER || process.env.NEXT_PUBLIC_AUTH_FRESH_LOGIN_AFTER || 0);
  const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (request.nextUrl.pathname.startsWith('/api/') && freshLoginAfter > 0 && bearer && bearer !== process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const claims = JSON.parse(Buffer.from(bearer.split('.')[1] || '', 'base64url').toString('utf8')) as { iat?: unknown };
      if (typeof claims.iat !== 'number' || claims.iat < freshLoginAfter) {
        return NextResponse.json({ code: 'FRESH_LOGIN_REQUIRED', message: 'Sign in again to continue.' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
      }
    } catch {
      return NextResponse.json({ code: 'FRESH_LOGIN_REQUIRED', message: 'Sign in again to continue.' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    }
  }
  if (request.nextUrl.pathname.startsWith('/api/') && !isHeliusWebhook && MUTATING_METHODS.has(request.method) &&
      !isAllowedMutationOrigin(request.url, request.headers.get('origin'))) {
    return NextResponse.json({ code: 'CROSS_ORIGIN_REQUEST_REJECTED' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }

  const response = NextResponse.next();
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (request.nextUrl.protocol === 'https:') response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  return response;
}

export const config = {
  matcher: ['/api/:path*', '/((?!_next/static|_next/image|favicon.ico).*)'],
};
