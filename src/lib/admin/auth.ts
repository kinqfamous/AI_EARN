import { deadlineSignal, REQUEST_DEADLINES } from '@/lib/security/request-deadline';
import 'server-only';
import { isMfaSatisfied, primaryAdminEmailMatches } from './permissions';
import { requestCorrelationId, routeOperation, verifySupabaseAccessToken } from '@/lib/supabase/server-auth';

type AuthUser = { id?: unknown; email?: unknown; email_confirmed_at?: unknown; created_at?: unknown };
export type StaffRole = 'super_admin' | 'moderator';
export type ManagementContext = { userId: string; email: string; createdAt: string | null; role: StaffRole; aal2: boolean; bearer: string };
export type VerifiedSession = { userId: string; email: string; createdAt: string | null; bearer: string; aal2: boolean };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function adminDbConfig() {
  const url = (process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || '').replace(/\/$/, '');
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return { url, key, configured: Boolean(url && key) };
}

export async function adminDb<T>(path: string, init: RequestInit = {}): Promise<T> {
  const config = adminDbConfig();
  if (!config.configured) throw new Error('Management database is not configured');
  const response = await fetch(`${config.url}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: config.key, Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json', ...init.headers },
    cache: 'no-store',
    signal: deadlineSignal(init.method && init.method !== 'GET' ? REQUEST_DEADLINES.mutation : REQUEST_DEADLINES.read, init.signal),
  });
  if (!response.ok) {
    const details = await response.json().catch(() => ({})) as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
    const error = new Error(typeof details.message === 'string' ? details.message : 'Management database request failed') as Error & {
      status?: number; databaseCode?: string; databaseDetails?: string; databaseHint?: string;
    };
    error.status = response.status;
    if (typeof details.code === 'string') error.databaseCode = details.code;
    if (typeof details.details === 'string') error.databaseDetails = details.details;
    if (typeof details.hint === 'string') error.databaseHint = details.hint;
    throw error;
  }
  if (response.status === 204) return undefined as T;
  // PostgREST returns an empty body for successful writes using
  // `Prefer: return=minimal` (often status 201). Do not try to JSON-parse it.
  const body = await response.text();
  if (!body.trim()) return undefined as T;
  return JSON.parse(body) as T;
}

export async function adminRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const readOnly = name === 'diamond_flip_snapshot' || name === 'diamond_flip_diagnostics' || name === 'diamond_flip_reconciliation'
    || name === 'diamond_flip_admin' && args.p_values == null;
  return adminDb<T>(`rpc/${name}`, { method: 'POST', body: JSON.stringify(args),
    signal: deadlineSignal(readOnly ? REQUEST_DEADLINES.read : REQUEST_DEADLINES.mutation) });
}

/** Preserve the verified user's JWT so database MFA/actor gates see that session. */
export async function adminSessionRpc<T>(context: ManagementContext, name: string, args: Record<string, unknown>): Promise<T> {
  return adminDb<T>(`rpc/${name}`, {
    method: 'POST', headers: { Authorization: `Bearer ${context.bearer}` }, body: JSON.stringify(args),
  });
}

function tokenAal(token: string): string | null {
  try {
    const part = token.split('.')[1];
    const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { aal?: unknown; exp?: unknown };
    if (typeof claims.exp !== 'number' || claims.exp <= Math.floor(Date.now() / 1000)) return null;
    return typeof claims.aal === 'string' ? claims.aal : null;
  } catch { return null; }
}

const verifiedSessionByRequest = new WeakMap<Request, Promise<VerifiedSession | null>>();
const verifiedSessionFailureByRequest = new WeakMap<Request, { status: number; code: string }>();

export function getVerifiedSessionFailure(request: Request) {
  return verifiedSessionFailureByRequest.get(request) ?? null;
}

export function getVerifiedSession(request: Request): Promise<VerifiedSession | null> {
  const existing = verifiedSessionByRequest.get(request);
  if (existing) return existing;
  const pending = verifySession(request);
  verifiedSessionByRequest.set(request, pending);
  return pending;
}

async function verifySession(request: Request): Promise<VerifiedSession | null> {
  const config = adminDbConfig();
  if (!config.configured) return null;
  const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!bearer || bearer === config.key) return null;
  const result = await verifySupabaseAccessToken(config.url, bearer, requestCorrelationId(request), routeOperation(request));
  if (!result.ok) {
    verifiedSessionFailureByRequest.set(request, { status: result.status, code: result.authCode ?? 'UNKNOWN' });
    return null;
  }
  const user = result.user as AuthUser | null;
  if (!user || typeof user.id !== 'string' || !uuid.test(user.id) || typeof user.email !== 'string' ||
      typeof user.email_confirmed_at !== 'string') return null;
  if (await adminRpc<boolean>('platform_wallet_is_treasury', { p_user_id: user.id }).catch(() => true) !== false) return null;
  const email = user.email.trim().toLowerCase();
  return { userId: user.id, email, createdAt: typeof user.created_at === 'string' ? user.created_at : null, aal2: isMfaSatisfied(tokenAal(bearer)), bearer };
}

const managementContextByRequest = new WeakMap<Request, Promise<ManagementContext | null>>();
export function getManagementContext(request: Request): Promise<ManagementContext | null> {
  const existing = managementContextByRequest.get(request);
  if (existing) return existing;
  const pending = verifyManagementContext(request);
  managementContextByRequest.set(request, pending);
  return pending;
}

async function verifyManagementContext(request: Request): Promise<ManagementContext | null> {
  const session = await getVerifiedSession(request);
  if (!session) return null;
  const { userId, email, createdAt, bearer, aal2 } = session;
  const roles = await adminDb<Array<{ role: StaffRole }>>(`admin_staff_roles?select=role&user_id=eq.${userId}`).catch(() => []);
  const configuredAdmin = (process.env.AI_EARN_ADMIN_EMAIL || '').trim().toLowerCase();
  const role = roles[0]?.role;
  if (!role || !['super_admin', 'moderator'].includes(role)) return null;
  if (role === 'super_admin' && !primaryAdminEmailMatches(email, configuredAdmin)) return null;
  const restricted = await adminRpc<boolean>('admin_user_is_restricted', { p_user_id: userId }).catch(() => true);
  if (restricted) return null;
  return { userId, email, createdAt, role, aal2, bearer };
}

export async function getUserOperationBlock(userId: string): Promise<'suspended' | 'maintenance' | null> {
  if (await adminRpc<boolean>('admin_user_is_restricted', { p_user_id: userId }).catch(() => true)) return 'suspended';
  const rows = await adminDb<Array<{ setting_value: { enabled?: boolean } }>>('admin_platform_settings?select=setting_value&setting_key=eq.maintenance').catch(() => null);
  if (!rows?.length) return 'maintenance';
  if (rows[0]?.setting_value?.enabled) {
    const staff = await adminDb<Array<{ role: string }>>(`admin_staff_roles?select=role&user_id=eq.${userId}`).catch(() => []);
    if (!staff.length) return 'maintenance';
  }
  return null;
}

/** Gate new user-initiated financial actions; read-only status and staff reconciliation stay accessible. */
export async function getFinancialOperationBlockResponse(userId: string, accountCreatedAt?: string | null): Promise<Response | null> {
  const block = await getUserOperationBlock(userId);
  if (!block) return null;
  return Response.json(block === 'suspended'
    ? { code: 'ACCOUNT_RESTRICTED', message: 'This account cannot start new financial actions while restricted.' }
    : { code: 'MAINTENANCE', message: 'New financial actions are temporarily unavailable during maintenance.' },
    { status: block === 'suspended' ? 403 : 503, headers: noStoreHeaders() });
}

export function isSuperAdmin(context: ManagementContext | null): context is ManagementContext & { role: 'super_admin' } {
  return context?.role === 'super_admin';
}

export function noStoreHeaders() { return { 'Cache-Control': 'no-store, max-age=0' }; }
