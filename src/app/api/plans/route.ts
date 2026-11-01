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
    const mapped = mapMembershipPlanRows(rows);
    const economics = await adminDb<Array<{ diamonds_per_usdc: number }>>('withdrawal_settings?select=diamonds_per_usdc&id=eq.1&limit=1').catch(() => []);
    const diamondsPerUsdc = Number.isSafeInteger(economics[0]?.diamonds_per_usdc) && economics[0].diamonds_per_usdc > 0 ? economics[0].diamonds_per_usdc : null;
    const policies = await adminDb<Array<{ id: number; plan_id: string; daily_chat_slots: number; daily_diamond_budget: number; thirty_day_diamond_cap: number; effective_at: string }>>(
      'membership_reward_policy_versions?select=id,plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap,effective_at&order=effective_at.asc,id.asc',
    ).catch(() => []);
    const activationRows = await adminDb<Array<{ effective_at: string }>>(
      'subscription_reward_policy_activation?select=effective_at&singleton=eq.true&limit=1',
    ).catch(() => []);
    const activationAt = activationRows[0]?.effective_at;
    const activationConfigured = Boolean(activationAt) && Date.parse(activationAt!) !== Date.parse('9999-12-31T00:00:00Z');
    const visiblePolicies = activationConfigured ? policies : [];
    const now = Date.now();
    const activePolicies = new Map<string, (typeof policies)[number]>();
    for (const policy of visiblePolicies) {
      if (Date.parse(policy.effective_at) <= now && (!activePolicies.has(policy.plan_id)
        || Date.parse(policy.effective_at) > Date.parse(activePolicies.get(policy.plan_id)!.effective_at))) {
        activePolicies.set(policy.plan_id, policy);
      }
    }
    const futureAt = visiblePolicies.map((policy) => policy.effective_at).filter((at) => Date.parse(at) > now).sort()[0];
    const futurePolicies = new Map(visiblePolicies.filter((policy) => policy.effective_at === futureAt).map((policy) => [policy.plan_id, policy]));
    const selectedPolicies = futurePolicies.size > 0 ? futurePolicies : activePolicies;
    const policyUpcoming = futurePolicies.size > 0;
    const plans = mapped.map((plan) => {
      const policy = selectedPolicies.get(plan.id);
      if (!policy) return plan;
      const totalChats = policy.plan_id === 'free' ? policy.daily_chat_slots : 10 + policy.daily_chat_slots;
      const totalDiamonds = policy.plan_id === 'free' ? policy.daily_diamond_budget : 10 + policy.daily_diamond_budget;
      return {
        ...plan,
        maxChatsPerUtcDay: totalChats,
        diamondsPerEligibleChat: policy.daily_chat_slots ? Math.floor(policy.daily_diamond_budget / policy.daily_chat_slots) : 0,
        monthlyDiamondCap: policy.plan_id === 'free' ? policy.thirty_day_diamond_cap : 300 + policy.thirty_day_diamond_cap,
        paidChatsPerUtcDay: policy.plan_id === 'free' ? 0 : policy.daily_chat_slots,
        dailyDiamondBudget: policy.plan_id === 'free' ? 0 : policy.daily_diamond_budget,
        totalChatsPerUtcDay: totalChats,
        totalDiamondsPerUtcDay: totalDiamonds,
        rewardPolicyEffectiveAt: policy.effective_at,
        rewardPolicyUpcoming: policyUpcoming,
        grossRoiPercent: plan.monthlyPriceUsdc > 0 && diamondsPerUsdc
          ? Math.round(((totalDiamonds * 30 / diamondsPerUsdc) / plan.monthlyPriceUsdc - 1) * 100)
          : null,
      };
    });
    const promotions = await adminDb<Array<Record<string, unknown>>>('subscription_promotions?select=id,name,description,discount_type,discount_value,start_at,end_at,status,visibility,banner_text,version&id=not.is.null&visibility=eq.public&status=in.(active,scheduled)');
    const links = promotions.length ? await adminDb<Array<Record<string, unknown>>>(`subscription_promotion_plans?select=promotion_id,plan_id&promotion_id=in.(${promotions.map((p) => p.id).join(',')})`) : [];
    const eligible = promotions.filter((p) => typeof p.start_at === 'string' && typeof p.end_at === 'string' && Date.parse(p.start_at) <= now && now < Date.parse(p.end_at));
    const publicOffers = eligible.flatMap((promotion) => links.filter((link) => link.promotion_id === promotion.id).map((link) => ({
      planId: link.plan_id, id: promotion.id, name: promotion.name, description: promotion.description,
      discountType: promotion.discount_type, discountValue: promotion.discount_value, startAt: promotion.start_at,
      endAt: promotion.end_at, bannerText: promotion.banner_text,
    })));
    return Response.json({ plans, promotions: publicOffers, diamondsPerUsdc,
      rewardPolicy: { active: !policyUpcoming && activePolicies.size > 0, effectiveAt: policyUpcoming ? futureAt : null } }, { headers });
  } catch (error) {
    console.error('[api/plans] Failed to load or validate the plan catalog.', error);
    return Response.json({ code: 'PLAN_CATALOG_REQUEST_FAILED' }, { status: 503, headers });
  }
}
