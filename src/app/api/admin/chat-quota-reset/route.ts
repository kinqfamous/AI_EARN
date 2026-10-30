import { adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { userId?: unknown; reason?: unknown; idempotencyKey?: unknown } | null;
  if (!body || typeof body.userId !== 'string' || !uuid.test(body.userId) ||
      typeof body.reason !== 'string' || body.reason.trim().length < 8 ||
      typeof body.idempotencyKey !== 'string' || !uuid.test(body.idempotencyKey)) {
    return Response.json({ code: 'INVALID_RESET' }, { status: 400, headers: noStoreHeaders() });
  }
  try {
    const resetAt = await adminRpc('admin_reset_daily_chat_quota', {
      p_actor_id: context.userId,
      p_user_id: body.userId,
      p_utc_date: new Date().toISOString().slice(0, 10),
      p_reason: body.reason.trim(),
      p_idempotency_key: body.idempotencyKey,
    });
    return Response.json({ resetAt }, { status: 201, headers: noStoreHeaders() });
  } catch {
    return Response.json({ code: 'QUOTA_RESET_REJECTED' }, { status: 409, headers: noStoreHeaders() });
  }
}
