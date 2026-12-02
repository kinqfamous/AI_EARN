import { adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const staff = await getManagementContext(request);
  if (!staff) return Response.json({ code: 'STAFF_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const params = new URL(request.url).searchParams;
  const query = (params.get('q') ?? '').trim().slice(0, 100);
  const period = params.get('period') ?? 'all';
  const status = params.get('status') ?? 'all';
  const page = Number(params.get('page') ?? 0);
  if (!['all', 'today', '7d', '30d'].includes(period) ||
      !['all', 'online', 'recently_active', 'active_today', 'inactive', 'never_active'].includes(status) ||
      !Number.isSafeInteger(page) || page < 0 || page > 100000) {
    return Response.json({ code: 'INVALID_QUERY' }, { status: 400, headers: noStoreHeaders() });
  }
  try {
    const result = await adminRpc('admin_active_users', {
      p_actor_id: staff.userId, p_query: query, p_period: period, p_status: status,
      p_limit: 25, p_offset: page * 25,
    });
    return Response.json(result, { headers: noStoreHeaders() });
  } catch {
    return Response.json({ code: 'ACTIVE_USERS_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() });
  }
}
