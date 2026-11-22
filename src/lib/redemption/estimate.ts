/** Format an informational gross estimate without losing precision on large or fractional totals. */
export function estimateDiamondUsdc(diamonds: string, diamondsPerUsdc: number | null): string | null {
  if (!/^(\d+)(?:\.\d+)?$/.test(diamonds) ||
      diamondsPerUsdc === null || !Number.isSafeInteger(diamondsPerUsdc) || diamondsPerUsdc <= 0) return null;

  const [whole, fraction = ''] = diamonds.split('.');
  const scale = 10n ** BigInt(fraction.length);
  const value = BigInt(whole) * scale + BigInt(fraction || '0');
  const divisor = scale * BigInt(diamondsPerUsdc);
  const cents = (value * 100n + divisor / 2n) / divisor;
  if (value > 0n && cents === 0n) return '< $0.01 USDC';
  return `≈ $${(cents / 100n).toLocaleString('en-US')}.${String(cents % 100n).padStart(2, '0')} USDC`;
}
