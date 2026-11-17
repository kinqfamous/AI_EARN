import 'server-only';

/** Never return or log raw SQL messages, evidence, tokens or submitted identifiers. */
export function fraudFailure(error: unknown, operation: string, requestId: string, startedAt: number) {
  const databaseError = error as { databaseCode?: unknown; status?: unknown } | null;
  const databaseCode = typeof databaseError?.databaseCode === 'string' && /^[A-Z0-9]{5,10}$/.test(databaseError.databaseCode)
    ? databaseError.databaseCode : 'unknown';
  console.error('[fraud-monitoring-failed]', { operation, requestId, databaseCode,
    status: typeof databaseError?.status === 'number' ? databaseError.status : 'unknown',
    durationMs: Math.max(0, Date.now() - startedAt) });
  const code = databaseCode === '42501' ? 'FRAUD_MONITORING_PERMISSIONS_REQUIRED'
    : ['PGRST202', 'PGRST205', '42883', '42P01', '3F000'].includes(databaseCode) ? 'FRAUD_MONITORING_MIGRATION_REQUIRED'
      : 'FRAUD_MONITORING_UNAVAILABLE';
  return { code, requestId };
}
