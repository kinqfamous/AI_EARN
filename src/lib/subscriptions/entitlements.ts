import type { MembershipPlan, PlanId } from '../config.ts';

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
  dailyDiamondBudget?: number;
};

export type EntitlementSummary = {
  activeSubscriptions: SubscriptionEntitlement[];
  activeSubscriptionCount: number;
  dailyChatLimit: number;
  eligibleDiamondsPerChat: number;
  dailyDiamondPotential: number;
  isFreeFallback: boolean;
  policyActive?: boolean;
  policyEffectiveAt?: string;
  freeDailyChatLimit?: number;
  freeDailyDiamondBudget?: number;
  remainingRewardSlots?: number;
  combinedChatRemaining?: number;
  combinedChatLimit?: number;
  rollingDiamondCapacityRemaining?: number;
  freeRollingCapReached?: boolean;
  freeRemainingThirtyDayCapacity?: number;
  freeNextEligibleAt?: string | null;
  rewardReservationExpiresAt?: string | null;
  rewardPolicyNextAt?: string | null;
  serverTime?: string;
  chatRewardRestricted?: boolean;
  complimentaryFreePlanEntitlement?: {
    id: string;
    planId: PaidPlanId;
    startsAt: string;
    expiresAt: string;
  } | null;
};

const timestamp = (value: string): number => {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new TypeError(`Invalid subscription timestamp: ${value}`);
  return parsed;
};

export function calculateEntitlements(
  subscriptions: readonly ActiveSubscription[],
  at: string,
  plans: readonly MembershipPlan[],
  freeEarnedInPeriod = 0,
): EntitlementSummary {
  const now = timestamp(at);
  if (!Number.isSafeInteger(freeEarnedInPeriod) || freeEarnedInPeriod < 0) throw new RangeError('Invalid Free plan-period earnings');
  const active = subscriptions.filter((subscription) => timestamp(subscription.activatedAt) <= now && now < timestamp(subscription.expiresAt));
  if (active.length > 3) throw new RangeError('At most three different paid subscriptions can be active');
  if (new Set(active.map((subscription) => subscription.planId)).size !== active.length) throw new RangeError('Duplicate active paid tiers are not allowed');
  const planById = new Map(plans.filter((plan) => plan.enabled).map((plan) => [plan.id, plan]));

  const activeSubscriptions = active.map((subscription): SubscriptionEntitlement => {
    const plan = planById.get(subscription.planId);
    if (!plan) throw new RangeError(`Missing enabled plan configuration: ${subscription.planId}`);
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
    const free = planById.get('free');
    if (!free) throw new RangeError('Missing enabled Free plan configuration');
    const remainingDiamondCapacity = Math.max(0, free.monthlyDiamondCap - freeEarnedInPeriod);
    const eligibleDiamondsPerChat = Math.min(free.diamondsPerEligibleChat, remainingDiamondCapacity);
    return {
      activeSubscriptions: [],
      activeSubscriptionCount: 0,
      dailyChatLimit: free.maxChatsPerUtcDay,
      eligibleDiamondsPerChat,
      dailyDiamondPotential: Math.min(remainingDiamondCapacity, eligibleDiamondsPerChat * free.maxChatsPerUtcDay),
      isFreeFallback: true,
    };
  }

  return {
    activeSubscriptions,
    activeSubscriptionCount: activeSubscriptions.length,
    dailyChatLimit: activeSubscriptions.reduce((sum, item) => sum + item.dailyChatLimit, 0),
    eligibleDiamondsPerChat: activeSubscriptions.reduce((sum, item) => sum + item.eligibleDiamondRate, 0),
    dailyDiamondPotential: activeSubscriptions.reduce((sum, item) => sum + Math.min(
      item.remainingDiamondCapacity, item.eligibleDiamondRate * item.dailyChatLimit,
    ), 0),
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
  plans: readonly MembershipPlan[];
  existingContributionKeys?: ReadonlySet<string>;
  dailyEarnedBySubscription?: ReadonlyMap<string, number>;
  completedAt: string;
}): { totalDiamonds: number; contributions: RewardContribution[]; subscriptions: ActiveSubscription[] } {
  if (!input.chatRequestId) throw new TypeError('A chat request ID is required');
  const summary = calculateEntitlements(input.subscriptions, input.completedAt, input.plans);
  const existing = input.existingContributionKeys ?? new Set<string>();
  const dailyEarned = input.dailyEarnedBySubscription ?? new Map<string, number>();
  const contributions = summary.activeSubscriptions.flatMap((subscription) => {
    const key = `${input.chatRequestId}:${subscription.id}`;
    const alreadyEarnedToday = dailyEarned.get(subscription.id) ?? 0;
    if (!Number.isSafeInteger(alreadyEarnedToday) || alreadyEarnedToday < 0) throw new RangeError('Invalid daily subscription earnings');
    const dailyAllowance = subscription.dailyChatLimit * subscription.diamondsPerEligibleChat;
    const diamonds = Math.min(subscription.eligibleDiamondRate, Math.max(0, dailyAllowance - alreadyEarnedToday));
    if (existing.has(key) || diamonds <= 0) return [];
    return [{ chatRequestId: input.chatRequestId, subscriptionId: subscription.id, planId: subscription.planId, diamonds }];
  });
  const bySubscription = new Map(contributions.map((item) => [item.subscriptionId, item.diamonds]));
  return {
    totalDiamonds: contributions.reduce((sum, item) => sum + item.diamonds, 0),
    contributions,
    subscriptions: input.subscriptions.map((subscription) => ({ ...subscription, earnedDiamonds: subscription.earnedDiamonds + (bySubscription.get(subscription.id) ?? 0) })),
  };
}
