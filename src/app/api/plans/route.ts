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
    const economics = await adminDb<Array<{ diamonds_per_usdc: number }>>('withdrawal_settings?select=diamonds_per_usdc&id=eq.1&limit=1').catch(() => []);
    const diamondsPerUsdc = Number.isSafeInteger(economics[0]?.diamonds_per_usdc) && economics[0].diamonds_per_usdc > 0 ? economics[0].diamonds_per_usdc : null;
    const promotions = await adminDb<Array<Record<string, unknown>>>('subscription_promotions?select=id,name,description,discount_type,discount_value,start_at,end_at,status,visibility,banner_text,version&id=not.is.null&visibility=eq.public&status=in.(active,scheduled)');
    const links = promotions.length ? await adminDb<Array<Record<string, unknown>>>(`subscription_promotion_plans?select=promotion_id,plan_id&promotion_id=in.(${promotions.map((p) => p.id).join(',')})`) : [];
    const now = Date.now();
    const eligible = promotions.filter((p) => typeof p.start_at === 'string' && typeof p.end_at === 'string' && Date.parse(p.start_at) <= now && now < Date.parse(p.end_at));
    const publicOffers = eligible.flatMap((promotion) => links.filter((link) => link.promotion_id === promotion.id).map((link) => ({
      planId: link.plan_id, id: promotion.id, name: promotion.name, description: promotion.description,
      discountType: promotion.discount_type, discountValue: promotion.discount_value, startAt: promotion.start_at,
      endAt: promotion.end_at, bannerText: promotion.banner_text,
    })));
    return Response.json({ plans, promotions: publicOffers, diamondsPerUsdc }, { headers });
  } catch (error) {
    console.error('[api/plans] Failed to load or validate the plan catalog.', error);
    return Response.json({ code: 'PLAN_CATALOG_REQUEST_FAILED' }, { status: 503, headers });
  }
}
