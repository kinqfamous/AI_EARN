import { adminDb, adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';

const saveRejections = new Set([
  'Super admin required',
  'Invalid promotion',
  'Select paid plans only',
  'Fixed discount must be less than each plan price',
  'Promotion conflicts with another scheduled or active offer for a selected plan',
  'Promotion not found',
]);
const deleteRejections = new Set([
  'Super admin required',
  'Only unused draft promotions can be deleted',
  'Promotion has redemptions and must be retained',
]);

function promotionFailure(error: unknown, rejections: ReadonlySet<string>, fallback: string) {
  const code = error instanceof Error && rejections.has(error.message) ? error.message : fallback;
  return Response.json({ code }, { status: 400, headers: noStoreHeaders() });
}

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const params = new URL(request.url).searchParams;
  const page = params.get('page') ?? '0';
  const query = (params.get('q') ?? '').trim();
  const status = params.get('status');
  const section = params.get('section');
  if (!/^(0|[1-9]\d{0,3})$/.test(page) || Number(page) > 4000 || query.length > 120 ||
      (status && !['draft','scheduled','active','paused','expired','cancelled'].includes(status)) ||
      (section && !['redemptions','audit'].includes(section))) {
    return Response.json({ code: 'INVALID_PROMOTION_PAGE' }, { status: 400, headers: noStoreHeaders() });
  }
  const offset = Number(page) * 25;
  try {
    if (section) {
      const path = section === 'redemptions'
        ? 'subscription_promotion_redemptions?select=id,promotion_id,user_id,plan_id,redeemed_at,regular_price_usd_cents,discount_amount_usd_cents,final_price_usd_cents&order=redeemed_at.desc,id.desc'
        : 'subscription_promotion_audit?select=id,action,actor_user_id,created_at&order=created_at.desc,id.desc';
      const rows = await adminDb<Array<Record<string, unknown>>>(`${path}&limit=26&offset=${offset}`);
      return Response.json({ rows: rows.slice(0, 25), hasMore: rows.length > 25 }, { headers: noStoreHeaders() });
    }
    const result = await adminRpc<Record<string, unknown>>('get_admin_subscription_promotion_page', {
      p_actor: context.userId, p_offset: offset, p_query: query, p_status: status || null,
      p_include_metrics: params.get('metrics') === '1',
    });
    return Response.json(result, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'PROMOTIONS_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}

export async function POST(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const payload = await request.json().catch(() => null);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return Response.json({ code: 'INVALID_PROMOTION' }, { status: 400, headers: noStoreHeaders() });
  try {
    const id = await adminRpc<string>('admin_upsert_subscription_promotion', { p_actor: context.userId, p_payload: payload });
    return Response.json({ id }, { status: 201, headers: noStoreHeaders() });
  } catch (error) { return promotionFailure(error, saveRejections, 'PROMOTION_SAVE_FAILED'); }
}

export async function PATCH(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { id?: unknown; payload?: unknown } | null;
  if (!body || typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.id) || !body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload)) return Response.json({ code: 'INVALID_PROMOTION' }, { status: 400, headers: noStoreHeaders() });
  try {
    const id = await adminRpc<string>('admin_upsert_subscription_promotion', { p_actor: context.userId, p_payload: body.payload, p_id: body.id });
    return Response.json({ id }, { headers: noStoreHeaders() });
  } catch (error) { return promotionFailure(error, saveRejections, 'PROMOTION_SAVE_FAILED'); }
}

export async function DELETE(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { id?: unknown } | null;
  if (!body || typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.id)) return Response.json({ code: 'INVALID_PROMOTION' }, { status: 400, headers: noStoreHeaders() });
  try {
    await adminRpc<void>('admin_delete_subscription_promotion', { p_actor: context.userId, p_promotion_id: body.id });
    return Response.json({ deleted: true }, { headers: noStoreHeaders() });
  } catch (error) { return promotionFailure(error, deleteRejections, 'PROMOTION_DELETE_FAILED'); }
}
