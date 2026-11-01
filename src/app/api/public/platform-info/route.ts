import { adminDb, adminDbConfig } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };

export async function GET() {
  if (!adminDbConfig().configured) return Response.json({ code: 'PLATFORM_INFO_UNAVAILABLE' }, { status: 503, headers });
  try {
    const [withdrawalRows, plans, rewardPolicies, activationRows] = await Promise.all([
      adminDb<Array<{ diamonds_per_usdc: number; processing_notice_hours: number; withdrawal_fee_bps: number; min_withdrawal_diamonds: string; max_daily_withdrawal_diamonds: string; support_email: string | null }>>(
        'withdrawal_settings?select=diamonds_per_usdc,processing_notice_hours,withdrawal_fee_bps,min_withdrawal_diamonds,max_daily_withdrawal_diamonds,support_email&id=eq.1&limit=1',
      ),
      adminDb<Array<Record<string, unknown>>>('membership_plans?select=id,name,price_usdc,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,enabled&order=id.asc').catch(() => []),
      adminDb<Array<Record<string, unknown>>>('membership_reward_policy_versions?select=id,plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap,effective_at&order=effective_at.asc,id.asc').catch(() => []),
      adminDb<Array<{ effective_at: string }>>('subscription_reward_policy_activation?select=effective_at&singleton=eq.true&limit=1').catch(() => []),
    ]);
    const row = withdrawalRows[0];
    if (!row) throw new Error('Public platform settings are unavailable.');
    const numeric = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : null;
    const now = Date.now();
    const activationAt = activationRows[0]?.effective_at;
    const activationConfigured = Boolean(activationAt) && Date.parse(activationAt!) !== Date.parse('9999-12-31T00:00:00Z');
    const visiblePolicies = activationConfigured ? rewardPolicies : [];
    const active = new Map<string, Record<string, unknown>>();
    for (const policy of visiblePolicies) if (typeof policy.effective_at === 'string' && Date.parse(policy.effective_at) <= now
      && (!active.has(String(policy.plan_id)) || Date.parse(policy.effective_at) > Date.parse(String(active.get(String(policy.plan_id))!.effective_at)))) active.set(String(policy.plan_id), policy);
    const futureAt = visiblePolicies.map((p) => p.effective_at).filter((at): at is string => typeof at === 'string' && Date.parse(at) > now).sort()[0];
    const future = new Map(visiblePolicies.filter((p) => p.effective_at === futureAt).map((p) => [String(p.plan_id), p]));
    const upcoming = future.size > 0;
    const policyByPlan = upcoming ? future : active;
    return Response.json({
      diamondsPerUsdc: numeric(row.diamonds_per_usdc), processingNoticeHours: numeric(row.processing_notice_hours),
      withdrawalFeeBps: numeric(row.withdrawal_fee_bps), minWithdrawalDiamonds: numeric(row.min_withdrawal_diamonds),
      maxDailyWithdrawalDiamonds: numeric(row.max_daily_withdrawal_diamonds), supportEmail: row.support_email || null,
      plans: plans.map((plan) => {
        const policy = policyByPlan.get(String(plan.id));
        const free = plan.id === 'free';
        const paidChatLimit = policy ? Number(policy.daily_chat_slots) : 0;
        const paidDiamonds = policy ? Number(policy.daily_diamond_budget) : 0;
        return { id: plan.id, name: plan.name, priceUsdc: plan.price_usdc,
          dailyChatLimit: policy ? (free ? 10 : 10 + paidChatLimit) : plan.daily_chat_limit,
          paidChatLimit: policy && !free ? paidChatLimit : 0,
          dailyDiamonds: policy ? (free ? 10 : 10 + paidDiamonds) : Number(plan.daily_chat_limit) * Number(plan.diamonds_per_chat),
          paidDiamonds, diamondsPerChat: plan.diamonds_per_chat, thirtyDayRewardDiamonds: policy
            ? (free ? Number(policy.thirty_day_diamond_cap) : 300 + Number(policy.thirty_day_diamond_cap)) : plan.monthly_diamond_cap,
          rewardPolicyUpcoming: upcoming, rewardPolicyEffectiveAt: upcoming ? futureAt : null, enabled: plan.enabled };
      }),
      dailyResetSchedule: '00:00 UTC',
    }, { headers });
  } catch (error) {
    console.error('[api/public/platform-info] Could not load public configuration.', error);
    return Response.json({ code: 'PLATFORM_INFO_UNAVAILABLE' }, { status: 503, headers });
  }
}
