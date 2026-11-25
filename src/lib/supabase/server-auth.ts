import { deadlineSignal, REQUEST_DEADLINES } from '@/lib/security/request-deadline';
import 'server-only';
import { createHash, randomUUID } from 'node:crypto';

type JwtMetadata = { algorithm: string | null; keyId: string | null; role: string | null; projectRef: string | null; issuerHost: string | null; sessionId: string | null; expired: boolean | null };
type AuthUser = { id?: unknown; email?: unknown; email_confirmed_at?: unknown; created_at?: unknown; app_metadata?: { provider?: unknown; providers?: unknown } };

function projectRef(url: string | undefined) {
  try {
    const hostname = new URL(url || '').hostname;
    return hostname.endsWith('.supabase.co') || hostname.endsWith('.supabase.in') ? hostname.split('.')[0] || null : null;
  } catch { return null; }
}

function jwtMetadata(token: string | undefined): JwtMetadata {
  try {
    const [headerPart, payloadPart] = (token || '').split('.');
    const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8')) as { alg?: unknown; kid?: unknown };
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as { role?: unknown; ref?: unknown; iss?: unknown; exp?: unknown; session_id?: unknown; sid?: unknown };
    let issuerHost: string | null = null;
    if (typeof payload.iss === 'string') issuerHost = new URL(payload.iss).hostname;
    return {
      algorithm: typeof header.alg === 'string' ? header.alg : null,
      keyId: typeof header.kid === 'string' ? header.kid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80) : null,
      role: typeof payload.role === 'string' ? payload.role : null,
      projectRef: typeof payload.ref === 'string' ? payload.ref : null,
      issuerHost,
      sessionId: typeof payload.session_id === 'string' ? payload.session_id : typeof payload.sid === 'string' ? payload.sid : null,
      expired: typeof payload.exp === 'number' ? payload.exp <= Math.floor(Date.now() / 1000) : null,
    };
  } catch { return { algorithm: null, keyId: null, role: null, projectRef: null, issuerHost: null, sessionId: null, expired: null }; }
}

function legacyKeyProjectRef(key: string | undefined) {
  try {
    const payload = JSON.parse(Buffer.from((key || '').split('.')[1], 'base64url').toString('utf8')) as { ref?: unknown };
    return typeof payload.ref === 'string' ? payload.ref : null;
  } catch { return null; }
}

export function requestCorrelationId(request: Request) {
  const supplied = request.headers.get('x-correlation-id') || request.headers.get('x-nf-request-id');
  return supplied && /^[0-9a-f-]{36}$/i.test(supplied) ? supplied : randomUUID();
}

function getAuthApiKey() {
  return process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() || '';
}

function projectConfigurationIssue(supabaseUrl: string, apiKey: string) {
  const serverUrl = process.env.SUPABASE_URL?.trim();
  const browserUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const expectedRef = projectRef(supabaseUrl);
  if (serverUrl && browserUrl && projectRef(serverUrl) !== projectRef(browserUrl)) return 'SERVER_BROWSER_PROJECT_MISMATCH';
  const publicKeyRef = legacyKeyProjectRef(apiKey);
  if (publicKeyRef && expectedRef && publicKeyRef !== expectedRef) return 'PUBLIC_KEY_PROJECT_MISMATCH';
  const serviceKeyRef = legacyKeyProjectRef(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
  if (serviceKeyRef && expectedRef && serviceKeyRef !== expectedRef) return 'SERVICE_KEY_PROJECT_MISMATCH';
  return null;
}

function diagnostic(correlationId: string, operation: string, supabaseUrl: string, token: string, details: Record<string, unknown>) {
  const metadata = jwtMetadata(token);
  console.warn('[supabase-auth-diagnostic]', {
    event: 'user_token_validation_failed', correlationId, operation,
    configuredProjectRef: projectRef(supabaseUrl), tokenAlgorithm: metadata.algorithm, tokenKeyId: metadata.keyId,
    tokenRole: metadata.role, tokenProjectRef: metadata.projectRef, tokenIssuerHost: metadata.issuerHost,
    sessionFingerprint: metadata.sessionId ? createHash('sha256').update(metadata.sessionId).digest('hex').slice(0, 16) : null,
    tokenExpired: metadata.expired,
    ...details,
  });
}

function routeOperation(request: Request) {
  try {
    const pathname = new URL(request.url).pathname.replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '/:id').slice(0, 160);
    return `api:${pathname}`;
  } catch { return 'api:unknown'; }
}

export async function verifySupabaseAuthUser(supabaseUrl: string, token: string, correlationId: string, operation: string) {
  const apiKey = getAuthApiKey();
  const issue = projectConfigurationIssue(supabaseUrl, apiKey);
  if (!apiKey || issue) {
    diagnostic(correlationId, operation, supabaseUrl, token, {
      status: null, authCode: issue || 'PUBLIC_API_KEY_MISSING', apiKeyKind: 'unavailable',
    });
    return { ok: false as const, status: 503, authCode: issue || 'PUBLIC_API_KEY_MISSING', user: null };
  }

  const tokenMetadata = jwtMetadata(token);
  const expectedRef = projectRef(supabaseUrl);
  const issuerRef = tokenMetadata.issuerHost?.endsWith('.supabase.co') || tokenMetadata.issuerHost?.endsWith('.supabase.in')
    ? tokenMetadata.issuerHost.split('.')[0] : null;
  const tokenRef = tokenMetadata.projectRef || issuerRef;
  if (expectedRef && tokenRef && expectedRef !== tokenRef) {
    diagnostic(correlationId, operation, supabaseUrl, token, { status: 403, authCode: 'TOKEN_PROJECT_MISMATCH', apiKeyKind: apiKey.startsWith('sb_publishable_') ? 'publishable' : 'anon' });
    return { ok: false as const, status: 403, authCode: 'TOKEN_PROJECT_MISMATCH', user: null };
  }

  let response: Response;
  try {
    response = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, {
      headers: { apikey: apiKey, Authorization: `Bearer ${token}` }, cache: 'no-store', signal: deadlineSignal(REQUEST_DEADLINES.auth),
    });
  } catch {
    diagnostic(correlationId, operation, supabaseUrl, token, { status: null, authCode: 'AUTH_NETWORK_ERROR', apiKeyKind: apiKey.startsWith('sb_publishable_') ? 'publishable' : 'anon' });
    return { ok: false as const, status: 503, authCode: 'AUTH_NETWORK_ERROR', user: null };
  }

  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { code?: unknown; error_code?: unknown };
    const rawCode = typeof body.code === 'string' ? body.code : typeof body.error_code === 'string' ? body.error_code : null;
    const authCode = rawCode?.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80) || `HTTP_${response.status}`;
    diagnostic(correlationId, operation, supabaseUrl, token, {
      status: response.status, authCode,
      apiKeyKind: apiKey.startsWith('sb_publishable_') ? 'publishable' : 'anon',
    });
    return { ok: false as const, status: response.status, authCode, user: null };
  }
  const user = await response.json().catch(() => null) as AuthUser | null;
  return { ok: Boolean(user && typeof user.id === 'string'), status: 200, authCode: null, user };
}

export async function googleAccountState(supabaseUrl: string, userId: string) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!key) throw new Error('Google account status is unavailable');
  const response = await fetch(`${supabaseUrl.replace(/\/$/, '')}/rest/v1/rpc/google_account_state`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_user_id: userId }),
    cache: 'no-store',
    signal: deadlineSignal(REQUEST_DEADLINES.auth),
  });
  if (!response.ok) throw new Error('Google account status is unavailable');
  const result: unknown = await response.json();
  if (result === 'READY' || result === 'PENDING' || result === 'ACCOUNT_RESTRICTED' || result === 'INVALID_GOOGLE_IDENTITY') return result;
  throw new Error('Google account status is unavailable');
}

export async function verifySupabaseAccessToken(supabaseUrl: string, token: string, correlationId: string, operation: string) {
  const result = await verifySupabaseAuthUser(supabaseUrl, token, correlationId, operation);
  const user = result.user;
  if (!result.ok || typeof user?.id !== 'string') return result;
  const metadata = user.app_metadata;
  const googleAccount = metadata?.provider === 'google';
  const linkedGoogle = Array.isArray(metadata?.providers) && metadata.providers.includes('google');
  if (!googleAccount && !linkedGoogle) return result;
  // Auth has already verified the signature of the same token used here.
  let oauthSession = false;
  try {
    const { amr } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { amr?: Array<{ method?: string }> };
    oauthSession = Array.isArray(amr) && amr.some(entry => entry?.method === 'oauth');
  } catch {
    return { ok: false as const, status: 401, authCode: 'AUTH_REQUIRED', user: null };
  }
  if (!googleAccount && !oauthSession) return result;
  if (oauthSession && process.env.GOOGLE_AUTH_ENABLED?.trim().toLowerCase() !== 'true') {
    return { ok: false as const, status: 403, authCode: 'GOOGLE_AUTH_UNAVAILABLE', user: null };
  }
  try {
    const state = await googleAccountState(supabaseUrl, user.id);
    if (state === 'READY') return result;
    return { ok: false as const, status: 403, authCode: state === 'PENDING' ? 'ONBOARDING_REQUIRED' : state, user: null };
  } catch {
    return { ok: false as const, status: 503, authCode: 'GOOGLE_AUTH_UNAVAILABLE', user: null };
  }
}

export { routeOperation };
