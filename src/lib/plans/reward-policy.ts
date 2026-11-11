export type RewardPolicyVersion = {
  id: number;
  plan_id: string;
  daily_chat_slots: number;
  daily_diamond_budget: number;
  thirty_day_diamond_cap: number;
  effective_at: string;
  lifecycle?: 'inactive' | 'active' | 'scheduled' | 'superseded' | 'cancelled';
};

export function selectRewardPolicies<T extends RewardPolicyVersion>(policies: T[], now: number, sentinel: string | null) {
  const current = new Map<string, T>();
  const scheduled = new Map<string, T>();
  let upcomingAt: string | null = null;
  for (const policy of policies) {
    if (policy.lifecycle === 'cancelled') continue;
    const effective = Date.parse(policy.effective_at);
    if (!Number.isFinite(effective) || (sentinel && effective === Date.parse(sentinel))) continue;
    if (effective <= now) {
      const previous = current.get(policy.plan_id);
      if (!previous || effective > Date.parse(previous.effective_at) ||
        (effective === Date.parse(previous.effective_at) && policy.id > previous.id)) current.set(policy.plan_id, policy);
    } else if (sentinel && (!upcomingAt || effective < Date.parse(upcomingAt))) {
      upcomingAt = policy.effective_at;
    }
  }
  if (upcomingAt) for (const policy of policies) {
    if (policy.lifecycle !== 'cancelled' && policy.effective_at === upcomingAt) scheduled.set(policy.plan_id, policy);
  }
  return { current, scheduled, upcomingAt };
}

export const rewardPlanIds = ['free', 'starter', 'basic', 'pro', 'business', 'elite'] as const;
export type RewardPolicyDraft = { planId: string; dailyChatSlots: number; dailyDiamondBudget: number; thirtyDayDiamondCap: number };

export function validRewardPolicyDrafts(value: unknown): value is RewardPolicyDraft[] {
  if (!Array.isArray(value) || value.length !== rewardPlanIds.length) return false;
  const ids = new Set<string>(rewardPlanIds);
  return value.every((row) => row && typeof row === 'object' && ids.delete(row.planId)
    && [row.dailyChatSlots, row.dailyDiamondBudget, row.thirtyDayDiamondCap].every(Number.isSafeInteger)
    && row.dailyChatSlots >= 1 && row.dailyChatSlots <= 10000
    && row.dailyDiamondBudget >= row.dailyChatSlots && row.dailyDiamondBudget <= 1000000
    && row.thirtyDayDiamondCap === row.dailyDiamondBudget * 30) && ids.size === 0;
}

/** A date-only UTC choice avoids converting the administrator's local midnight. */
export function policyDateToUtc(value: unknown, now: number): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) return null;
  const minimum = new Date(now);
  minimum.setUTCHours(0, 0, 0, 0);
  minimum.setUTCDate(minimum.getUTCDate() + 2);
  return parsed >= minimum.getTime() ? new Date(parsed).toISOString() : null;
}

export function combinedRewardImpact(paid: readonly RewardPolicyDraft[], free: RewardPolicyDraft) {
  return {
    chats: free.dailyChatSlots + paid.reduce((sum, row) => sum + row.dailyChatSlots, 0),
    diamonds: free.dailyDiamondBudget + paid.reduce((sum, row) => sum + row.dailyDiamondBudget, 0),
    thirtyDayCap: free.thirtyDayDiamondCap + paid.reduce((sum, row) => sum + row.thirtyDayDiamondCap, 0),
  };
}
