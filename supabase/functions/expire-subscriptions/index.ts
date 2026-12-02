import { verifySchedulerRequest } from '../_shared/scheduler-auth.mjs';
export {};
const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers });
  if (request.method !== 'POST') return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405, headers });
  const cronSecret = Deno.env.get('EMAIL_CRON_SECRET');
  if (!cronSecret) return Response.json({ error: 'SCHEDULER_AUTH_NOT_CONFIGURED' }, { status: 503, headers });
  if (!await verifySchedulerRequest(request, cronSecret)) return Response.json({ error: 'UNAUTHORIZED' }, { status: 401, headers });
  const url = Deno.env.get('SUPABASE_URL'); const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return Response.json({ error: 'CONFIGURATION_MISSING' }, { status: 503, headers });
  const result = await fetch(`${url}/rest/v1/rpc/expire_due_subscriptions`, { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: '{}' });
  if (!result.ok) return Response.json({ error: 'EXPIRATION_FAILED' }, { status: 503, headers });
  // Reuse the hourly maintenance invocation. Reward activation itself is selected
  // by database time; this only records its idempotent central audit event.
  const audit = await fetch(`${url}/rest/v1/rpc/record_reward_policy_activations`, { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: '{}' });
  if (!audit.ok) return Response.json({ error: 'REWARD_POLICY_AUDIT_RETRY_REQUIRED' }, { status: 503, headers });
  const retention = await fetch(`${url}/rest/v1/rpc/cleanup_chat_reliability_events`, { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_batch_size: 5000 }) });
  if (!retention.ok) return Response.json({ error: 'CHAT_RELIABILITY_RETENTION_RETRY_REQUIRED' }, { status: 503, headers });
  return Response.json({ expired: await result.json(), reliabilityEventsDeleted: await retention.json() }, { headers });
});
