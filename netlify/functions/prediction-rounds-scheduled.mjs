export const config = { schedule: '* * * * *' };
export default async function predictionRoundsScheduled() {
  const startedAt = Date.now();
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('PREDICTION_SCHEDULER_CONFIG_MISSING');
  const allowNewParticipation = process.env.PREDICTION_GAME_ENABLED === 'true';
  const response = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/prediction_tick`, {
    method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_allow_new_participation: allowNewParticipation }), signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) {
    console.error(JSON.stringify({ job: 'prediction-rounds', outcome: 'rpc_error', httpStatus: response.status }));
    throw new Error(`PREDICTION_TICK_FAILED_${response.status}`);
  }
  const result = await response.json();
  const failed = Number(result?.failed);
  const processed = Number(result?.processed);
  if (!result || typeof result !== 'object' || Array.isArray(result)
    || !Number.isInteger(failed) || failed < 0
    || !Number.isInteger(processed) || processed < 0
    || (result.skipped !== undefined && typeof result.skipped !== 'string')) {
    console.error(JSON.stringify({ job: 'prediction-rounds', outcome: 'invalid_rpc_result' }));
    throw new Error('PREDICTION_TICK_INVALID_RESULT');
  }
  try {
    const notificationResponse = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/prediction_notify_claimed_winners`, {
      method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: '{}', signal: AbortSignal.timeout(5_000),
    });
    if (notificationResponse.ok) {
      console.log(JSON.stringify({ job: 'prediction-rounds', outcome: 'winner_notifications_reconciled', inserted: await notificationResponse.json() }));
    } else {
      console.error(JSON.stringify({ job: 'prediction-rounds', outcome: 'winner_notification_retry_pending', httpStatus: notificationResponse.status }));
    }
  } catch {
    // Notification retries are independent of already committed wallet claims.
    console.error(JSON.stringify({ job: 'prediction-rounds', outcome: 'winner_notification_retry_pending' }));
  }
  if (failed > 0) {
    console.error(JSON.stringify({ job: 'prediction-rounds', outcome: 'settlement_failure', failed }));
    throw new Error('PREDICTION_SETTLEMENT_FAILURE');
  }
  console.log(JSON.stringify({ job: 'prediction-rounds', outcome: result.skipped ? 'skipped' : 'success', processed, allowNewParticipation, durationMs: Date.now() - startedAt }));
  return Response.json(result);
}
