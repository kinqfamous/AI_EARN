export type RewardBucket = {
  key: string;
  kind: 'free' | 'paid';
  dailyChatSlots: number;
  dailyDiamondBudget: number;
  monthlyRemaining: number;
  dailyEarned?: number;
  usedSlots?: number;
};

export type RewardSlot = { bucketKey: string; kind: 'free' | 'paid'; ordinal: number; diamonds: number };

/** Selects the next midpoint-scheduled bucket and applies its exact daily budget distribution. */
export function nextRewardSlot(buckets: readonly RewardBucket[]): RewardSlot | null {
  let selected: { bucket: RewardBucket; ordinal: number; score: number; diamonds: number } | null = null;
  for (const bucket of [...buckets].sort((a, b) => a.key.localeCompare(b.key))) {
    const used = bucket.usedSlots ?? 0;
    const earned = bucket.dailyEarned ?? 0;
    if (![bucket.dailyChatSlots, bucket.dailyDiamondBudget, bucket.monthlyRemaining, used, earned].every(Number.isSafeInteger)
      || bucket.dailyChatSlots < 0 || bucket.dailyDiamondBudget < 0 || bucket.monthlyRemaining < 0 || used < 0 || earned < 0) {
      throw new RangeError('Invalid reward bucket');
    }
    if (bucket.dailyChatSlots === 0 || used >= bucket.dailyChatSlots) continue;
    const ordinal = used + 1;
    const base = Math.floor(bucket.dailyDiamondBudget / bucket.dailyChatSlots);
    const remainder = bucket.dailyDiamondBudget % bucket.dailyChatSlots;
    const diamonds = Math.min(base + (ordinal <= remainder ? 1 : 0), bucket.monthlyRemaining,
      Math.max(0, bucket.dailyDiamondBudget - earned));
    if (diamonds <= 0) continue;
    const score = (used + 0.5) / bucket.dailyChatSlots;
    if (!selected || score < selected.score || (score === selected.score && bucket.key < selected.bucket.key)) {
      selected = { bucket, ordinal, score, diamonds };
    }
  }
  return selected ? { bucketKey: selected.bucket.key, kind: selected.bucket.kind, ordinal: selected.ordinal, diamonds: selected.diamonds } : null;
}

export function buildRewardSchedule(buckets: readonly RewardBucket[]): RewardSlot[] {
  const state = buckets.map((bucket) => ({ ...bucket, usedSlots: bucket.usedSlots ?? 0, dailyEarned: bucket.dailyEarned ?? 0 }));
  const slots: RewardSlot[] = [];
  for (;;) {
    const slot = nextRewardSlot(state);
    if (!slot) return slots;
    slots.push(slot);
    const bucket = state.find((item) => item.key === slot.bucketKey)!;
    bucket.usedSlots = slot.ordinal;
    bucket.dailyEarned = (bucket.dailyEarned ?? 0) + slot.diamonds;
    bucket.monthlyRemaining -= slot.diamonds;
  }
}
