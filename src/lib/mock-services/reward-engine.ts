import type { EntitlementSummary, RewardContribution } from '@/lib/subscriptions/entitlements';

/** Demo-only reward simulation. A trusted backend must issue real ledger credits. */
export type DemoRewardEvent = {
  id: string;
  createdAt: string;
  contributions: RewardContribution[];
  diamonds: number;
  kind: 'eligible-chat';
};

const creditedUserMessageIds = new Set<string>();

export function issueDemoChatRewardOnce(userMessageId: string, entitlements: EntitlementSummary): DemoRewardEvent | null {
  if (!userMessageId || creditedUserMessageIds.has(userMessageId)) return null;
  creditedUserMessageIds.add(userMessageId);
  return { id: `demo-reward-${userMessageId}`, createdAt: new Date().toISOString(), contributions: [], diamonds: entitlements.eligibleDiamondsPerChat, kind: 'eligible-chat' };
}
