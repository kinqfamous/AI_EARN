import { adminDb, adminDbConfig, adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
export const dynamic = 'force-dynamic';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function findVerifiedUser(email: string) {
  const config = (await import('@/lib/admin/auth')).adminDbConfig();
  for (let page = 1; page <= 100; page++) {
    const response = await fetch(`${config.url}/auth/v1/admin/users?page=${page}&per_page=100`, { headers: { apikey: config.key, Authorization: `Bearer ${config.key}` }, cache: 'no-store' });
    if (!response.ok) throw new Error('Auth directory unavailable');
    const data = await response.json() as { users?: Array<{ id?: string; email?: string; email_confirmed_at?: string | null }> };
    const users = data.users ?? [];
    const found = users.find((user) => user.email?.trim().toLowerCase() === email);
    if (found) return found;
    if (users.length < 100) return null;
  }
  return null;
}
export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  try {
    const rows = await adminDb<Array<{ user_id: string; role: string; assigned_by: string | null; assigned_at: string }>>('admin_staff_roles?select=user_id,role,assigned_by,assigned_at&role=eq.moderator&order=assigned_at.desc');
    const config = adminDbConfig();
    const team = await Promise.all(rows.map(async (row) => {
      const response = await fetch(`${config.url}/auth/v1/admin/users/${row.user_id}`, { headers: { apikey: config.key, Authorization: `Bearer ${config.key}` }, cache: 'no-store' }).catch(() => null);
      const data = response?.ok ? await response.json().catch(() => ({})) as { user?: { email?: string | null } } : {};
      return { ...row, email: data.user?.email ?? null };
    }));
    return Response.json({ team }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'TEAM_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}
export async function POST(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { email?: unknown; reason?: unknown } | null;
  if (typeof body?.email !== 'string' || typeof body.reason !== 'string' || body.reason.trim().length < 8) return Response.json({ code: 'EMAIL_AND_REASON_REQUIRED' }, { status: 400, headers: noStoreHeaders() });
  const email = body.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return Response.json({ code: 'INVALID_EMAIL' }, { status: 400, headers: noStoreHeaders() });
  try {
    const user = await findVerifiedUser(email);
    if (!user?.id || !uuid.test(user.id) || !user.email_confirmed_at) return Response.json({ code: 'VERIFIED_ACCOUNT_NOT_FOUND' }, { status: 404, headers: noStoreHeaders() });
    await adminRpc('admin_assign_moderator', { p_actor_id: context.userId, p_target_id: user.id, p_reason: body.reason.trim() });
    return Response.json({ assigned: true }, { status: 201, headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'ROLE_ASSIGNMENT_REJECTED' }, { status: 409, headers: noStoreHeaders() }); }
}
export async function DELETE(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { userId?: unknown; reason?: unknown } | null;
  if (typeof body?.userId !== 'string' || !uuid.test(body.userId) || typeof body.reason !== 'string' || body.reason.trim().length < 8) return Response.json({ code: 'USER_AND_REASON_REQUIRED' }, { status: 400, headers: noStoreHeaders() });
  try {
    await adminRpc('admin_revoke_moderator', { p_actor_id: context.userId, p_target_id: body.userId, p_reason: body.reason.trim() });
    return Response.json({ revoked: true }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'ROLE_REVOCATION_REJECTED' }, { status: 409, headers: noStoreHeaders() }); }
}
