import { adminDb, adminRpc, noStoreHeaders } from '@/lib/admin/auth';
import { requireUser } from '@/lib/public-api';

export const dynamic = 'force-dynamic';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const userId = await requireUser(request);
  if (!userId) return Response.json({ code: 'SIGN_IN_REQUIRED' }, { status: 401, headers: noStoreHeaders() });
  try {
    const [preferences, broadcasts] = await Promise.all([
      adminDb<Array<{ product_notifications: boolean }>>(
        `account_settings?select=product_notifications&user_id=eq.${userId}&limit=1`),
      adminDb<Array<{ broadcast_id: string; read_at: string | null; broadcast_notifications: { id: string; title: string; message: string; created_at: string } | null }>>(
        `broadcast_notification_recipients?select=broadcast_id,read_at,broadcast_notifications!inner(id,title,message,created_at)&user_id=eq.${userId}&order=broadcast_notifications(created_at).desc&limit=50`),
    ]);
    const notificationFilter = preferences[0]?.product_notifications === false ? '&notification_type=in.(payment,prediction_winner)' : '';
    const notifications = await adminDb<Array<Record<string, unknown>>>(
      `user_notifications?select=id,title,message,created_at,read_at,notification_type,action_url&recipient_user_id=eq.${userId}${notificationFilter}&order=created_at.desc&limit=50`);
    const combined: Array<{ created_at: string; [key: string]: unknown }> = [
      ...notifications.map((item) => ({ ...item, created_at: String(item.created_at), category: 'private' })),
      ...broadcasts.flatMap((row) => row.broadcast_notifications ? [{ ...row.broadcast_notifications, id: `broadcast:${row.broadcast_id}`, read_at: row.read_at, notification_type: 'broadcast', category: 'broadcast' }] : []),
    ].sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at))).slice(0, 50);
    const announcements = broadcasts.flatMap((row) => row.broadcast_notifications ? [{ ...row.broadcast_notifications, id: `broadcast:${row.broadcast_id}`, read_at: row.read_at, notification_type: 'broadcast', category: 'broadcast' }] : [])
      .sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at))).slice(0, 3);
    return Response.json({ notifications: combined, announcements }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'NOTIFICATIONS_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}

export async function PATCH(request: Request) {
  const userId = await requireUser(request);
  if (!userId) return Response.json({ code: 'SIGN_IN_REQUIRED' }, { status: 401, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { id?: unknown } | null;
  if (!body || typeof body.id !== 'string') return Response.json({ code: 'INVALID_NOTIFICATION' }, { status: 400, headers: noStoreHeaders() });
  try {
    if (body.id.startsWith('broadcast:')) {
      const broadcastId = body.id.slice('broadcast:'.length);
      if (!uuid.test(broadcastId)) return Response.json({ code: 'INVALID_NOTIFICATION' }, { status: 400, headers: noStoreHeaders() });
      const markedRead = await adminRpc<boolean>('admin_mark_broadcast_notification_read', { p_user_id: userId, p_broadcast_id: broadcastId });
      if (!markedRead) return Response.json({ code: 'NOTIFICATION_NOT_FOUND' }, { status: 404, headers: noStoreHeaders() });
      return Response.json({ markedRead: true }, { headers: noStoreHeaders() });
    }
    if (!uuid.test(body.id)) return Response.json({ code: 'INVALID_NOTIFICATION' }, { status: 400, headers: noStoreHeaders() });
    const updated = await adminDb<Array<{ id: string; read_at: string | null }>>(
      `user_notifications?id=eq.${body.id}&recipient_user_id=eq.${userId}&read_at=is.null&select=id,read_at`, {
        method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ read_at: new Date().toISOString() }),
      });
    if (!updated.length) {
      // Make marking read idempotent across devices while still confirming ownership.
      const existing = await adminDb<Array<{ id: string; read_at: string | null }>>(
        `user_notifications?id=eq.${body.id}&recipient_user_id=eq.${userId}&select=id,read_at&limit=1`);
      if (!existing[0]?.read_at) return Response.json({ code: 'NOTIFICATION_NOT_FOUND' }, { status: 404, headers: noStoreHeaders() });
    }
    return Response.json({ markedRead: true }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'NOTIFICATION_UPDATE_FAILED' }, { status: 503, headers: noStoreHeaders() }); }
}
