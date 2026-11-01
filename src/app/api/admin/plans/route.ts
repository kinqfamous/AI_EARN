import { adminDb, adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  try {
    const plans = await adminDb<Array<Record<string, unknown>>>('membership_plans?select=id,name,price_usdc,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,enabled&order=id.asc');
    const versions = await adminDb<Array<Record<string, unknown>>>('membership_plan_versions?select=id,plan_id,price_usdc_cents,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,effective_at,created_at,created_by,change_reason&order=created_at.desc&limit=100');
    const rewardPolicies = await adminDb<Array<Record<string, unknown>>>('membership_reward_policy_versions?select=id,plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap,effective_at,created_at,created_by,change_reason&order=effective_at.desc,id.desc&limit=100');
    const activation = await adminDb<Array<Record<string, unknown>>>('subscription_reward_policy_activation?select=effective_at&singleton=eq.true&limit=1');
    const rewardPolicyActivationAt = typeof activation[0]?.effective_at === 'string' ? activation[0].effective_at : null;
    const rewardPolicyActivationScheduled = Boolean(rewardPolicyActivationAt)
      && Date.parse(rewardPolicyActivationAt as string) !== Date.parse('9999-12-31T00:00:00Z');
    return Response.json({ plans, versions, rewardPolicies, rewardPolicyActivationAt, rewardPolicyActivationScheduled }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'PLAN_SETTINGS_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}

export async function POST(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (body && typeof body.activationAt === 'string' && typeof body.reason === 'string') {
    const activationAt = new Date(`${body.activationAt}Z`);
    if (!Number.isFinite(activationAt.getTime()) || activationAt.toISOString().slice(11, 19) !== '00:00:00'
      || activationAt.toISOString().slice(0, 16) !== body.activationAt || body.reason.trim().length < 8) {
      return Response.json({ code: 'INVALID_REWARD_POLICY_ACTIVATION' }, { status: 400, headers: noStoreHeaders() });
    }
    try {
      const effectiveAt = await adminRpc<string>('admin_schedule_initial_reward_policy_activation', {
        p_actor: context.userId, p_effective_at: activationAt.toISOString(), p_reason: body.reason.trim(),
      });
      return Response.json({ effectiveAt }, { headers: noStoreHeaders() });
    } catch (error) { return Response.json({ code: error instanceof Error ? error.message : 'REWARD_POLICY_ACTIVATION_FAILED' }, { status: 400, headers: noStoreHeaders() }); }
  }
  if (body && Array.isArray(body.policies) && typeof body.reason === 'string') {
    const ids = new Set(['free', 'starter', 'basic', 'pro', 'business', 'elite']);
    if (body.policies.length !== 6 || body.policies.some((item) => {
      if (!item || typeof item !== 'object') return true;
      const policy = item as Record<string, unknown>;
      return typeof policy.planId !== 'string' || !ids.delete(policy.planId)
        || ![policy.dailyChatSlots, policy.dailyDiamondBudget, policy.thirtyDayDiamondCap].every((value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
    }) || ids.size || body.reason.trim().length < 8) {
      return Response.json({ code: 'INVALID_REWARD_POLICY' }, { status: 400, headers: noStoreHeaders() });
    }
    try {
      const effectiveAt = await adminRpc<string>('admin_publish_subscription_reward_policy', {
        p_actor: context.userId, p_policies: body.policies, p_reason: body.reason.trim(),
      });
      return Response.json({ effectiveAt }, { headers: noStoreHeaders() });
    } catch (error) { return Response.json({ code: error instanceof Error ? error.message : 'REWARD_POLICY_SAVE_FAILED' }, { status: 400, headers: noStoreHeaders() }); }
  }
  if (!body || typeof body.planId !== 'string' || typeof body.reason !== 'string' || typeof body.priceUsdc !== 'number' || typeof body.dailyChatLimit !== 'number' || typeof body.diamondsPerChat !== 'number' || typeof body.monthlyCap !== 'number' || ![body.priceUsdc,body.dailyChatLimit,body.diamondsPerChat,body.monthlyCap].every(Number.isSafeInteger)) return Response.json({ code: 'INVALID_PLAN_SETTINGS' }, { status: 400, headers: noStoreHeaders() });
  try {
    const version = await adminRpc<number>('admin_publish_membership_plan_version', { p_actor: context.userId, p_plan_id: body.planId, p_price_usdc: body.priceUsdc, p_daily_chat_limit: body.dailyChatLimit, p_diamonds_per_chat: body.diamondsPerChat, p_monthly_cap: body.monthlyCap, p_reason: body.reason });
    return Response.json({ version }, { headers: noStoreHeaders() });
  } catch (error) { return Response.json({ code: error instanceof Error ? error.message : 'PLAN_SETTINGS_SAVE_FAILED' }, { status: 400, headers: noStoreHeaders() }); }
}
