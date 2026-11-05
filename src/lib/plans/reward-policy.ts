export type RewardPolicyVersion = {
  id: number;
  plan_id: string;
  daily_chat_slots: number;
  daily_diamond_budget: number;
  thirty_day_diamond_cap: number;
  effective_at: string;
};

export function selectRewardPolicies<T extends RewardPolicyVersion>(policies: T[], now: number, sentinel: string | null) {
  const current = new Map<string, T>();
  const scheduled = new Map<string, T>();
  let upcomingAt: string | null = null;
  for (const policy of policies) {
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
    if (policy.effective_at === upcomingAt) scheduled.set(policy.plan_id, policy);
  }
  return { current, scheduled, upcomingAt };
}
