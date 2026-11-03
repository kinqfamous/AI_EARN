import { verifySchedulerRequest } from '../_shared/scheduler-auth.mjs';
import { isPermanentEmailFailure, retryDelaySeconds } from '../_shared/email-retry.mjs';
export {};
const corsHeaders = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  const cronSecret = Deno.env.get('EMAIL_CRON_SECRET');
  if (!cronSecret) return json({ error: 'SCHEDULER_AUTH_NOT_CONFIGURED' }, 503);
  if (!await verifySchedulerRequest(request, cronSecret)) return json({ error: 'UNAUTHORIZED' }, 401);
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const resendKey = Deno.env.get('RESEND_API_KEY');
  const sender = Deno.env.get('RESEND_FROM_EMAIL');
  const appUrlValue = Deno.env.get('NEXT_PUBLIC_APP_URL')?.trim();
  if (!supabaseUrl || !serviceKey || !resendKey || !sender || !appUrlValue) return json({ error: 'EMAIL_CONFIGURATION_MISSING' }, 503);
  let dashboardUrl: string;
  try {
    const appUrl = new URL(appUrlValue);
    if (appUrl.protocol !== 'https:' && appUrl.hostname !== 'localhost' && appUrl.hostname !== '127.0.0.1') return json({ error: 'INVALID_APP_URL' }, 503);
    dashboardUrl = new URL('/dashboard', appUrl.origin).toString();
  } catch { return json({ error: 'INVALID_APP_URL' }, 503); }
  const rest = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, { ...init, headers: {
      apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', ...init.headers,
    } });
    if (!response.ok) throw new Error(`DATABASE_${response.status}`);
    return response.status === 204 ? null : response.json();
  };
  await rest('rpc/sync_email_campaign_statuses', { method: 'POST', body: '{}' }).catch(() => null);
  const rows = await rest('rpc/claim_email_outbox', { method: 'POST', body: JSON.stringify({ p_limit: 25 }) }) as Array<Record<string, unknown>>;
  let sent = 0; let failed = 0;
  for (const row of rows ?? []) {
    const id = String(row.id); const recipient = String(row.recipient_email).toLowerCase();
    try {
      if (row.campaign_id) {
        const campaigns = await rest(`email_campaigns?select=status&id=eq.${encodeURIComponent(String(row.campaign_id))}&limit=1`) as Array<{ status: string }>;
        if (campaigns[0]?.status !== 'queued') {
          await rest(`email_outbox?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'queued', locked_at: null, available_at: new Date(Date.now() + 30000).toISOString() }) });
          continue;
        }
      }
      const templateRows = await rest(`email_template_versions?select=snapshot&template_id=eq.${encodeURIComponent(String(row.template_id))}&version=eq.${encodeURIComponent(String(row.template_version))}&limit=1`) as Array<{ snapshot: Record<string, unknown> }>;
      const testMode = (row.variables as Record<string, unknown>)?.test_mode === true;
      let template = templateRows[0]?.snapshot;
      if (!template) throw new Error('TEMPLATE_VERSION_NOT_FOUND');
      const eligible = await rest('rpc/is_email_recipient_eligible', { method: 'POST', body: JSON.stringify({
        p_user_id: row.user_id, p_email: recipient, p_category: template.category, p_test_mode: testMode,
      }) }) as boolean;
      if (!eligible) {
        await rest(`email_outbox?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'suppressed', locked_at: null, last_error: 'RECIPIENT_SUPPRESSED' }) });
        if (row.campaign_recipient_id) await rest(`campaign_recipients?id=eq.${row.campaign_recipient_id}`, { method: 'PATCH', body: JSON.stringify({ status: 'suppressed', error: 'RECIPIENT_SUPPRESSED_OR_OPTED_OUT' }) });
        await logEvent(rest, id, recipient, null, 'suppressed', { reason: 'recipient suppression or marketing opt-out' });
        await rest(`email_outbox?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ variables: withoutActionLinks(row.variables) }) }).catch(() => null);
        failed++; continue;
      }
      const renderVariables = { ...(row.variables as Record<string, unknown>) };
      if (typeof renderVariables.marketing_invitation_url === 'string') {
        const preferences = await rest(`email_preferences?select=marketing_opt_in&user_id=eq.${encodeURIComponent(String(row.user_id))}&limit=1`) as Array<{ marketing_opt_in: boolean }>;
        if (preferences[0]?.marketing_opt_in === true) {
          const standard = await rest('email_templates?select=version&id=eq.operational_notice&limit=1') as Array<{ version: number }>;
          const standardVersion = standard[0]?.version;
          if (!standardVersion) throw new Error('OPERATIONAL_EMAIL_TEMPLATE_NOT_FOUND');
          const standardSnapshots = await rest(`email_template_versions?select=snapshot&template_id=eq.operational_notice&version=eq.${standardVersion}&limit=1`) as Array<{ snapshot: Record<string, unknown> }>;
          if (!standardSnapshots[0]?.snapshot) throw new Error('OPERATIONAL_EMAIL_TEMPLATE_VERSION_NOT_FOUND');
          template = standardSnapshots[0].snapshot;
          delete renderVariables.marketing_invitation_url;
        }
      }
      const allowed = new Set(template.allowed_variables as string[]);
      const variables = { ...renderVariables, dashboard_url: dashboardUrl };
      const render = (source: unknown, htmlMode = false) => String(source ?? '').replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_match, key: string) => {
        if (!allowed.has(key) || !(key in variables)) throw new Error(`INVALID_TEMPLATE_VARIABLE:${key}`);
        const value = String(variables[key] ?? '');
        return htmlMode ? escapeHtml(value) : value;
      });
      const subject = render(template.subject);
      const html = render(template.html_body, true);
      const text = render(template.text_body);
      const unsubscribeUrl = template.category === 'marketing' && typeof variables.unsubscribe_url === 'string'
        ? variables.unsubscribe_url : null;
      if (template.category === 'marketing' && !unsubscribeUrl) throw new Error('MARKETING_UNSUBSCRIBE_LINK_MISSING');
      const headers = unsubscribeUrl ? {
        'List-Unsubscribe': `<${unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      } : undefined;
      const provider = await fetch('https://api.resend.com/emails', { method: 'POST', headers: {
        Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `aiearn-${id}`,
      }, body: JSON.stringify({ from: sender, to: [recipient], subject, html, text, ...(headers ? { headers } : {}) }) });
      const result = await provider.json().catch(() => ({})) as { id?: string; message?: string };
      if (!provider.ok || !result.id) throw new Error(`RESEND_${provider.status}:${result.message ?? 'send failed'}`);
      await rest(`email_outbox?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'sent', provider_id: result.id, sent_at: new Date().toISOString(), locked_at: null, last_error: null }) });
      if (row.campaign_recipient_id) await rest(`campaign_recipients?id=eq.${row.campaign_recipient_id}`, { method: 'PATCH', body: JSON.stringify({ status: 'sent', provider_id: result.id, sent_at: new Date().toISOString() }) });
      await logEvent(rest, id, recipient, result.id, 'sent', {});
      await rest(`email_outbox?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ variables: withoutActionLinks(row.variables) }) }).catch(() => null);
      sent++;
    } catch (error) {
      const attempts = Number(row.attempts ?? 1); const permanent = isPermanentEmailFailure(attempts);
      const delaySeconds = retryDelaySeconds(attempts);
      await rest(`email_outbox?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ status: permanent ? 'failed' : 'queued', locked_at: null, available_at: new Date(Date.now() + delaySeconds * 1000).toISOString(), last_error: String(error).slice(0, 500), ...(permanent ? { variables: withoutActionLinks(row.variables) } : {}) }) }).catch(() => null);
      if (permanent && row.campaign_recipient_id) await rest(`campaign_recipients?id=eq.${row.campaign_recipient_id}`, { method: 'PATCH', body: JSON.stringify({ status: 'failed', error: String(error).slice(0, 500) }) }).catch(() => null);
      await logEvent(rest, id, recipient, null, 'failed', { error: String(error).slice(0, 500), attempt: attempts }).catch(() => null); failed++;
    }
  }
  await rest('rpc/sync_email_campaign_statuses', { method: 'POST', body: '{}' }).catch(() => null);
  return json({ claimed: rows?.length ?? 0, sent, failed });
});

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}
function withoutActionLinks(value: unknown) {
  const variables = { ...((value && typeof value === 'object') ? value as Record<string, unknown> : {}) };
  delete variables.unsubscribe_url;
  delete variables.marketing_invitation_url;
  return variables;
}
async function logEvent(rest: (path: string, init?: RequestInit) => Promise<unknown>, outboxId: string, email: string, providerId: string | null, type: string, detail: object) {
  await rest('email_delivery_logs', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ outbox_id: outboxId, recipient_email: email, provider_id: providerId, event_type: type, detail }) });
}
