export type PlanId = 'free' | 'starter' | 'basic' | 'pro' | 'business' | 'elite';

export type MembershipPlan = {
  id: PlanId;
  name: string;
  monthlyPriceUsdc: number;
  diamondsPerEligibleChat: number;
  maxChatsPerUtcDay: number;
  monthlyDiamondCap: number;
  enabled: boolean;
  referralLimit: number | null;
  paidChatsPerUtcDay?: number;
  dailyDiamondBudget?: number;
  totalChatsPerUtcDay?: number;
  totalDiamondsPerUtcDay?: number;
  rewardPolicyEffectiveAt?: string;
  rewardPolicyUpcoming?: boolean;
  grossRoiPercent?: number | null;
};

export type PublicSubscriptionPromotion = {
  id: string;
  planId: PlanId;
  name: string;
  discountType: 'percentage' | 'fixed_usd';
  discountValue: number;
  endAt: string;
  bannerText: string | null;
};

export const DEMO_CONFIG = {
  redemption: {
    enabled: false,
    initialRate: INITIAL_REDEMPTION_RATE,
    minimumDiamonds: null as number | null,
    feeBaseUnits: null as bigint | null,
    note: 'The initial 100 diamonds per USDC rate is a draft. Redemption is unavailable until an administrator publishes and funds a policy.',
  },
  dailyResetTimezone: 'UTC',
  demoMode: true,
} as const;

export const routes = [
  { label: 'Dashboard', href: '/dashboard', icon: 'home' },
  { label: 'AI Chat', href: '/chat', icon: 'chat' },
  { label: 'My Wallet', href: '/wallet', icon: 'wallet' },
  { label: 'Deposit', href: '/deposit', icon: 'download' },
  { label: 'Withdraw', href: '/withdraw', icon: 'upload' },
  { label: 'Diamond Rewards', href: '/rewards', icon: 'gift' },
  { label: 'Referrals', href: '/referrals', icon: 'users' },
  { label: 'Leaderboard', href: '/leaderboard', icon: 'trophy' },
  { label: 'Membership', href: '/premium', icon: 'crown' },
  { label: 'Settings', href: '/settings', icon: 'settings' },
] as const;
import { INITIAL_REDEMPTION_RATE } from './redemption/pricing.ts';

