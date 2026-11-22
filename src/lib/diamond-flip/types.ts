import type { CoinFace, LaunchState } from './rules';
import type { AcceptedFlipReceipt } from './verify';
export type ClaimQuote = { id: string; gross: string; feeBps: number; fee: string; net: string; expiresAt: string; completedAt: string | null };
export type Flip = { id: string; status: string; choice: CoinFace; outcome: CoinFace | null; wager: string; fee: string; feeBps: number; payout: string | null; commitment: string; seed_reveal: string | null; client_seed: string; created_at: string; last_error: string | null; protocol?:string; receipt?:AcceptedFlipReceipt|null };
export type LiquidityWithdrawal = { id: string; amount: string; status: string; requested_at: string; eligible_at: string; completed_at: string | null; last_error: string | null };
export type FlipSnapshot = {
 serverTime: string; state: LaunchState; stakeEnabled?: boolean; participationEnabled: boolean; launchAt: string | null; audience: string; availabilityVersion: string;
 globalStats?: { availableLiquidity: string; legacyAvailableLiquidity?: string; totalDiamondsWagered: string; totalDiamondsBurned: string };
 gameFeesBurned?: string;
 hasPaidMembership: boolean; terms: { version: string; body: string }; termsAccepted: boolean;
 minWager: string; maxWager: string; wagerIncrement: string; minDeposit: string; availableDiamonds: string; traderFeeBps: number; claimFeeBps: number; totalBurned: string;
 pool: { equity: string; shares: string; exposure: string; claimable: string; withdrawals: string; available: string; reconciled: boolean; providers: number };
 position: { ownershipPercent: string; value: string; shares: string; autoReinvest: boolean; preferenceRevision:string; claimable: string; deposited: string; withdrawn: string; claimed: string; claimedNet: string; claimFeesBurned: string; profitLoss: string };
 withdrawals: LiquidityWithdrawal[]; flips: Flip[]; pendingFlips: string[];
 history: Array<{ id: string; event: string; available: string; pool: string; burn: string; details: { gross?: string; fee_bps?: number; net?: string }; created_at: string }>;
};
