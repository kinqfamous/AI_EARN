export type EarnMoreNotificationStrategy = 'activity' | 'item';
export type EarnMoreOpportunity = { itemId: string; contentVersion: string };

/**
 * Activity-level notifications collapse all available opportunities into one
 * unread indicator. Item-level notifications count each unread item/version.
 */
export const earnMoreNotificationStrategies: Record<string, EarnMoreNotificationStrategy> = {
  predict_number: 'activity',
  diamond_flip: 'activity',
  sponsored_tasks: 'item',
};

export function opportunityKey(opportunity: EarnMoreOpportunity) {
  return `${opportunity.itemId}\u0000${opportunity.contentVersion}`;
}

export function countUnreadOpportunities(
  strategy: EarnMoreNotificationStrategy,
  available: EarnMoreOpportunity[],
  viewed: Set<string>,
) {
  const viewedKeys = new Set(viewed);
  if (strategy === 'activity') {
    return available.some((item) => !viewedKeys.has(opportunityKey(item))) ? 1 : 0;
  }
  return [...new Set(available.map(opportunityKey))].filter((key) => !viewedKeys.has(key)).length;
}
