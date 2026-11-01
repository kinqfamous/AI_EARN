import { adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'STAFF_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const days = Math.max(1, Math.min(365, Number(new URL(request.url).searchParams.get('days') || 30)));
  try {
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const overview = await adminRpc<Record<string, unknown>>('admin_management_overview', { p_since: since });
    const revenue = context.role === 'super_admin'
      ? await adminRpc<Record<string, unknown>>('admin_subscription_revenue', { p_since: since }).catch(() => null)
      : undefined;
    return Response.json({ role: context.role, days, overview: context.role === 'super_admin' ? { ...overview, subscriptionRevenue: revenue } : overview }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'MANAGEMENT_DATA_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}
