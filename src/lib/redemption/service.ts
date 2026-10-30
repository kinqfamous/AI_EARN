import type { DiamondBalance } from './accounting';
import type { RateChangeAudit, RedemptionRate } from './pricing';

export type RedemptionQuote = Readonly<{
  id: string;
  userId: string;
  rateId: string;
  rateDiamondsPerUsdc: bigint;
  diamonds: bigint;
  payoutBaseUnits: bigint;
  feeBaseUnits: bigint;
  expiresAt: string;
  createdAt: string;
  status: 'open' | 'accepted' | 'expired' | 'cancelled';
}>;

export type WithdrawalStatus =
  | 'pending_review'
  | 'approved'
  | 'payout_submitted'
  | 'reconciliation'
  | 'completed'
  | 'rejected';

export type WithdrawalRequest = Readonly<{
  id: string;
  userId: string;
  quoteId: string;
  diamondAmount: bigint;
  payoutBaseUnits: bigint;
  rateId: string;
  rateDiamondsPerUsdc: bigint;
  walletAddress: string;
  status: WithdrawalStatus;
  payoutSignature: string | null;
  createdAt: string;
  completedAt: string | null;
}>;

export type AdminSupplyStats = Readonly<{
  totalIssued: bigint;
  totalBurned: bigint;
  totalOtherRetirements: bigint;
  totalOutstanding: bigint;
  totalReserved: bigint;
  totalUsdcPaidBaseUnits: bigint;
  pendingLiabilityBaseUnits: bigint;
  availableReserveBaseUnits: bigint;
  currentRate: RedemptionRate;
  recentRedemptions: readonly WithdrawalRequest[];
}>;

/** Implement against authenticated server routes and database transactions. */
export interface RedemptionService {
  getPublishedRate(): Promise<RedemptionRate | null>;
  getBalance(): Promise<DiamondBalance>;
  createQuote(diamonds: bigint, idempotencyKey: string): Promise<RedemptionQuote>;
  acceptQuote(quoteId: string, walletAddress: string, idempotencyKey: string): Promise<WithdrawalRequest>;
  getWithdrawals(): Promise<readonly WithdrawalRequest[]>;
}

/** These operations require a server-verified administrator role. */
export interface AdminRedemptionService {
  getSupplyStats(): Promise<AdminSupplyStats>;
  publishRate(next: RedemptionRate, reason: string, idempotencyKey: string): Promise<RateChangeAudit>;
  reviewWithdrawal(requestId: string, approve: boolean, idempotencyKey: string): Promise<WithdrawalRequest>;
  recordFinalizedPayout(requestId: string, signature: string, idempotencyKey: string): Promise<WithdrawalRequest>;
  markPayoutUncertain(requestId: string, reason: string, idempotencyKey: string): Promise<WithdrawalRequest>;
}

export class RedemptionUnavailableError extends Error {
  constructor() { super('Redemption is unavailable until authenticated payout infrastructure and funded reserves are configured.'); }
}

export const unavailableRedemptionService: RedemptionService = {
  async getPublishedRate() { return null; },
  async getBalance() { throw new RedemptionUnavailableError(); },
  async createQuote() { throw new RedemptionUnavailableError(); },
  async acceptQuote() { throw new RedemptionUnavailableError(); },
  async getWithdrawals() { return []; },
};
