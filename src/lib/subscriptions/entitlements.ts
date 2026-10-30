import { getPlan, type PlanId } from '../config.ts';

export type PaidPlanId = Exclude<PlanId, 'free'>;

export type ActiveSubscription = {
  id: string;
  planId: PaidPlanId;
  activatedAt: string;
  expiresAt: string;
  earnedDiamonds: number;
};

export type SubscriptionEntitlement = ActiveSubscription & {
  planName: string;
  dailyChatLimit: number;
  diamondsPerEligibleChat: number;
  monthlyDiamondCap: number;
  remainingDiamondCapacity: number;
  eligibleDiamondRate: number;
};

export type EntitlementSummary = {
  activeSubscriptions: SubscriptionEntitlement[];
  activeSubscriptionCount: number;
  dailyChatLimit: number;
  eligibleDiamondsPerChat: number;
  isFreeFallback: boolean;
};

const timestamp = (value: string): number => {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new TypeError(`Invalid subscription timestamp: ${value}`);
  return parsed;
};

export function calculateEntitlements(subscriptions: readonly ActiveSubscription[], at: string): EntitlementSummary {
  const now = timestamp(at);
  const active = subscriptions.filter((subscription) => timestamp(subscription.activatedAt) <= now && now < timestamp(subscription.expiresAt));
  if (new Set(active.map((subscription) => subscription.planId)).size !== active.length) throw new RangeError('Duplicate active paid tiers are not allowed');

  const activeSubscriptions = active.map((subscription): SubscriptionEntitlement => {
    const plan = getPlan(subscription.planId);
    const remainingDiamondCapacity = Math.max(0, plan.monthlyDiamondCap - Math.max(0, subscription.earnedDiamonds));
    return {
      ...subscription,
      planName: plan.name,
      dailyChatLimit: plan.maxChatsPerUtcDay,
      diamondsPerEligibleChat: plan.diamondsPerEligibleChat,
      monthlyDiamondCap: plan.monthlyDiamondCap,
      remainingDiamondCapacity,
      eligibleDiamondRate: Math.min(plan.diamondsPerEligibleChat, remainingDiamondCapacity),
    };
  });

  if (activeSubscriptions.length === 0) {
    const free = getPlan('free');
    return {
      activeSubscriptions: [],
      activeSubscriptionCount: 0,
      dailyChatLimit: free.maxChatsPerUtcDay,
      eligibleDiamondsPerChat: free.diamondsPerEligibleChat,
      isFreeFallback: true,
    };
  }

  return {
    activeSubscriptions,
    activeSubscriptionCount: activeSubscriptions.length,
    dailyChatLimit: activeSubscriptions.reduce((sum, item) => sum + item.dailyChatLimit, 0),
    eligibleDiamondsPerChat: activeSubscriptions.reduce((sum, item) => sum + item.eligibleDiamondRate, 0),
    isFreeFallback: false,
  };
}

export type RewardContribution = {
  chatRequestId: string;
  subscriptionId: string;
  planId: PaidPlanId;
  diamonds: number;
};

export function allocateStackedReward(input: {
  chatRequestId: string;
  subscriptions: readonly ActiveSubscription[];
  existingContributionKeys?: ReadonlySet<string>;
  completedAt: string;
}): { totalDiamonds: number; contributions: RewardContribution[]; subscriptions: ActiveSubscription[] } {
  if (!input.chatRequestId) throw new TypeError('A chat request ID is required');
  const summary = calculateEntitlements(input.subscriptions, input.completedAt);
  const existing = input.existingContributionKeys ?? new Set<string>();
  const contributions = summary.activeSubscriptions.flatMap((subscription) => {
    const key = `${input.chatRequestId}:${subscription.id}`;
    if (existing.has(key) || subscription.eligibleDiamondRate <= 0) return [];
    return [{ chatRequestId: input.chatRequestId, subscriptionId: subscription.id, planId: subscription.planId, diamonds: subscription.eligibleDiamondRate }];
  });
  const bySubscription = new Map(contributions.map((item) => [item.subscriptionId, item.diamonds]));
  return {
    totalDiamonds: contributions.reduce((sum, item) => sum + item.diamonds, 0),
    contributions,
    subscriptions: input.subscriptions.map((subscription) => ({ ...subscription, earnedDiamonds: subscription.earnedDiamonds + (bySubscription.get(subscription.id) ?? 0) })),
  };
}
