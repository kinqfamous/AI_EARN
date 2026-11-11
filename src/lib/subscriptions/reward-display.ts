import type { EntitlementSummary } from './entitlements';

/** An allocation may use any eligible bucket; a fixed paid reply rate is misleading. */
export function rewardReplyLabel(entitlements: Pick<EntitlementSummary, 'policyActive' | 'dailyDiamondPotential' | 'eligibleDiamondsPerChat'>): string {
  if (!entitlements.policyActive) return `${entitlements.eligibleDiamondsPerChat} ◆ / eligible reply`;
  return entitlements.dailyDiamondPotential > 0 ? 'Rewards vary by eligible chat' : 'No eligible rewards remaining';
}

export function rewardBudgetLabel(policyActive?: boolean): string {
  return policyActive ? 'Remaining daily reward budget' : 'Diamond earning limit today';
}
