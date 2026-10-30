import { adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'STAFF_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const params = new URL(request.url).searchParams;
  const query = (params.get('q') || '').trim().slice(0, 100);
  const page = Math.max(0, Number.parseInt(params.get('page') || '0', 10) || 0);
  try {
    const result = await adminRpc('admin_search_users', { p_query: query, p_limit: 50, p_offset: page * 50 });
    return Response.json(result, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'USER_DIRECTORY_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}
