import { adminDb, adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  try {
    const [promotions, redemptions, audits, metrics] = await Promise.all([
      adminDb<Array<Record<string, unknown>>>('subscription_promotions?select=*&order=created_at.desc'),
      adminDb<Array<Record<string, unknown>>>('subscription_promotion_redemptions?select=*&order=redeemed_at.desc&limit=200'),
      adminDb<Array<Record<string, unknown>>>('subscription_promotion_audit?select=*&order=created_at.desc&limit=200'),
      adminRpc<Record<string, unknown>>('get_admin_subscription_promotion_metrics', { p_actor: context.userId }),
    ]);
    const plans = await adminDb<Array<Record<string, unknown>>>('subscription_promotion_plans?select=promotion_id,plan_id');
    return Response.json({ promotions: promotions.map((p) => ({ ...p, planIds: plans.filter((x) => x.promotion_id === p.id).map((x) => x.plan_id) })), redemptions, audits, metrics }, { headers: noStoreHeaders() });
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
  } catch (error) { return Response.json({ code: error instanceof Error ? error.message : 'PROMOTION_SAVE_FAILED' }, { status: 400, headers: noStoreHeaders() }); }
}

export async function PATCH(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { id?: unknown; payload?: unknown } | null;
  if (!body || typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.id) || !body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload)) return Response.json({ code: 'INVALID_PROMOTION' }, { status: 400, headers: noStoreHeaders() });
  try {
    const id = await adminRpc<string>('admin_upsert_subscription_promotion', { p_actor: context.userId, p_payload: body.payload, p_id: body.id });
    return Response.json({ id }, { headers: noStoreHeaders() });
  } catch (error) { return Response.json({ code: error instanceof Error ? error.message : 'PROMOTION_SAVE_FAILED' }, { status: 400, headers: noStoreHeaders() }); }
}

export async function DELETE(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { id?: unknown } | null;
  if (!body || typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.id)) return Response.json({ code: 'INVALID_PROMOTION' }, { status: 400, headers: noStoreHeaders() });
  try {
    await adminRpc<void>('admin_delete_subscription_promotion', { p_actor: context.userId, p_promotion_id: body.id });
    return Response.json({ deleted: true }, { headers: noStoreHeaders() });
  } catch (error) { return Response.json({ code: error instanceof Error ? error.message : 'PROMOTION_DELETE_FAILED' }, { status: 400, headers: noStoreHeaders() }); }
}
