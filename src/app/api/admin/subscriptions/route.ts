import { adminDb, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const page = Math.max(0, Number.parseInt(new URL(request.url).searchParams.get('page') || '0', 10) || 0);
  try {
    const [subscriptions, plans] = await Promise.all([
      adminDb<Array<Record<string, unknown>>>(`user_subscriptions?select=id,user_id,plan_id,status,activated_at,expires_at,earned_diamonds,created_at,updated_at&order=created_at.desc&limit=100&offset=${page * 100}`),
      adminDb<Array<Record<string, unknown>>>('membership_plans?select=id,name,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,enabled&order=id.asc'),
    ]);
    return Response.json({ page, subscriptions, plans }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'SUBSCRIPTION_DATA_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}
