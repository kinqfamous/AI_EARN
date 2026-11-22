export type DiamondSpinDisplayResult = {
  matches: number[];
  kind: string;
  wager?: string;
  fee: string;
};

export function diamondSpinResultCopy(result: DiamondSpinDisplayResult): {
  matched: boolean;
  loss: string | null;
  showFeeDisclosure: boolean;
} {
  const matched = result.matches.some(value => value > 0);
  const loss = !matched && result.kind === 'paid' && typeof result.wager === 'string' && /^\d+$/.test(result.wager)
    ? `Lost ${Number(result.wager).toLocaleString()} Diamonds.`
    : null;
  return { matched, loss, showFeeDisclosure: matched && result.fee !== '0' };
}
