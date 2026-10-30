import { NextRequest, NextResponse } from 'next/server';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function middleware(request: NextRequest) {
  const isHeliusWebhook = request.nextUrl.pathname === '/api/webhooks/helius';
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
