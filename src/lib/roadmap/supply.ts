export type SupplyStatus = 'verified' | 'unavailable' | 'unreconciled';
export type SupplyResponse = {
  status: SupplyStatus;
  dataTimestamp: string | null;
  totalSupply: string | null;
  circulatingSupply: string | null;
  totalBurned: string | null;
  stakedLocked: string | null;
};
export function unavailableSupply(status: Exclude<SupplyStatus, 'verified'> = 'unavailable'): SupplyResponse {
  return { status, dataTimestamp: null, totalSupply: null, circulatingSupply: null, totalBurned: null, stakedLocked: null };
}
// Public Total Supply is lifetime minted, including burned diamonds.
// The existing database RPC retains its outstanding-supply field and financial
// invariant. Validate that snapshot before mapping it to the public definition.
// Exact integer validation avoids precision loss above Number.MAX_SAFE_INTEGER.
// Allowlist the response: no internal RPC fields can reach public visitors.
export function validateSupply(raw: unknown): SupplyResponse {
  if (!raw || typeof raw !== 'object') return unavailableSupply();
  const row = raw as Record<string, unknown>;
  if (row.status !== 'verified') return unavailableSupply(row.status === 'unreconciled' ? 'unreconciled' : 'unavailable');
  const keys = ['totalSupply', 'circulatingSupply', 'totalBurned', 'stakedLocked', 'lifetimeMinted'] as const;
  if (keys.some(key => typeof row[key] !== 'string' || !/^\d+$/.test(row[key] as string))) return unavailableSupply('unreconciled');
  const [outstanding, circulating, burned, locked, minted] = keys.map(key => BigInt(row[key] as string));
  if (minted - burned !== outstanding || circulating + locked !== outstanding) return unavailableSupply('unreconciled');
  if (typeof row.dataTimestamp !== 'string' || !Number.isFinite(Date.parse(row.dataTimestamp))) return unavailableSupply();
  return { status: 'verified', dataTimestamp: row.dataTimestamp, totalSupply: String(minted), circulatingSupply: String(circulating), totalBurned: String(burned), stakedLocked: String(locked) };
}
