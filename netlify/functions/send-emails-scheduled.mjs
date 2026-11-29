export const config = { schedule: '*/5 * * * *' };

export default async function sendEmailsScheduled() {
  const startedAt = Date.now();
  try {
    const result = await invokeScheduler('send-emails');
    console.log(JSON.stringify({ job: 'send-emails', status: result.status, durationMs: Date.now() - startedAt }));
    return Response.json({ ok: true, status: result.status });
  } catch (error) {
    const code = error instanceof Error && /^EMAIL_SCHEDULER_[A-Z0-9_]+$/.test(error.message) ? error.message : 'EMAIL_SCHEDULER_NETWORK_OR_TIMEOUT';
    console.error(JSON.stringify({ job: 'send-emails', stage: 'relay', code, durationMs: Date.now() - startedAt }));
    throw new Error(code);
  }
}

async function invokeScheduler(functionName) {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const secret = process.env.EMAIL_CRON_SECRET;
  if (!url || !publicKey || !secret) throw new Error('EMAIL_SCHEDULER_CONFIGURATION_MISSING');
  if (secret.length < 32) throw new Error('EMAIL_SCHEDULER_SECRET_TOO_SHORT');

  const endpoint = new URL(`/functions/v1/${functionName}`, url);
  if (endpoint.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(endpoint.hostname)) {
    throw new Error('EMAIL_SCHEDULER_URL_MUST_USE_HTTPS');
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      apikey: publicKey,
      authorization: `Bearer ${secret}`,
      'content-type': 'application/json',
    },
    body: '{}',
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => ({}));
    const allowed = new Set(['SCHEDULER_AUTH_NOT_CONFIGURED', 'UNAUTHORIZED', 'EMAIL_CONFIGURATION_MISSING', 'EMAIL_TRANSPORT_CONFIGURATION_MISSING', 'INVALID_APP_URL', 'EMAIL_WORKER_UNAVAILABLE']);
    console.error(JSON.stringify({ job: 'send-emails', stage: 'upstream', status: response.status,
      code: allowed.has(failure?.error) ? failure.error : 'UPSTREAM_FAILURE' }));
    throw new Error(`EMAIL_SCHEDULER_REQUEST_FAILED_${response.status}`);
  }
  return { status: response.status };
}
