export const config = { schedule: '* * * * *' };
export default async function diamondFlipScheduled() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('DIAMOND_FLIP_SCHEDULER_CONFIG_MISSING');
  // Deliberately independent of game enabled, subscription and launch state.
  const response = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/diamond_flip_tick`, {
    method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: '{}', signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) throw new Error(`DIAMOND_FLIP_TICK_FAILED_${response.status}`);
  const result = await response.json();
  if (!result || !Number.isInteger(result.processed) || result.processed < 0 || !Number.isInteger(result.failed) || result.failed < 0) throw new Error('DIAMOND_FLIP_TICK_INVALID_RESULT');
  if (result.failed > 0) throw new Error('DIAMOND_FLIP_RECOVERY_REQUIRES_ATTENTION');
  return Response.json(result);
}
