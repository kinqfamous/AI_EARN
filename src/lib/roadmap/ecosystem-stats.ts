export type EcosystemStats = {
  status: 'verified' | 'unavailable';
  registeredUsers: string | null;
  totalPaidUsdcBaseUnits: string | null;
  payoutCount: string | null;
  dataTimestamp: string | null;
};

export function unavailableEcosystemStats(): EcosystemStats {
  return { status: 'unavailable', registeredUsers: null, totalPaidUsdcBaseUnits: null, payoutCount: null, dataTimestamp: null };
}

export function validateEcosystemStats(raw: unknown): EcosystemStats {
  if (!raw || typeof raw !== 'object') return unavailableEcosystemStats();
  const row = raw as Record<string, unknown>;
  if (typeof row.registeredUsers !== 'string' || !/^\d+$/.test(row.registeredUsers) ||
      typeof row.totalPaidUsdcBaseUnits !== 'string' || !/^\d+$/.test(row.totalPaidUsdcBaseUnits) ||
      typeof row.payoutCount !== 'string' || !/^\d+$/.test(row.payoutCount) ||
      typeof row.dataTimestamp !== 'string' || !Number.isFinite(Date.parse(row.dataTimestamp))) return unavailableEcosystemStats();
  return { status: 'verified', registeredUsers: BigInt(row.registeredUsers).toString(),
    totalPaidUsdcBaseUnits: BigInt(row.totalPaidUsdcBaseUnits).toString(), payoutCount: BigInt(row.payoutCount).toString(), dataTimestamp: row.dataTimestamp };
}

export function validatePublicPayoutSignature(raw: unknown): string | null {
  return typeof raw === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(raw) ? raw : null;
}
