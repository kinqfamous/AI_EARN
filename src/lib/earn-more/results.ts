import { maskPublicUsername } from '../leaderboard/privacy.ts';

export type WinnerAllocation = { user_id: string; amount: string; claimed_at: string | null };
export type PublicWinner = { username: string; amount: string; status: 'Won' | 'Claimed' };

export function groupPredictionWinners(rows: WinnerAllocation[], usernames: Map<string, string>): PublicWinner[] {
  const grouped = new Map<string, { amount: bigint; allClaimed: boolean }>();
  for (const row of rows) {
    const prior = grouped.get(row.user_id) ?? { amount: 0n, allClaimed: true };
    prior.amount += BigInt(row.amount);
    prior.allClaimed &&= row.claimed_at !== null;
    grouped.set(row.user_id, prior);
  }
  return [...grouped].map(([userId, value]) => ({
    username: maskPublicUsername(usernames.get(userId) ?? 'user'),
    amount: value.amount.toString(),
    status: value.allClaimed ? 'Claimed' as const : 'Won' as const,
  })).sort((a, b) => {
    const difference = BigInt(b.amount) - BigInt(a.amount);
    return difference > 0n ? 1 : difference < 0n ? -1 : a.username.localeCompare(b.username);
  });
}
