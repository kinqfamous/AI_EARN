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
  const workerStartedAt = Date.now();
  const deadlineAt = workerStartedAt + 20_000;
  let stage = 'configuration';
  try {
  const resendKey = Deno.env.get('RESEND_API_KEY');
  const sender = Deno.env.get('RESEND_FROM_EMAIL');
  // Edge Function secrets are separate from Netlify build variables. This
  // application's trusted canonical origin keeps service delivery working when
  // that optional override was only configured in Netlify. Never trust Host.
  const appUrlValue = Deno.env.get('NEXT_PUBLIC_APP_URL')?.trim() || 'https://aiearn.chat';
  if (!supabaseUrl || !serviceKey) return json({ error: 'EMAIL_CONFIGURATION_MISSING' }, 503);
  const rest = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, { ...init, headers: {
      apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', ...init.headers,
    }, signal: init.signal ?? AbortSignal.timeout(Math.max(1, Math.min(4000, deadlineAt - Date.now()))) });
    if (!response.ok) throw new Error(`DATABASE_${response.status}`);
    return response.status === 204 ? null : response.json();
  };
  stage = 'sync_campaigns';
  await rest('rpc/sync_email_campaign_statuses', { method: 'POST', body: '{}' }).catch((error) => {
    // Campaign status recovery must not block independent service messages.
    console.error(JSON.stringify({ job: 'send-emails', stage, code: safeEmailError(error) }));
  });
  stage = 'claim_queue';
  const rows = await rest('rpc/claim_email_outbox', { method: 'POST', body: JSON.stringify({ p_limit: 25 }) }) as Array<Record<string, unknown>>;
  if (!Array.isArray(rows)) throw new Error('INVALID_QUEUE_RESULT');
  if (rows.length === 0) return json({ claimed: 0, sent: 0, failed: 0, deferred: 0 });
  const releaseUnstarted = async (unstarted: Array<Record<string, unknown>>) => {
    // Claims consume an attempt; restore it for rows that never reached delivery.
    // The ten-minute database lease outlives this bounded worker.
    const groups = new Map<string, Array<Record<string, unknown>>>();
    for (const row of unstarted) {
      const groupKey = `${row.attempts}:${row.locked_at}`;
      groups.set(groupKey, [...(groups.get(groupKey) ?? []), row]);
    }
    await Promise.all([...groups.values()].map((group) => rest(`email_outbox?id=in.(${group.map(row => row.id).join(',')})&status=eq.sending&locked_at=eq.${encodeURIComponent(String(group[0].locked_at))}`, {
      method: 'PATCH', signal: AbortSignal.timeout(3000),
      body: JSON.stringify({ status: 'queued', locked_at: null, attempts: Math.max(0, Number(group[0].attempts) - 1) }),
    })));
  };
  if (!resendKey || !sender || !appUrlValue) {
    await releaseUnstarted(rows);
    return json({ error: 'EMAIL_TRANSPORT_CONFIGURATION_MISSING' }, 503);
  }
  let dashboardUrl: string;
  try {
    const appUrl = new URL(appUrlValue);
    if (appUrl.protocol !== 'https:' && appUrl.hostname !== 'localhost' && appUrl.hostname !== '127.0.0.1') { await releaseUnstarted(rows); return json({ error: 'INVALID_APP_URL' }, 503); }
    dashboardUrl = new URL('/dashboard', appUrl.origin).toString();
  } catch { await releaseUnstarted(rows); return json({ error: 'INVALID_APP_URL' }, 503); }
  // Immutable template versions can be shared within this invocation. Recipient
  // consent and campaign cancellation are deliberately checked for every message.
  const versions = new Map<string, Promise<Array<{ snapshot: Record<string, unknown> }>>>();
  const readVersion = (templateId: string, version: unknown) => {
    const path = `email_template_versions?select=snapshot&template_id=eq.${encodeURIComponent(templateId)}&version=eq.${encodeURIComponent(String(version))}&limit=1`;
    if (!versions.has(path)) versions.set(path, rest(path));
    return versions.get(path)!;
  };
  let sent = 0; let failed = 0; let deferred = 0; let warnings = 0;
  stage = 'delivery';
  for (const [index, row] of rows.entries()) {
    if (deadlineAt - Date.now() < 7000) {
      const remaining = rows.slice(index);
      await releaseUnstarted(remaining);
      deferred = remaining.length;
      break;
    }
    let providerAccepted = false;
    let statusRecorded = false;

    const id = String(row.id); const recipient = String(row.recipient_email).toLowerCase();
    try {
      if (row.campaign_id) {
        const campaigns = await rest(`email_campaigns?select=status&id=eq.${encodeURIComponent(String(row.campaign_id))}&limit=1`) as Array<{ status: string }>;
        if (!campaigns[0] || ['cancelled', 'completed', 'failed'].includes(campaigns[0].status)) {
          await rest(`email_outbox?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'suppressed', locked_at: null, last_error: 'CAMPAIGN_NOT_SENDABLE', variables: withoutActionLinks(row.variables) }) });
          continue;
        }
        if (campaigns[0]?.status !== 'queued') {
          await rest(`email_outbox?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'queued', locked_at: null, available_at: new Date(Date.now() + 30000).toISOString() }) });
          continue;
        }
      }
      const templateRows = await readVersion(String(row.template_id), row.template_version);
      const testMode = (row.variables as Record<string, unknown>)?.test_mode === true;
      let template = templateRows[0]?.snapshot;
      if (!template) throw new Error('TEMPLATE_VERSION_NOT_FOUND');
      const eligible = await rest('rpc/is_email_recipient_eligible', { method: 'POST', body: JSON.stringify({
        p_user_id: row.user_id, p_email: recipient, p_category: template.category, p_test_mode: testMode,
      }) }) as boolean;
      if (!eligible) {
        await rest(`email_outbox?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'suppressed', locked_at: null, last_error: 'RECIPIENT_SUPPRESSED' }) });
        statusRecorded = true;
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
          const standardSnapshots = await readVersion('operational_notice', standardVersion);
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
      }, body: JSON.stringify({ from: sender, to: [recipient], subject, html, text, ...(headers ? { headers } : {}) }), signal: AbortSignal.timeout(Math.max(1, Math.min(6000, deadlineAt - Date.now()))) });
      const result = await provider.json().catch(() => ({})) as { id?: string; message?: string };
      if (!provider.ok || !result.id) throw new Error(`RESEND_${provider.status}`);
      providerAccepted = true;
      await rest(`email_outbox?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'sent', provider_id: result.id, sent_at: new Date().toISOString(), locked_at: null, last_error: null }) });
      statusRecorded = true;
      sent++;
      if (row.campaign_recipient_id) await rest(`campaign_recipients?id=eq.${row.campaign_recipient_id}`, { method: 'PATCH', body: JSON.stringify({ status: 'sent', provider_id: result.id, sent_at: new Date().toISOString() }) });
      await logEvent(rest, id, recipient, result.id, 'sent', {});
      await rest(`email_outbox?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ variables: withoutActionLinks(row.variables) }) }).catch(() => null);
    } catch (error) {
      if (providerAccepted || statusRecorded) {
        // Never turn a provider-accepted message back into a queued send because
        // status/audit persistence failed. The stable provider key protects lease recovery.
        const code = statusRecorded ? 'DELIVERY_AUDIT_RETRY_REQUIRED' : 'DELIVERY_STATUS_UNCONFIRMED';
        console.error(JSON.stringify({ job: 'send-emails', stage: 'accepted_delivery_persistence', code }));
        if (providerAccepted && statusRecorded) warnings++; else failed++;
        continue;
      }
      const attempts = Number(row.attempts ?? 1); const permanent = isPermanentEmailFailure(attempts, error);
      const delaySeconds = retryDelaySeconds(attempts);
      await rest(`email_outbox?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ status: permanent ? 'failed' : 'queued', terminal_failure: permanent, locked_at: null, available_at: new Date(Date.now() + delaySeconds * 1000).toISOString(), last_error: safeEmailError(error), ...(permanent ? { variables: withoutActionLinks(row.variables) } : {}) }) }).catch(() => null);
      if (permanent && row.campaign_recipient_id) await rest(`campaign_recipients?id=eq.${row.campaign_recipient_id}`, { method: 'PATCH', body: JSON.stringify({ status: 'failed', error: safeEmailError(error) }) }).catch(() => null);
      await logEvent(rest, id, recipient, null, 'failed', { error: safeEmailError(error), attempt: attempts }).catch(() => null); failed++;
    }
  }
  if (Date.now() < deadlineAt) await rest('rpc/sync_email_campaign_statuses', { method: 'POST', body: '{}' }).catch(() => null);
  console.log(JSON.stringify({ job: 'send-emails', stage: 'complete', claimed: rows.length, sent, failed, deferred, warnings, durationMs: Date.now() - workerStartedAt }));
  return json({ claimed: rows.length, sent, failed, deferred, warnings });
  } catch (error) {
    console.error(JSON.stringify({ job: 'send-emails', stage, code: safeEmailError(error) }));
    return json({ error: 'EMAIL_WORKER_UNAVAILABLE', stage, code: safeEmailError(error) }, 503);
  }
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

function safeEmailError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/^(DATABASE_\d{3}|RESEND_\d{3}|TEMPLATE_VERSION_NOT_FOUND|OPERATIONAL_EMAIL_TEMPLATE(_VERSION)?_NOT_FOUND|MARKETING_UNSUBSCRIBE_LINK_MISSING|INVALID_QUEUE_RESULT)$/.test(message)) return message;
  if (message.startsWith('INVALID_TEMPLATE_VARIABLE:')) return 'INVALID_TEMPLATE_VARIABLE';
  return error instanceof Error && ['TimeoutError','AbortError'].includes(error.name) ? 'EMAIL_REQUEST_TIMEOUT' : 'EMAIL_DELIVERY_FAILED';
}
