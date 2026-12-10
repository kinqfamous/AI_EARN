import { adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';
import { isOperationsReportingEnabled } from '@/lib/admin/operations-reporting';

export const dynamic = 'force-dynamic';

const periods = new Set(['daily', 'weekly', 'all_time']);

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'STAFF_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!isOperationsReportingEnabled()) return Response.json({ code: 'OPERATIONS_REPORTING_DISABLED' }, { status: 503, headers: noStoreHeaders() });

  const params = new URL(request.url).searchParams;
  const period = params.get('period') ?? 'all_time';
  const search = (params.get('q') ?? '').trim().slice(0, 80);
  const rawPage = Number(params.get('page') ?? 0);
  if (!periods.has(period) || !Number.isInteger(rawPage) || rawPage < 0 || rawPage > 10000) {
    return Response.json({ code: 'INVALID_QUERY' }, { status: 400, headers: noStoreHeaders() });
  }
  try {
    const report = await adminRpc<Record<string, unknown>>('admin_verified_referrals_leaderboard', {
      p_period: period,
      p_search: search,
      p_limit: 25,
      p_offset: rawPage * 25,
    });
    return Response.json({ ...report, page: rawPage, pageSize: 25 }, { headers: noStoreHeaders() });
  } catch (error) {
    const cause = error as { databaseCode?: unknown; status?: unknown } | null;
    const code = typeof cause?.databaseCode === 'string' && /^[A-Z0-9]{5,8}$/.test(cause.databaseCode) ? cause.databaseCode : 'UNKNOWN';
    console.error('[admin-verified-referrals]', { code, status: cause?.status ?? null });
    return Response.json({ code: 'VERIFIED_REFERRALS_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() });
  }
}
