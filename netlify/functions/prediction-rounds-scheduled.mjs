export const config = { schedule: '* * * * *' };
export default async function predictionRoundsScheduled() {
  if (process.env.PREDICTION_GAME_ENABLED !== 'true') return Response.json({ disabled: true });
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('PREDICTION_SCHEDULER_CONFIG_MISSING');
  const response = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/prediction_tick`, {
    method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: '{}', signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`PREDICTION_TICK_FAILED_${response.status}`);
  const result = await response.json();
  console.log(JSON.stringify({ job: 'prediction-rounds', ...result }));
  return Response.json(result);
}
