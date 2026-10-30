import { adminDb, adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  try {
    const rows = await adminDb<Array<{ setting_value: { enabled: boolean; message: string } }>>('admin_platform_settings?select=setting_value&setting_key=eq.maintenance');
    return Response.json({ settings: rows[0]?.setting_value ?? { enabled: false, message: 'AI EARN is under maintenance. Please check back soon.' } }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'SETTINGS_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}
export async function PATCH(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { settings?: unknown; reason?: unknown } | null;
  if (!body || !body.settings || typeof body.reason !== 'string' || body.reason.trim().length < 8) return Response.json({ code: 'SETTINGS_AND_REASON_REQUIRED' }, { status: 400, headers: noStoreHeaders() });
  try {
    const settings = await adminRpc('admin_update_maintenance', { p_actor_id: context.userId, p_value: body.settings, p_reason: body.reason.trim() });
    return Response.json({ settings }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'SETTINGS_UPDATE_REJECTED' }, { status: 400, headers: noStoreHeaders() }); }
}
