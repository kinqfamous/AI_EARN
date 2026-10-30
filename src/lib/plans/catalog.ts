import type { MembershipPlan, PlanId } from '../config';

export type MembershipPlanRow = {
  id: unknown;
  name: unknown;
  price_usdc: unknown;
  daily_chat_limit: unknown;
  diamonds_per_chat: unknown;
  monthly_diamond_cap: unknown;
  enabled: unknown;
};

const PLAN_IDS: readonly PlanId[] = ['free', 'starter', 'basic', 'pro', 'business', 'elite'];

export function mapMembershipPlanRows(rows: readonly MembershipPlanRow[]): MembershipPlan[] {
  const byId = new Map<PlanId, MembershipPlan>();
  for (const row of rows) {
    if (typeof row.id !== 'string' || !PLAN_IDS.includes(row.id as PlanId)) continue;
    if (typeof row.name !== 'string' || typeof row.enabled !== 'boolean') throw new TypeError('Invalid membership plan row');
    const numeric = [row.price_usdc, row.daily_chat_limit, row.diamonds_per_chat, row.monthly_diamond_cap];
    if (numeric.some((value) => typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) {
      throw new TypeError('Invalid membership plan values');
    }
    const plan: MembershipPlan = {
      id: row.id as PlanId,
      name: row.name,
      monthlyPriceUsdc: row.price_usdc as number,
      maxChatsPerUtcDay: row.daily_chat_limit as number,
      diamondsPerEligibleChat: row.diamonds_per_chat as number,
      monthlyDiamondCap: row.monthly_diamond_cap as number,
      enabled: row.enabled,
    };
    if (byId.has(plan.id)) throw new TypeError('Duplicate membership plan');
    byId.set(plan.id, plan);
  }
  if (byId.size !== PLAN_IDS.length) throw new TypeError('Membership plan catalog is incomplete');
  return PLAN_IDS.map((id) => byId.get(id)!);
}
