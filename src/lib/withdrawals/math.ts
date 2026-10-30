export const USDC_MICRO_UNITS = 1_000_000n;

export type WithdrawalTerms = Readonly<{
  minWithdrawalDiamonds: bigint;
  maxDailyWithdrawalDiamonds: bigint;
  feeBps: number;
  diamondsPerUsdc: bigint;
  processingNoticeHours: number;
}>;

export type WithdrawalBreakdown = Readonly<{
  requestedDiamonds: bigint;
  grossUsdcBaseUnits: bigint;
  feeUsdcBaseUnits: bigint;
  netUsdcBaseUnits: bigint;
}>;

/** Floor each division to a micro-USDC. The fee is floored from gross. */
export function calculateWithdrawalBreakdown(diamonds: bigint, terms: WithdrawalTerms): WithdrawalBreakdown {
  if (diamonds <= 0n || terms.diamondsPerUsdc <= 0n || !Number.isInteger(terms.feeBps) || terms.feeBps < 0 || terms.feeBps >= 10_000) {
    throw new RangeError('Invalid withdrawal amount or terms');
  }
  const grossUsdcBaseUnits = diamonds * USDC_MICRO_UNITS / terms.diamondsPerUsdc;
  const feeUsdcBaseUnits = grossUsdcBaseUnits * BigInt(terms.feeBps) / 10_000n;
  const netUsdcBaseUnits = grossUsdcBaseUnits - feeUsdcBaseUnits;
  if (netUsdcBaseUnits <= 0n) throw new RangeError('Net payout must be positive');
  return { requestedDiamonds: diamonds, grossUsdcBaseUnits, feeUsdcBaseUnits, netUsdcBaseUnits };
}

export function remainingDailyAllowance(maximum: bigint, alreadySubmitted: bigint): bigint {
  if (maximum < 0n || alreadySubmitted < 0n) throw new RangeError('Daily totals cannot be negative');
  return maximum > alreadySubmitted ? maximum - alreadySubmitted : 0n;
}

export function canSubmitWithdrawal(input: {
  requestedDiamonds: bigint;
  availableDiamonds: bigint;
  alreadySubmittedToday: bigint;
  terms: WithdrawalTerms;
}): { allowed: true; breakdown: WithdrawalBreakdown } | { allowed: false; reason: string } {
  const { requestedDiamonds, availableDiamonds, alreadySubmittedToday, terms } = input;
  if (requestedDiamonds < terms.minWithdrawalDiamonds) return { allowed: false, reason: 'BELOW_MINIMUM' };
  if (requestedDiamonds > remainingDailyAllowance(terms.maxDailyWithdrawalDiamonds, alreadySubmittedToday)) return { allowed: false, reason: 'DAILY_LIMIT' };
  if (requestedDiamonds > availableDiamonds) return { allowed: false, reason: 'INSUFFICIENT_BALANCE' };
  try { return { allowed: true, breakdown: calculateWithdrawalBreakdown(requestedDiamonds, terms) }; }
  catch { return { allowed: false, reason: 'INVALID_PAYOUT' }; }
}

export type WithdrawalStatus =
  | 'pending_review' | 'approved' | 'payout_preparing' | 'payout_submitted'
  | 'confirming' | 'completed' | 'failed_review_required'
  | 'rejected_refund_pending' | 'reconciliation_required' | 'refunded';

export const WITHDRAWAL_STATUS_LABEL: Record<WithdrawalStatus, string> = {
  pending_review: 'Pending Review',
  approved: 'Approved',
  payout_preparing: 'Processing',
  payout_submitted: 'Awaiting Blockchain Confirmation',
  confirming: 'Awaiting Blockchain Confirmation',
  completed: 'Completed',
  failed_review_required: 'Failed — Admin Review Required',
  rejected_refund_pending: 'Rejected — Refund Pending',
  reconciliation_required: 'Reconciliation Required',
  refunded: 'Refunded',
};

export const WITHDRAWAL_REVIEW_NOTICE = 'Withdrawal requires review. Your diamonds remain reserved until the issue is resolved.';
