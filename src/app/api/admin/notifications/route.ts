import { adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { userId?: unknown; title?: unknown; message?: unknown } | null;
  if (!body || typeof body.userId !== 'string' || !uuid.test(body.userId) ||
      typeof body.title !== 'string' || body.title.trim().length < 1 || body.title.trim().length > 120 ||
      typeof body.message !== 'string' || body.message.trim().length < 1 || body.message.trim().length > 2000) {
    return Response.json({ code: 'INVALID_NOTIFICATION' }, { status: 400, headers: noStoreHeaders() });
  }
  try {
    const notificationId = await adminRpc<string>('admin_send_user_notification', {
      p_actor_id: context.userId, p_user_id: body.userId, p_title: body.title.trim(), p_message: body.message.trim(),
    });
    return Response.json({ notificationId }, { status: 201, headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'NOTIFICATION_SEND_FAILED' }, { status: 409, headers: noStoreHeaders() }); }
}
