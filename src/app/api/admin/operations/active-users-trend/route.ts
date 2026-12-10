import { adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';
import { isOperationsReportingEnabled } from '@/lib/admin/operations-reporting';

export const dynamic = 'force-dynamic';

const periods = new Set(['daily', 'weekly', 'monthly', 'all_time']);

type TrendPoint = { periodStart: string; activeUsers: number };
type Trend = { period: string; interval: string; data: TrendPoint[] };

function isTrend(value: unknown, period: string): value is Trend {
  if (!value || typeof value !== 'object') return false;
  const trend = value as Partial<Trend>;
  return trend.period === period &&
    trend.interval === (period === 'all_time' ? 'monthly' : period) &&
    Array.isArray(trend.data) && trend.data.every((point) =>
      point && typeof point.periodStart === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(point.periodStart) &&
      Number.isSafeInteger(point.activeUsers) && point.activeUsers >= 0);
}

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'STAFF_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!isOperationsReportingEnabled()) return Response.json({ code: 'OPERATIONS_REPORTING_DISABLED' }, { status: 503, headers: noStoreHeaders() });

  const period = new URL(request.url).searchParams.get('period') ?? 'daily';
  if (!periods.has(period)) return Response.json({ code: 'INVALID_PERIOD' }, { status: 400, headers: noStoreHeaders() });
  try {
    const trend = await adminRpc<unknown>('admin_active_users_trend', { p_period: period });
    if (!isTrend(trend, period)) throw new Error('Invalid active users response');
    return Response.json(trend, { headers: noStoreHeaders() });
  } catch {
    return Response.json({ code: 'ACTIVE_USERS_TREND_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() });
  }
}
