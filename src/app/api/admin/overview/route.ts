import { adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'STAFF_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const days = Math.max(1, Math.min(365, Number(new URL(request.url).searchParams.get('days') || 30)));
  try {
    const overview = await adminRpc('admin_management_overview', { p_since: new Date(Date.now() - days * 86400000).toISOString() });
    return Response.json({ role: context.role, days, overview }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'MANAGEMENT_DATA_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}
