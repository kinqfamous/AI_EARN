import { adminDb, adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
import { canStaffPerform } from '@/lib/admin/permissions';
export const dynamic = 'force-dynamic';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'STAFF_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const userId = new URL(request.url).searchParams.get('userId');
  if (!userId || !uuid.test(userId)) return Response.json({ code: 'VALID_USER_REQUIRED' }, { status: 400, headers: noStoreHeaders() });
  try {
    const events = await adminDb<Array<Record<string, unknown>>>(`account_enforcement_events?select=id,action,reason,actor_user_id,starts_at,expires_at,created_at&target_user_id=eq.${userId}&order=created_at.desc&limit=100`);
    return Response.json({ events }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'ENFORCEMENT_HISTORY_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}
export async function POST(request: Request) {
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'STAFF_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { userId?: unknown; action?: unknown; reason?: unknown; durationHours?: unknown } | null;
  if (typeof body?.userId !== 'string' || !uuid.test(body.userId) || typeof body.action !== 'string' || typeof body.reason !== 'string' || body.reason.trim().length < 8) return Response.json({ code: 'USER_ACTION_AND_REASON_REQUIRED' }, { status: 400, headers: noStoreHeaders() });
  if (!['suspend', 'restore', 'block', 'unblock'].includes(body.action)) return Response.json({ code: 'INVALID_ACTION' }, { status: 400, headers: noStoreHeaders() });
  if (['block', 'unblock'].includes(body.action) && !canStaffPerform(context.role, 'permanent_block')) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const duration = body.action === 'suspend' ? body.durationHours : null;
  if (body.action === 'suspend' && ![24, 168, 720].includes(Number(duration))) return Response.json({ code: 'INVALID_DURATION' }, { status: 400, headers: noStoreHeaders() });
  try {
    const id = await adminRpc('admin_enforce_account', { p_actor_id: context.userId, p_target_id: body.userId, p_action: body.action, p_reason: body.reason.trim(), p_duration_hours: duration });
    return Response.json({ eventId: id }, { status: 201, headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'ENFORCEMENT_REJECTED' }, { status: 409, headers: noStoreHeaders() }); }
}
