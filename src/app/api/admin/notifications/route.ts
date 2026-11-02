import { adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
import { requestCorrelationId } from '@/lib/supabase/server-auth';

export const dynamic = 'force-dynamic';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const requestId = requestCorrelationId(request);
  const context = await getManagementContext(request);
  const headers = { ...noStoreHeaders(), 'X-Correlation-ID': requestId };
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED', requestId }, { status: 403, headers });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED', requestId }, { status: 403, headers });
  try {
    const recipientCount = await adminRpc<number>('admin_preview_broadcast_notification', { p_actor_id: context.userId });
    if (!Number.isSafeInteger(recipientCount) || recipientCount < 0) throw new Error('INVALID_RECIPIENT_COUNT');
    return Response.json({ recipientCount }, { headers });
  } catch (error) {
    const databaseError = error as (Error & { status?: number; databaseCode?: string }) | null;
    const migrationMissing = databaseError?.databaseCode === 'PGRST202' || databaseError?.databaseCode === '42883';
    console.error('[admin-broadcast-preview]', {
      requestId, status: databaseError?.status ?? 'unknown', databaseCode: databaseError?.databaseCode ?? 'unknown',
    });
    return Response.json({ code: migrationMissing ? 'BROADCAST_MIGRATION_REQUIRED' : 'BROADCAST_PREVIEW_FAILED', requestId }, { status: 503, headers });
  }
}

export async function POST(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { recipientType?: unknown; userId?: unknown; title?: unknown; message?: unknown; idempotencyKey?: unknown; expectedRecipientCount?: unknown } | null;
  if (!body || !['specific', 'all'].includes(String(body.recipientType)) ||
      typeof body.title !== 'string' || body.title.trim().length < 1 || body.title.trim().length > 120 ||
      typeof body.message !== 'string' || body.message.trim().length < 1 || body.message.trim().length > 2000) {
    return Response.json({ code: 'INVALID_NOTIFICATION' }, { status: 400, headers: noStoreHeaders() });
  }
  try {
    if (body.recipientType === 'all') {
      if (typeof body.idempotencyKey !== 'string' || !uuid.test(body.idempotencyKey) ||
          !Number.isSafeInteger(body.expectedRecipientCount) || Number(body.expectedRecipientCount) < 0) {
        return Response.json({ code: 'INVALID_BROADCAST' }, { status: 400, headers: noStoreHeaders() });
      }
      const result = await adminRpc<{ notificationId: string; recipientCount: number; duplicate: boolean }>('admin_send_broadcast_notification', {
        p_actor_id: context.userId, p_title: body.title.trim(), p_message: body.message.trim(),
        p_idempotency_key: body.idempotencyKey, p_expected_recipient_count: body.expectedRecipientCount,
      });
      return Response.json(result, { status: result.duplicate ? 200 : 201, headers: noStoreHeaders() });
    }
    if (typeof body.userId !== 'string' || !uuid.test(body.userId)) return Response.json({ code: 'INVALID_NOTIFICATION' }, { status: 400, headers: noStoreHeaders() });
    const notificationId = await adminRpc<string>('admin_send_user_notification', {
      p_actor_id: context.userId, p_user_id: body.userId, p_title: body.title.trim(), p_message: body.message.trim(),
    });
    return Response.json({ notificationId }, { status: 201, headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'NOTIFICATION_SEND_FAILED' }, { status: 409, headers: noStoreHeaders() }); }
}
