const AUTH_ROUTES = new Set([
  '/login', '/register', '/forgot-password', '/verify-email',
  '/auth/callback', '/auth/confirm', '/reset-password',
]);

/** Accept only same-site application destinations supplied by protected routes. */
export function getPostAuthDestination(search: string) {
  const requested = new URLSearchParams(search).get('next');
  if (!requested || !requested.startsWith('/') || requested.startsWith('//') || requested.startsWith('/\\')) return '/dashboard';

  try {
    const url = new URL(requested, 'https://aiearn.chat');
    if (url.origin !== 'https://aiearn.chat' || AUTH_ROUTES.has(url.pathname) || url.pathname.startsWith('/auth/')) return '/dashboard';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/dashboard';
  }
}

export function getLoginHref(pathname: string, search: string) {
  const next = `${pathname}${search}`;
  return `/login?next=${encodeURIComponent(next)}`;
}

export function isAuthSessionFresh(issuedAt: number | null, cutoff = Number(process.env.NEXT_PUBLIC_AUTH_FRESH_LOGIN_AFTER || 0)) {
  return cutoff <= 0 || (issuedAt !== null && issuedAt >= cutoff);
}
