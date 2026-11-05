import { adminDb, adminDbConfig, adminRpc } from '@/lib/admin/auth';
import { mapMembershipPlanRows, type MembershipPlanRow } from '@/lib/plans/catalog';
import { selectRewardPolicies } from '@/lib/plans/reward-policy';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };

export async function GET() {
  if (!adminDbConfig().configured) {
    console.error('[api/plans] Plan catalog is unavailable: SUPABASE_SERVICE_ROLE_KEY or Supabase URL is missing.');
    return Response.json({ code: 'PLAN_CATALOG_CONFIGURATION_MISSING' }, { status: 503, headers });
  }
  try {
    const rows = await adminDb<MembershipPlanRow[]>(
      'membership_plans?select=id,name,price_usdc,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,enabled,referral_limit&order=id.asc',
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
    const sentinel = await adminRpc<string>('subscription_reward_activation_sentinel', {}).catch(() => null);
    const activationAt = activationRows[0]?.effective_at;
    const activationConfigured = Boolean(activationAt) && Boolean(sentinel) && Date.parse(activationAt!) !== Date.parse(sentinel!);
    const now = Date.now();
    const { current: activePolicies, upcomingAt } = selectRewardPolicies(activationConfigured ? policies : [], now, sentinel);
    const freePolicy = activePolicies.get('free');
    const freePlan = mapped.find((plan) => plan.id === 'free')!;
    const freeChats = freePolicy?.daily_chat_slots ?? freePlan.maxChatsPerUtcDay;
    const freeDiamonds = freePolicy?.daily_diamond_budget ?? freePlan.maxChatsPerUtcDay * freePlan.diamondsPerEligibleChat;
    const freeCap = freePolicy?.thirty_day_diamond_cap ?? freePlan.monthlyDiamondCap;
    const plans = mapped.map((plan) => {
      const policy = activePolicies.get(plan.id);
      if (!policy) return plan;
      const totalChats = policy.plan_id === 'free' ? policy.daily_chat_slots : freeChats + policy.daily_chat_slots;
      const totalDiamonds = policy.plan_id === 'free' ? policy.daily_diamond_budget : freeDiamonds + policy.daily_diamond_budget;
      return {
        ...plan,
        maxChatsPerUtcDay: totalChats,
        diamondsPerEligibleChat: policy.daily_chat_slots ? Math.floor(policy.daily_diamond_budget / policy.daily_chat_slots) : 0,
        monthlyDiamondCap: policy.plan_id === 'free' ? policy.thirty_day_diamond_cap : freeCap + policy.thirty_day_diamond_cap,
        paidChatsPerUtcDay: policy.plan_id === 'free' ? 0 : policy.daily_chat_slots,
        dailyDiamondBudget: policy.plan_id === 'free' ? 0 : policy.daily_diamond_budget,
        totalChatsPerUtcDay: totalChats,
        totalDiamondsPerUtcDay: totalDiamonds,
        rewardPolicyEffectiveAt: upcomingAt ?? policy.effective_at,
        rewardPolicyUpcoming: Boolean(upcomingAt),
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
      rewardPolicy: { active: activePolicies.size > 0, effectiveAt: upcomingAt } }, { headers });
  } catch (error) {
    console.error('[api/plans] Failed to load or validate the plan catalog.', error);
    return Response.json({ code: 'PLAN_CATALOG_REQUEST_FAILED' }, { status: 503, headers });
  }
}
