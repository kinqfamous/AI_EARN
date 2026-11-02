import { adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const staff = await getManagementContext(request);
  if (!staff) return Response.json({ code: 'STAFF_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  try {
    const metrics = await adminRpc<Record<string, unknown>>('admin_user_activity_metrics', {});
    const values = ['dailyActiveUsers', 'onlineUsers', 'freeUsersActiveToday', 'paidUsersActiveToday'];
    if (!metrics || values.some((key) => !Number.isSafeInteger(metrics[key]) || Number(metrics[key]) < 0) ||
        Number(metrics.freeUsersActiveToday) + Number(metrics.paidUsersActiveToday) !== Number(metrics.dailyActiveUsers)) {
      throw new Error('Invalid activity metrics response');
    }
    return Response.json(metrics, { headers: noStoreHeaders() });
  } catch {
    return Response.json({ code: 'ACTIVITY_ANALYTICS_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() });
  }
}
