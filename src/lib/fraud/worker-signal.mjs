// Called only after an existing worker has observed a concrete financial outcome.
export async function recordCommittedMonitoringSignal(url, serviceKey, source, references) {
  if (process.env.FRAUD_MONITORING_ENABLED !== 'true') return;
  try {
    const response = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/fraud_record_committed_signal`, {
      method: 'POST', redirect: 'error',
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_source: source, p_references: references }),
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) throw new Error('Monitoring RPC failed');
  } catch {
    console.warn('[fraud-monitoring] committed worker signal unavailable');
  }
}
