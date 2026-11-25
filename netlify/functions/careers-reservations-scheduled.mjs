export const config = { schedule: '*/5 * * * *' };

export default async function careersReservationsScheduled() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('CAREERS_RECOVERY_CONFIG_MISSING');

  const response = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/careers_reconcile_expired`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_batch: 100 }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`CAREERS_RECOVERY_FAILED_${response.status}`);

  const result = await response.json();
  const counts = ['checked', 'released', 'settled', 'skipped', 'errors'];
  if (!result || typeof result !== 'object' || Array.isArray(result)
    || counts.some(name => !Number.isInteger(result[name]) || result[name] < 0)
    || result.released + result.settled + result.skipped > result.checked) {
    throw new Error('CAREERS_RECOVERY_INVALID_RESULT');
  }
  console.log(JSON.stringify({ job: 'careers-reservations', ...result }));
  if (result.errors > 0) throw new Error('CAREERS_RECOVERY_REQUIRES_ATTENTION');
  return Response.json(result);
}
