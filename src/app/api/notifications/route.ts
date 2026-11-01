import { adminDb, noStoreHeaders } from '@/lib/admin/auth';
import { requireUser } from '@/lib/public-api';

export const dynamic = 'force-dynamic';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const userId = await requireUser(request);
  if (!userId) return Response.json({ code: 'SIGN_IN_REQUIRED' }, { status: 401, headers: noStoreHeaders() });
  try {
    const preferences = await adminDb<Array<{ product_notifications: boolean }>>(
      `account_settings?select=product_notifications&user_id=eq.${userId}&limit=1`);
    const notificationFilter = preferences[0]?.product_notifications === false ? '&notification_type=eq.payment' : '';
    const notifications = await adminDb<Array<Record<string, unknown>>>(
      `user_notifications?select=id,title,message,created_at,read_at,notification_type&recipient_user_id=eq.${userId}${notificationFilter}&order=created_at.desc&limit=50`);
    return Response.json({ notifications }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'NOTIFICATIONS_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}

export async function PATCH(request: Request) {
  const userId = await requireUser(request);
  if (!userId) return Response.json({ code: 'SIGN_IN_REQUIRED' }, { status: 401, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { id?: unknown } | null;
  if (!body || typeof body.id !== 'string' || !uuid.test(body.id)) return Response.json({ code: 'INVALID_NOTIFICATION' }, { status: 400, headers: noStoreHeaders() });
  try {
    await adminDb(`user_notifications?id=eq.${body.id}&recipient_user_id=eq.${userId}&read_at=is.null`, {
      method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ read_at: new Date().toISOString() }),
    });
    return Response.json({ markedRead: true }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'NOTIFICATION_UPDATE_FAILED' }, { status: 503, headers: noStoreHeaders() }); }
}
