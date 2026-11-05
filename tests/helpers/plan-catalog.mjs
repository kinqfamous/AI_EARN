import { mapMembershipPlanRows } from '../../src/lib/plans/catalog.ts';

export const planRows = [
  { id: 'free', name: 'Free', price_usdc: 0, daily_chat_limit: 10, diamonds_per_chat: 1, monthly_diamond_cap: 300, referral_limit: 5, enabled: true },
  { id: 'starter', name: 'Starter', price_usdc: 3, daily_chat_limit: 19, diamonds_per_chat: 1, monthly_diamond_cap: 570, referral_limit: 20, enabled: true },
  { id: 'basic', name: 'Basic', price_usdc: 5, daily_chat_limit: 16, diamonds_per_chat: 2, monthly_diamond_cap: 960, referral_limit: 50, enabled: true },
  { id: 'pro', name: 'Pro', price_usdc: 15, daily_chat_limit: 32, diamonds_per_chat: 3, monthly_diamond_cap: 2_880, referral_limit: null, enabled: true },
  { id: 'business', name: 'Business', price_usdc: 50, daily_chat_limit: 80, diamonds_per_chat: 4, monthly_diamond_cap: 9_600, referral_limit: null, enabled: true },
  { id: 'elite', name: 'Elite', price_usdc: 100, daily_chat_limit: 134, diamonds_per_chat: 5, monthly_diamond_cap: 20_100, referral_limit: null, enabled: true },
];

export const plans = mapMembershipPlanRows(planRows);
