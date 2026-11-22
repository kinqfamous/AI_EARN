import { adminDb as databaseRead, adminDbConfig } from '@/lib/admin/auth';
import { mapMembershipPlanRows, type MembershipPlanRow } from '@/lib/plans/catalog';
import { selectRewardPolicies, type RewardPolicyVersion } from '@/lib/plans/reward-policy';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };

export function GET(): Promise<Response>;
export function GET(request: Request): Promise<Response>;
export async function GET(request?: Request) {
  // Propagate cancellation for callers reusing this public projection inside chat.
  const adminDb = <T,>(path: string, init: RequestInit = {}) => databaseRead<T>(path, { ...init, signal: request?.signal });
  if (!adminDbConfig().configured) {
    console.error('[api/plans] Plan catalog is unavailable: SUPABASE_SERVICE_ROLE_KEY or Supabase URL is missing.');
    return Response.json({ code: 'PLAN_CATALOG_CONFIGURATION_MISSING' }, { status: 503, headers });
  }
  try {
    const [rows, economics, policyState, promotions] = await Promise.all([
      adminDb<MembershipPlanRow[]>(
      'membership_plans?select=id,name,price_usdc,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,enabled,referral_limit&order=id.asc',
      ),
      adminDb<Array<{ diamonds_per_usdc: number }>>('withdrawal_settings?select=diamonds_per_usdc&id=eq.1&limit=1').catch(() => []),
      adminDb<{ serverTime: string; activationAt: string; sentinel: string; policies: RewardPolicyVersion[] }>('rpc/reward_policy_public_state', { method: 'POST', body: '{}' }),
      adminDb<Array<Record<string, unknown>>>('subscription_promotions?select=id,name,description,discount_type,discount_value,start_at,end_at,status,visibility,banner_text,version&id=not.is.null&visibility=eq.public&status=in.(active,scheduled)'),
    ]);
    const mapped = mapMembershipPlanRows(rows);
    const diamondsPerUsdc = Number.isSafeInteger(economics[0]?.diamonds_per_usdc) && economics[0].diamonds_per_usdc > 0 ? economics[0].diamonds_per_usdc : null;
    const now = Date.parse(policyState.serverTime);
    if (!Number.isFinite(now)) throw new Error('Invalid reward policy clock');
    const activationConfigured = Date.parse(policyState.activationAt) !== Date.parse(policyState.sentinel);
    const { current: activePolicies, upcomingAt } = selectRewardPolicies(activationConfigured ? policyState.policies : [], now, policyState.sentinel);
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
    const links = promotions.length ? await adminDb<Array<Record<string, unknown>>>(`subscription_promotion_plans?select=promotion_id,plan_id&promotion_id=in.(${promotions.map((p) => p.id).join(',')})`) : [];
    const eligible = promotions.filter((p) => typeof p.start_at === 'string' && typeof p.end_at === 'string' && Date.parse(p.start_at) <= now && now < Date.parse(p.end_at));
    const publicOffers = eligible.flatMap((promotion) => links.filter((link) => link.promotion_id === promotion.id).map((link) => ({
      planId: link.plan_id, id: promotion.id, name: promotion.name, description: promotion.description,
      discountType: promotion.discount_type, discountValue: promotion.discount_value, startAt: promotion.start_at,
      endAt: promotion.end_at, bannerText: promotion.banner_text,
    })));
    return Response.json({ plans, promotions: publicOffers, diamondsPerUsdc,
      rewardPolicy: { active: activePolicies.size > 0, effectiveAt: upcomingAt, serverTime: policyState.serverTime } }, { headers });
  } catch (error) {
    console.error('[api/plans] Failed to load or validate the plan catalog.', error);
    return Response.json({ code: 'PLAN_CATALOG_REQUEST_FAILED' }, { status: 503, headers });
  }
}
