/** USDC uses six decimal places. All settlement amounts use bigint base units. */
export const USDC_BASE_UNITS = 1_000_000n;

export type RedemptionRate = Readonly<{
  id: string;
  diamondsPerUsdc: bigint;
  effectiveAt: string | null;
  publishedAt: string | null;
  status: 'draft' | 'published' | 'retired';
}>;

/** Initial administrator-managed policy draft. Publishing requires a trusted backend. */
export const INITIAL_REDEMPTION_RATE: RedemptionRate = {
  id: 'initial-100-diamonds-per-usdc',
  diamondsPerUsdc: 100n,
  effectiveAt: null,
  publishedAt: null,
  status: 'draft',
};

export type PricingPolicy = Readonly<{
  mode: 'ADMIN_MANAGED';
  automaticPricingEnabled: false;
  fundedReserveRequired: true;
}>;

export const PRICING_POLICY: PricingPolicy = {
  mode: 'ADMIN_MANAGED',
  automaticPricingEnabled: false,
  fundedReserveRequired: true,
};

export type RateChangeAudit = Readonly<{
  id: string;
  previousRateId: string;
  previousDiamondsPerUsdc: bigint;
  newRateId: string;
  newDiamondsPerUsdc: bigint;
  effectiveAt: string;
  administratorId: string;
  reason: string;
  auditedAt: string;
}>;

export function calculateUsdcBaseUnits(diamonds: bigint, diamondsPerUsdc: bigint): bigint {
  if (diamonds < 0n) throw new RangeError('Diamond amount cannot be negative');
  if (diamondsPerUsdc <= 0n) throw new RangeError('Redemption rate must be positive');
  return diamonds * USDC_BASE_UNITS / diamondsPerUsdc;
}

export function parseDiamondAmount(value: string): bigint | null {
  const trimmed = value.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return null;
  return BigInt(trimmed);
}

export function formatUsdcBaseUnits(baseUnits: bigint): string {
  const negative = baseUnits < 0n;
  const absolute = negative ? -baseUnits : baseUnits;
  const whole = absolute / USDC_BASE_UNITS;
  const fraction = (absolute % USDC_BASE_UNITS).toString().padStart(6, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole.toLocaleString('en-US')}.${fraction.padEnd(2, '0')}`;
}
