export type PlanId = 'free' | 'starter' | 'basic' | 'pro' | 'business' | 'elite';

export type MembershipPlan = {
  id: PlanId;
  name: string;
  monthlyPriceUsdc: number;
  diamondsPerEligibleChat: number;
  maxChatsPerUtcDay: number;
  monthlyDiamondCap: number;
  benefits: readonly string[];
};

export const MEMBERSHIP_PLANS = [
  { id: 'free', name: 'Free', monthlyPriceUsdc: 0, diamondsPerEligibleChat: 1, maxChatsPerUtcDay: 10, monthlyDiamondCap: 300, benefits: ['Standard AI access', 'Diamond rewards', 'Basic support'] },
  { id: 'starter', name: 'Starter', monthlyPriceUsdc: 3, diamondsPerEligibleChat: 1, maxChatsPerUtcDay: 25, monthlyDiamondCap: 750, benefits: ['More daily chats', '1 diamond per eligible chat', 'Standard AI access'] },
  { id: 'basic', name: 'Basic', monthlyPriceUsdc: 5, diamondsPerEligibleChat: 1, maxChatsPerUtcDay: 40, monthlyDiamondCap: 1_200, benefits: ['Expanded daily chats', '1 diamond per eligible chat', 'Standard AI access'] },
  { id: 'pro', name: 'Pro', monthlyPriceUsdc: 15, diamondsPerEligibleChat: 2, maxChatsPerUtcDay: 75, monthlyDiamondCap: 4_500, benefits: ['High daily chat limit', '2 diamonds per eligible chat', 'Priority support'] },
  { id: 'business', name: 'Business', monthlyPriceUsdc: 50, diamondsPerEligibleChat: 3, maxChatsPerUtcDay: 150, monthlyDiamondCap: 13_500, benefits: ['Team-ready usage', '3 diamonds per eligible chat', 'Priority support'] },
  { id: 'elite', name: 'Elite', monthlyPriceUsdc: 100, diamondsPerEligibleChat: 4, maxChatsPerUtcDay: 300, monthlyDiamondCap: 36_000, benefits: ['Maximum daily chat limit', '4 diamonds per eligible chat', 'Dedicated priority support'] },
] as const satisfies readonly MembershipPlan[];

export const getPlan = (id: PlanId): MembershipPlan => MEMBERSHIP_PLANS.find((plan) => plan.id === id) ?? MEMBERSHIP_PLANS[0];
export const getDailyDiamondCap = (plan: MembershipPlan): number => plan.diamondsPerEligibleChat * plan.maxChatsPerUtcDay;

export const DEMO_CONFIG = {
  initialDiamondBalance: 12_500,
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
  { label: 'Deposit', href: '/deposit', icon: 'download' },
  { label: 'Withdraw', href: '/withdraw', icon: 'upload' },
  { label: 'Diamond Rewards', href: '/rewards', icon: 'gift' },
  { label: 'Referrals', href: '/referrals', icon: 'users' },
  { label: 'Leaderboard', href: '/leaderboard', icon: 'trophy' },
  { label: 'Membership', href: '/premium', icon: 'crown' },
  { label: 'Settings', href: '/settings', icon: 'settings' },
] as const;
import { INITIAL_REDEMPTION_RATE } from './redemption/pricing.ts';

