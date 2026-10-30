import { adminDb, adminDbConfig } from '@/lib/admin/auth';
import { mapMembershipPlanRows, type MembershipPlanRow } from '@/lib/plans/catalog';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };

export async function GET() {
  if (!adminDbConfig().configured) {
    console.error('[api/plans] Plan catalog is unavailable: SUPABASE_SERVICE_ROLE_KEY or Supabase URL is missing.');
    return Response.json({ code: 'PLAN_CATALOG_CONFIGURATION_MISSING' }, { status: 503, headers });
  }
  try {
    const rows = await adminDb<MembershipPlanRow[]>(
      'membership_plans?select=id,name,price_usdc,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,enabled&order=id.asc',
    );
    const plans = mapMembershipPlanRows(rows);
    return Response.json({ plans }, { headers });
  } catch (error) {
    console.error('[api/plans] Failed to load or validate the plan catalog.', error);
    return Response.json({ code: 'PLAN_CATALOG_REQUEST_FAILED' }, { status: 503, headers });
  }
}
