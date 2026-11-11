type OriginEnvironment = Record<string, string | undefined>;

// Read Netlify values by their static keys. Next's Edge middleware bundler can inline these
// references for the deployment context; passing the process.env object through as a dynamic
// record can leave the allowlist empty in a deployed Edge runtime.
function deploymentEnvironment(): OriginEnvironment {
  return {
    NETLIFY: process.env.NETLIFY,
    CONTEXT: process.env.CONTEXT,
    BRANCH: process.env.BRANCH,
    SITE_NAME: process.env.SITE_NAME,
    URL: process.env.URL,
    DEPLOY_URL: process.env.DEPLOY_URL,
    DEPLOY_PRIME_URL: process.env.DEPLOY_PRIME_URL,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
    TRUSTED_MUTATION_ORIGINS: process.env.TRUSTED_MUTATION_ORIGINS,
    NODE_ENV: process.env.NODE_ENV,
  };
}

function exactOrigin(value: string | undefined, allowHttpLocal = false): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
    if (parsed.protocol !== 'https:' && !(allowHttpLocal && parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) return null;
    return parsed.origin;
  } catch { return null; }
}

function trustedOrigins(env: OriginEnvironment): Set<string> {
  const values = [env.URL, env.DEPLOY_URL, env.DEPLOY_PRIME_URL, env.NEXT_PUBLIC_APP_URL, env.NEXT_PUBLIC_SITE_URL];
  const local = env.NETLIFY !== 'true' && env.NODE_ENV !== 'production';
  const result = new Set(values.map(value => exactOrigin(value, local)).filter((value): value is string => Boolean(value)));
  // These are the two first-party hosts serving the same application and shared database.
  // Keep them explicit: aliases and other Netlify subdomains are not trusted implicitly.
  result.add('https://aiearn.chat');
  result.add('https://testing--aiearnchat.netlify.app');
  for (const value of (env.TRUSTED_MUTATION_ORIGINS || '').split(',')) {
    const origin = exactOrigin(value.trim());
    if (origin) result.add(origin);
  }
  // Netlify's branch name and site name come from the deployment environment, never request headers.
  if (env.NETLIFY === 'true' && env.CONTEXT === 'branch-deploy' && env.BRANCH && env.SITE_NAME && /^[a-z0-9][a-z0-9-]{0,62}$/i.test(env.BRANCH) && /^[a-z0-9][a-z0-9-]{0,62}$/i.test(env.SITE_NAME)) {
    result.add(`https://${env.BRANCH.toLowerCase()}--${env.SITE_NAME.toLowerCase()}.netlify.app`);
  }
  return result;
}

/**
 * Validate browser mutation origins against deployment-owned exact origins and the actual Host
 * header. Next's Netlify adapter can reuse an instance initialized with another deploy hostname,
 * so request.url is only a fallback when the platform Host header is absent.
 */
export function isAllowedMutationOrigin(request: Request, env: OriginEnvironment = deploymentEnvironment()): boolean {
  return checkMutationOrigin(request, env).allowed;
}

export function checkMutationOrigin(request: Request, env: OriginEnvironment = deploymentEnvironment()): { allowed: true } | { allowed: false; reason: string } {
  const originHeader = request.headers.get('origin');
  // Explicit bearer clients may omit browser metadata. If Referer exists, validate its origin.
  if (originHeader === null && request.headers.get('sec-fetch-site') === 'cross-site') return { allowed: false, reason: 'cross-site-without-origin' };
  let candidate = originHeader;
  if (candidate === null) {
    const referer = request.headers.get('referer');
    if (referer) {
      try { candidate = new URL(referer).origin; } catch { return { allowed: false, reason: 'invalid-referer' }; }
    }
  }
  if (candidate === null) return { allowed: true };
  const origin = exactOrigin(candidate, env.NETLIFY !== 'true' && env.NODE_ENV !== 'production');
  if (!origin) return { allowed: false, reason: 'invalid-origin' };
  const parsedOrigin = new URL(origin);
  const localDevelopment = env.NETLIFY !== 'true' && env.NODE_ENV !== 'production' && parsedOrigin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsedOrigin.hostname);
  if (!trustedOrigins(env).has(origin) && !localDevelopment) return { allowed: false, reason: 'origin-not-allowlisted' };
  const hostHeader = request.headers.get('host');
  if (hostHeader) {
    try {
      const hostOrigin = new URL(`${new URL(origin).protocol}//${hostHeader}`).origin;
      return hostOrigin === origin ? { allowed: true } : { allowed: false, reason: 'host-origin-mismatch' };
    } catch { return { allowed: false, reason: 'invalid-host' }; }
  }
  try { return new URL(request.url).origin === origin ? { allowed: true } : { allowed: false, reason: 'request-url-origin-mismatch' }; }
  catch { return { allowed: false, reason: 'invalid-request-url' }; }
}
