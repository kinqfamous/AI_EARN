import { adminDb, adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  try {
    const plans = await adminDb<Array<Record<string, unknown>>>('membership_plans?select=id,name,price_usdc,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,enabled&order=id.asc');
    const versions = await adminDb<Array<Record<string, unknown>>>('membership_plan_versions?select=id,plan_id,price_usdc_cents,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,effective_at,created_at,created_by,change_reason&order=created_at.desc&limit=100');
    return Response.json({ plans, versions }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'PLAN_SETTINGS_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}

export async function POST(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body.planId !== 'string' || typeof body.reason !== 'string' || typeof body.priceUsdc !== 'number' || typeof body.dailyChatLimit !== 'number' || typeof body.diamondsPerChat !== 'number' || typeof body.monthlyCap !== 'number' || ![body.priceUsdc,body.dailyChatLimit,body.diamondsPerChat,body.monthlyCap].every(Number.isSafeInteger)) return Response.json({ code: 'INVALID_PLAN_SETTINGS' }, { status: 400, headers: noStoreHeaders() });
  try {
    const version = await adminRpc<number>('admin_publish_membership_plan_version', { p_actor: context.userId, p_plan_id: body.planId, p_price_usdc: body.priceUsdc, p_daily_chat_limit: body.dailyChatLimit, p_diamonds_per_chat: body.diamondsPerChat, p_monthly_cap: body.monthlyCap, p_reason: body.reason });
    return Response.json({ version }, { headers: noStoreHeaders() });
  } catch (error) { return Response.json({ code: error instanceof Error ? error.message : 'PLAN_SETTINGS_SAVE_FAILED' }, { status: 400, headers: noStoreHeaders() }); }
}
