import { adminDb, adminRpc, adminSessionRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';

import { policyDateToUtc, validRewardPolicyDrafts, rewardPlanIds } from '@/lib/plans/reward-policy';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  try {
    const plans = await adminDb<Array<Record<string, unknown>>>('membership_plans?select=id,name,price_usdc,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,enabled&order=id.asc');
    const versions = await adminDb<Array<Record<string, unknown>>>('membership_plan_versions?select=id,plan_id,price_usdc_cents,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,effective_at,created_at,created_by,change_reason&order=created_at.desc&limit=100');
    await adminRpc('record_reward_policy_activations', {});
    const state = await adminRpc<{ activationAt: string; sentinel: string; serverTime: string; rewardPolicies: unknown[]; schedules: unknown[] }>('admin_reward_policy_state', { p_actor: context.userId });
    return Response.json({ ...state, plans, versions, rewardPolicyActivationAt: state.activationAt,
      rewardPolicyActivationScheduled: Date.parse(state.activationAt) !== Date.parse(state.sentinel) }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'PLAN_SETTINGS_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}

export async function POST(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (body && typeof body.cancelScheduleId === 'string') {
    if (body.confirmed !== true || !uuid.test(body.cancelScheduleId) || typeof body.reason !== 'string' || body.reason.trim().length < 8) {
      return Response.json({ code: 'INVALID_POLICY_CANCELLATION' }, { status: 400, headers: noStoreHeaders() });
    }
    try {
      await adminSessionRpc(context, 'admin_cancel_subscription_reward_policy', { p_actor: context.userId, p_schedule_id: body.cancelScheduleId, p_reason: body.reason.trim() });
      return Response.json({ cancelled: true }, { headers: noStoreHeaders() });
    } catch (error) { return policyFailure(error); }
  }
  if (body && Array.isArray(body.policies)) {
    const effectiveAt = policyDateToUtc(body.effectiveDate, Date.now());
    const expected = body.expectedVersions;
    if (body.confirmed !== true || !validRewardPolicyDrafts(body.policies) || !effectiveAt
      || typeof body.reason !== 'string' || body.reason.trim().length < 8
      || typeof body.requestId !== 'string' || !uuid.test(body.requestId)
      || !expected || typeof expected !== 'object' || Array.isArray(expected)
      || Object.keys(expected).length !== 6 || rewardPlanIds.some((id) => !/^[1-9][0-9]*$/.test(String((expected as Record<string, unknown>)[id])))) {
      return Response.json({ code: 'INVALID_REWARD_POLICY', message: 'Review all six policies, choose a valid future UTC date, and confirm the publication.' }, { status: 400, headers: noStoreHeaders() });
    }
    try {
      return Response.json(await adminSessionRpc(context, 'admin_publish_subscription_reward_policy', {
        p_actor: context.userId, p_policies: body.policies, p_reason: body.reason.trim(),
        p_effective_at: effectiveAt, p_expected_versions: expected, p_request_id: body.requestId,
      }), { headers: noStoreHeaders() });
    } catch (error) { return policyFailure(error); }
  }
  if (body && typeof body.activationAt === 'string') {
    const effectiveAt = policyDateToUtc(body.activationAt, Date.now());
    if (!effectiveAt || body.confirmed !== true || typeof body.reason !== 'string' || body.reason.trim().length < 8) {
      return Response.json({ code: 'INVALID_REWARD_POLICY_ACTIVATION' }, { status: 400, headers: noStoreHeaders() });
    }
    try {
      return Response.json({ effectiveAt: await adminSessionRpc<string>(context, 'admin_schedule_initial_reward_policy_activation', {
        p_actor: context.userId, p_effective_at: effectiveAt, p_reason: body.reason.trim(),
      }) }, { headers: noStoreHeaders() });
    } catch (error) { return policyFailure(error); }
  }
  if (!body || typeof body.planId !== 'string' || body.planId === 'free' || typeof body.reason !== 'string' || typeof body.priceUsdc !== 'number' || typeof body.dailyChatLimit !== 'number' || typeof body.diamondsPerChat !== 'number' || typeof body.monthlyCap !== 'number' || ![body.priceUsdc,body.dailyChatLimit,body.diamondsPerChat,body.monthlyCap].every(Number.isSafeInteger)) return Response.json({ code: 'INVALID_PLAN_SETTINGS' }, { status: 400, headers: noStoreHeaders() });
  try {
    const version = await adminSessionRpc<number>(context, 'admin_publish_membership_plan_version', { p_actor: context.userId, p_plan_id: body.planId, p_price_usdc: body.priceUsdc, p_daily_chat_limit: body.dailyChatLimit, p_diamonds_per_chat: body.diamondsPerChat, p_monthly_cap: body.monthlyCap, p_reason: body.reason });
    return Response.json({ version }, { headers: noStoreHeaders() });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const code = planSettingsRejections.has(message) ? message : 'PLAN_SETTINGS_SAVE_FAILED';
    return Response.json({ code }, { status: 400, headers: noStoreHeaders() });
  }
}

const planSettingsRejections = new Set([
  'Service role required',
  'Super admin required',
  'Free economics require a scheduled reward policy',
  'Price publication cannot change reward settings',
  'Invalid plan configuration or change reason',
]);

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function policyFailure(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  const allowed = /^(Stale reward policy; refresh and review again|Paid reward buckets must remain unchanged|Initial reward policy must be active before scheduling a Free change|A reward policy is already scheduled; cancel it before publishing another|That activation date already has immutable policy history; choose another date|Choose a UTC midnight at least one full day away|An active policy cannot be cancelled|Cancellable schedule not found|Policy idempotency conflict|Initial reward policy activation has already been scheduled|Initial activation must be a future UTC midnight at least one full day away)$/;
  return Response.json({ code: 'REWARD_POLICY_REJECTED', message: allowed.test(message) ? message : 'The reward policy could not be saved. Refresh the panel and try again.' }, { status: 400, headers: noStoreHeaders() });
}
