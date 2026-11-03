export {};
const corsHeaders = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, svix-id, svix-timestamp, svix-signature', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  const supabaseUrl = Deno.env.get('SUPABASE_URL'); const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const secret = Deno.env.get('RESEND_WEBHOOK_SECRET');
  if (!supabaseUrl || !serviceKey || !secret) return json({ error: 'WEBHOOK_CONFIGURATION_MISSING' }, 503);
  const id = request.headers.get('svix-id') || ''; const timestamp = request.headers.get('svix-timestamp') || ''; const signature = request.headers.get('svix-signature') || '';
  if (!id || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return json({ error: 'INVALID_WEBHOOK_HEADERS' }, 401);
  const body = await request.text(); const keyText = secret.replace(/^whsec_/, '');
  let keyBytes: Uint8Array;
  try { keyBytes = Uint8Array.from(atob(keyText), (char) => char.charCodeAt(0)); } catch { return json({ error: 'INVALID_WEBHOOK_SECRET' }, 503); }
  const key = await crypto.subtle.importKey('raw', new Uint8Array(keyBytes).buffer, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${body}`)));
  const expected = btoa(String.fromCharCode(...digest));
  const signatures = signature.split(' ').map((part) => part.split(',')).filter(([version]) => version === 'v1').map(([, value]) => value);
  if (!signatures.some((value) => constantTimeEqual(value, expected))) return json({ error: 'INVALID_SIGNATURE' }, 401);
  let event: { type?: string; data?: { email_id?: string; to?: string[]; email?: string; created_at?: string } };
  try { event = JSON.parse(body); } catch { return json({ error: 'INVALID_BODY' }, 400); }
  const emailId = event.data?.email_id || ''; const email = String(event.data?.to?.[0] || event.data?.email || '').toLowerCase();
  const type = event.type || 'unknown';
  const rest = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, { ...init, headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', ...init.headers } });
    if (!response.ok) throw new Error(`DATABASE_${response.status}`);
    return response.status === 204 ? null : response.json();
  };
  try {
    const prior = await rest(`email_webhook_events?select=event_id&event_id=eq.${encodeURIComponent(id)}&limit=1`) as unknown[];
    if (prior.length) return json({ received: true, duplicate: true });
    const status = type === 'email.delivered' ? 'delivered' : type === 'email.bounced' ? 'bounced' : type === 'email.complained' ? 'complained' : type === 'email.delivery_delayed' ? 'sending' : null;
    if (status && emailId) {
      await rest(`campaign_recipients?provider_id=eq.${encodeURIComponent(emailId)}`, { method: 'PATCH', body: JSON.stringify({ status, error: status === 'bounced' || status === 'complained' ? type : null }) });
      await rest('email_delivery_logs', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify({ recipient_email: email, provider: 'resend', provider_id: emailId, event_type: type, detail: { ...(event.data || {}), event_id: id } }) });
    }
    if ((type === 'email.bounced' || type === 'email.complained') && email) {
      await rest('email_suppressions?on_conflict=email', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify({ email, reason: type, source: 'resend_webhook' }) });
    }
    await rest('email_webhook_events?on_conflict=event_id', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify({ event_id: id, event_type: type, provider_id: emailId || null }) });
    return json({ received: true });
  } catch { return json({ error: 'WEBHOOK_PROCESSING_FAILED' }, 503); }
});

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}
