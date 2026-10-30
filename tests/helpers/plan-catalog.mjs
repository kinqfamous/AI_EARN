import { mapMembershipPlanRows } from '../../src/lib/plans/catalog.ts';

export const planRows = [
  { id: 'free', name: 'Free', price_usdc: 0, daily_chat_limit: 10, diamonds_per_chat: 1, monthly_diamond_cap: 100, enabled: true },
  { id: 'starter', name: 'Starter', price_usdc: 3, daily_chat_limit: 25, diamonds_per_chat: 1, monthly_diamond_cap: 450, enabled: true },
  { id: 'basic', name: 'Basic', price_usdc: 5, daily_chat_limit: 40, diamonds_per_chat: 1, monthly_diamond_cap: 900, enabled: true },
  { id: 'pro', name: 'Pro', price_usdc: 15, daily_chat_limit: 75, diamonds_per_chat: 2, monthly_diamond_cap: 3_000, enabled: true },
  { id: 'business', name: 'Business', price_usdc: 50, daily_chat_limit: 150, diamonds_per_chat: 3, monthly_diamond_cap: 11_500, enabled: true },
  { id: 'elite', name: 'Elite', price_usdc: 100, daily_chat_limit: 300, diamonds_per_chat: 4, monthly_diamond_cap: 25_000, enabled: true },
];

export const plans = mapMembershipPlanRows(planRows);
