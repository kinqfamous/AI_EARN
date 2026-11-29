import { adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
import { isOperationsReportingEnabled } from '@/lib/admin/operations-reporting';
import { requestCorrelationId } from '@/lib/supabase/server-auth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'STAFF_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!isOperationsReportingEnabled()) return Response.json({ code: 'OPERATIONS_REPORTING_DISABLED' }, { status: 503, headers: noStoreHeaders() });
  const rawDays = Number(new URL(request.url).searchParams.get('days') ?? 30);
  const days = [7, 30, 90].includes(rawDays) ? rawDays : 30;
  const since = new Date(Date.now() - days * 86400000).toISOString();
  try {
    const snapshot = await adminRpc<Record<string, unknown>>('admin_operations_snapshot', { p_since: since });
    const revenue = isSuperAdmin(context)
      ? await adminRpc<Record<string, unknown>>('admin_subscription_revenue', { p_since: since }).catch(() => null)
      : null;
    return Response.json({ ...snapshot, role: context.role, days,
      subscriptionRevenue: revenue ?? { available: false, reason: 'Subscription revenue is available to super admins only.' } },
      { headers: noStoreHeaders() });
  } catch (error) {
    const requestId = requestCorrelationId(request);
    const cause = error as { databaseCode?: unknown; status?: unknown } | null;
    const databaseCode = typeof cause?.databaseCode === 'string' && /^[A-Z0-9]{5,8}$/.test(cause.databaseCode)
      ? cause.databaseCode : undefined;
    const databaseStatus = typeof cause?.status === 'number' ? cause.status : undefined;
    console.error('[admin-operations-snapshot]', { requestId, databaseCode, databaseStatus });
    return Response.json({ code: 'OPERATIONS_DATA_UNAVAILABLE', requestId }, {
      status: 503, headers: { ...noStoreHeaders(), 'X-Correlation-ID': requestId },
    });
  }
}
