export const config = { schedule: '* * * * *' };

export default async function sendEmailsScheduled() {
  const result = await invokeScheduler('send-emails');
  console.log(JSON.stringify({ job: 'send-emails', status: result.status }));
  return Response.json({ ok: true, status: result.status });
}

async function invokeScheduler(functionName) {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const secret = process.env.EMAIL_CRON_SECRET;
  if (!url || !publicKey || !secret) throw new Error('EMAIL_SCHEDULER_CONFIGURATION_MISSING');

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
  if (!response.ok) throw new Error(`EMAIL_SCHEDULER_REQUEST_FAILED_${response.status}`);
  return { status: response.status };
}
