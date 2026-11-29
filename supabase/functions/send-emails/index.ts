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
  const mode = request.headers.get('X-Email-Dispatch-Mode');
  if (mode !== null && mode !== 'urgent') return json({ error: 'INVALID_REQUEST' }, 400);
  const urgent = mode === 'urgent';
  const urgentSecret = Deno.env.get('EMAIL_URGENT_SECRET');
  if (urgent ? !urgentSecret || urgentSecret === cronSecret || !await verifySchedulerRequest(request, urgentSecret)
    : !await verifySchedulerRequest(request, cronSecret)) return json({ error: 'UNAUTHORIZED' }, 401);
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) return json({ error: 'EMAIL_CONFIGURATION_MISSING' }, 503);
  const workerStartedAt = Date.now();
  const deadlineAt = workerStartedAt + (urgent ? 9000 : 22000);
  const run = crypto.randomUUID();
  let ownsLease = false;
  let cooldownUntil = 0;
  let nextSendAt = 0;
  let stage = 'configuration';
  const rest = async (path: string, init: RequestInit = {}) => {
    const current = Date.now();
    const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, { ...init, headers: {
      apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', ...init.headers,
    }, signal: init.signal ?? AbortSignal.timeout(Math.max(1, Math.min(4000, deadlineAt - current))) });
    if (!response.ok) throw new Error(`DATABASE_${response.status}`);
    return response.status === 204 ? null : response.json();
  };
  try {
  const resendKey = Deno.env.get('RESEND_API_KEY');
  const sender = Deno.env.get('RESEND_FROM_EMAIL');
  // Edge Function secrets are separate from Netlify build variables. This
  // application's trusted canonical origin keeps service delivery working when
  // that optional override was only configured in Netlify. Never trust Host.
  const appUrlValue = Deno.env.get('NEXT_PUBLIC_APP_URL')?.trim() || 'https://aiearn.chat';
  if (!urgent) {
    stage = 'sync_campaigns';
    await rest('rpc/sync_email_campaign_statuses', { method: 'POST', body: '{}' }).catch((error) => {
      console.error(JSON.stringify({ job: 'send-emails', stage, code: safeEmailError(error) }));
    });
  }
  stage = 'claim_queue';
  const claim = async (recover: boolean) => {
    const result = await rest('rpc/claim_email_dispatch', { method: 'POST',
      body: JSON.stringify({ p_run: run, p_urgent: urgent, p_limit: 25, p_recover: recover }) }) as
      { busy: boolean; rows: Array<Record<string, unknown>>; retry_ms?: number | null };
    if (!result || typeof result.busy !== 'boolean' || !Array.isArray(result.rows)) throw new Error('INVALID_QUEUE_RESULT');
    ownsLease ||= result.rows.length > 0;
    return result;
  };
  let initial = await claim(!urgent);
  // A bounded handoff lets the scheduled run do useful work after an urgent
  // run. A known provider cooldown can exceed that budget without polling it.
  const handoffDeadline = workerStartedAt + (urgent ? 500 : 6500);
  for (const delay of urgent ? [200] : [1200, 2000, 2400]) {
    if (!initial.busy) break;
    const wait = Math.max(delay, initial.retry_ms ?? 0);
    if (Date.now() + wait >= handoffDeadline) break;
    await new Promise(resolve => setTimeout(resolve, wait));
    initial = await claim(!urgent);
  }
  let rows = initial.rows;
  if (!rows.length) return json({ claimed: 0, sent: 0, failed: 0, deferred: 0, busy: initial.busy });
  const releaseUnstarted = async (unstarted: Array<Record<string, unknown>>) => {
    // Claims consume an attempt; restore it for rows that never reached delivery.
    // The ten-minute database lease outlives this bounded worker.
    const groups = new Map<string, Array<Record<string, unknown>>>();
    for (const row of unstarted) {
      const groupKey = `${row.attempts}:${row.locked_at}`;
      groups.set(groupKey, [...(groups.get(groupKey) ?? []), row]);
    }
    await Promise.all([...groups.values()].map((group) => rest(`email_outbox?id=in.(${group.map(row => row.id).join(',')})&status=eq.sending&locked_at=eq.${encodeURIComponent(String(group[0].locked_at))}`, {
      method: 'PATCH', signal: AbortSignal.timeout(1800),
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
  const rateSetting = Number(Deno.env.get('EMAIL_RESEND_PER_SECOND') || '8');
  const sendsPerSecond = Number.isInteger(rateSetting) && rateSetting >= 1 ? Math.min(rateSetting, 8) : 1;
  const spacing = Math.ceil(1000 / sendsPerSecond);
  let turns = Promise.resolve();
  const waitForSend = () => {
    const turn = turns.then(async () => {
      const at = Math.max(nextSendAt, Date.now());
      if (cooldownUntil > Date.now() || at >= deadlineAt - 3500) return false;
      if (at > Date.now()) await new Promise(resolve => setTimeout(resolve, at - Date.now()));
      if (cooldownUntil > Date.now() || Date.now() >= deadlineAt - 3500) return false;
      nextSendAt = Date.now() + spacing;
      return true;
    });
    turns = turn.then(() => undefined);
    return turn;
  };
  let claimed = 0; let sent = 0; let failed = 0; let deferred = 0; let warnings = 0;
  const processRow = async (row: Record<string, unknown>, unstarted: Array<Record<string, unknown>>) => {
    if (Date.now() >= deadlineAt - 3500 || cooldownUntil > Date.now()) { unstarted.push(row); return; }
    let providerAccepted = false;
    let statusRecorded = false;

    const id = String(row.id); const recipient = String(row.recipient_email).toLowerCase();
    const owned = `email_outbox?id=eq.${encodeURIComponent(id)}&status=eq.sending&locked_at=eq.${encodeURIComponent(String(row.locked_at))}&select=id`;
    const updateOwned = async (values: object) => {
      const updated = await rest(owned, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(values) });
      if (!Array.isArray(updated) || updated.length !== 1) throw new Error('EMAIL_LEASE_LOST');
    };
    try {
      if (row.campaign_id) {
        const campaigns = await rest(`email_campaigns?select=status&id=eq.${encodeURIComponent(String(row.campaign_id))}&limit=1`) as Array<{ status: string }>;
        if (!campaigns[0] || ['cancelled', 'completed', 'failed'].includes(campaigns[0].status)) {
          await updateOwned({ status: 'suppressed', locked_at: null, last_error: 'CAMPAIGN_NOT_SENDABLE', variables: withoutActionLinks(row.variables) });
          return;
        }
        if (campaigns[0]?.status !== 'queued') {
          unstarted.push(row);
          return;
        }
      }
      const templateRows = await readVersion(String(row.template_id), row.template_version);
      const testMode = (row.variables as Record<string, unknown>)?.test_mode === true;
      let template = templateRows[0]?.snapshot;
      if (!template) throw new Error('TEMPLATE_VERSION_NOT_FOUND');
      const renderVariables = { ...(row.variables as Record<string, unknown>) };
      const newsletterVerification = row.template_id === 'newsletter_verification';
      const newsletter = newsletterVerification || renderVariables.newsletter_delivery === true;
      const suppressRecipient = async () => {
        await updateOwned({ status: 'suppressed', locked_at: null, last_error: 'RECIPIENT_SUPPRESSED', variables: withoutActionLinks(row.variables) });
        statusRecorded = true;
        if (row.campaign_recipient_id) await rest(`campaign_recipients?id=eq.${row.campaign_recipient_id}`, { method: 'PATCH', body: JSON.stringify({ status: 'suppressed', error: 'RECIPIENT_SUPPRESSED_OR_OPTED_OUT' }) });
        await logEvent(rest, id, recipient, null, 'suppressed', { reason: 'recipient suppression or marketing opt-out' });
        failed++;
      };
      if (!newsletter) {
        const eligible = await rest('rpc/is_email_recipient_eligible', { method: 'POST', body: JSON.stringify({
          p_user_id: row.user_id, p_email: recipient, p_category: template.category, p_test_mode: testMode,
        }) }) as boolean;
        if (!eligible) { await suppressRecipient(); return; }
      }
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
      const variables: Record<string, unknown> = { ...renderVariables, dashboard_url: dashboardUrl };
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
      if (!await waitForSend()) { unstarted.push(row); return; }
      if (newsletter) {
        const eligible = await rest('rpc/newsletter_delivery_allowed', { method: 'POST', body: JSON.stringify({
          p_user_id: row.user_id, p_email: recipient, p_campaign_id: row.campaign_id ?? null,
          p_verification_hash: newsletterVerification ? renderVariables.verification_hash ?? '' : null,
        }) }) as boolean;
        if (!eligible) { await suppressRecipient(); return; }
      }
      const provider = await fetch('https://api.resend.com/emails', { method: 'POST', headers: {
        Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `aiearn-${id}`,
      }, body: JSON.stringify({ from: sender, to: [recipient], subject, html, text, ...(headers ? { headers } : {}) }), signal: AbortSignal.timeout(Math.max(1, Math.min(6000, deadlineAt - Date.now()))) });
      if (provider.status === 429) {
        const header = provider.headers.get('Retry-After');
        const now = Date.now();
        const millis = header && /^\d+$/.test(header) ? Number(header) * 1000 : header ? Date.parse(header) - now : 0;
        cooldownUntil = Math.max(cooldownUntil, now + Math.min(3600000, Math.max(1000, Number.isFinite(millis) ? millis : 0)));
      }
      const result = await provider.json().catch(() => ({})) as { id?: string; message?: string };
      if (!provider.ok || !result.id) throw new Error(`RESEND_${provider.status}`);
      providerAccepted = true;
      await updateOwned({ status: 'sent', provider_id: result.id, sent_at: new Date().toISOString(), locked_at: null,
        last_error: null, variables: withoutActionLinks(row.variables) });
      statusRecorded = true;
      sent++;
      if (row.campaign_recipient_id) await rest(`campaign_recipients?id=eq.${row.campaign_recipient_id}`, { method: 'PATCH', body: JSON.stringify({ status: 'sent', provider_id: result.id, sent_at: new Date().toISOString() }) });
      await logEvent(rest, id, recipient, result.id, 'sent', {});
    } catch (error) {
      if (providerAccepted || statusRecorded) {
        // Never turn a provider-accepted message back into a queued send because
        // status/audit persistence failed. The stable provider key protects lease recovery.
        const code = statusRecorded ? 'DELIVERY_AUDIT_RETRY_REQUIRED' : 'DELIVERY_STATUS_UNCONFIRMED';
        console.error(JSON.stringify({ job: 'send-emails', stage: 'accepted_delivery_persistence', code }));
        if (providerAccepted && statusRecorded) warnings++; else failed++;
        return;
      }
      if (error instanceof Error && error.message === 'EMAIL_LEASE_LOST') { warnings++; return; }
      const attempts = Number(row.attempts ?? 1); const permanent = isPermanentEmailFailure(attempts, error);
      const delaySeconds = retryDelaySeconds(attempts);
      const updated = await updateOwned({
        status: permanent ? 'failed' : 'queued', terminal_failure: permanent, locked_at: null,
        available_at: new Date(Math.max(Date.now() + delaySeconds * 1000, cooldownUntil)).toISOString(),
        last_error: safeEmailError(error), ...(permanent ? { variables: withoutActionLinks(row.variables) } : {}),
      }).then(() => true, () => false);
      if (updated && permanent && row.campaign_recipient_id) await rest(`campaign_recipients?id=eq.${row.campaign_recipient_id}`, { method: 'PATCH', body: JSON.stringify({ status: 'failed', error: safeEmailError(error) }) }).catch(() => null);
      await logEvent(rest, id, recipient, null, 'failed', { error: safeEmailError(error), attempt: attempts }).catch(() => null); failed++;
    }
  };

  stage = 'delivery';
  const maxBatches = urgent ? 2 : 8;
  for (let batch = 0; batch < maxBatches; batch++) {
    claimed += rows.length;
    const unstarted: Array<Record<string, unknown>> = [];
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(8, rows.length) }, async () => {
      while (cursor < rows.length) await processRow(rows[cursor++], unstarted);
    }));
    if (unstarted.length) {
      await releaseUnstarted(unstarted);
      deferred += unstarted.length;
    }
    if (unstarted.length || cooldownUntil > Date.now() || Date.now() >= deadlineAt - 4000 || batch + 1 === maxBatches) break;
    stage = 'claim_queue';
    rows = (await claim(false)).rows;
    if (!rows.length) break;
    stage = 'delivery';
  }
  if (!urgent && Date.now() < deadlineAt) await rest('rpc/sync_email_campaign_statuses', { method: 'POST', body: '{}' }).catch(() => null);
  console.log(JSON.stringify({ job: 'send-emails', stage: 'complete', urgent, claimed, sent, failed, deferred, warnings, durationMs: Date.now() - workerStartedAt }));
  return json({ claimed, sent, failed, deferred, warnings });
  } catch (error) {
    console.error(JSON.stringify({ job: 'send-emails', stage, code: safeEmailError(error) }));
    return json({ error: 'EMAIL_WORKER_UNAVAILABLE', stage, code: safeEmailError(error) }, 503);
  } finally {
    if (ownsLease) {
      await rest('rpc/release_email_dispatch', { method: 'POST', signal: AbortSignal.timeout(1000),
        body: JSON.stringify({ p_run: run, p_cooldown_ms: Math.max(0, Math.max(cooldownUntil, nextSendAt) - Date.now()) }) }).catch(() => null);
    }
  }
});

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}
function withoutActionLinks(value: unknown) {
  const variables = { ...((value && typeof value === 'object') ? value as Record<string, unknown> : {}) };
  delete variables.unsubscribe_url;
  delete variables.marketing_invitation_url;
  delete variables.verification_url;
  delete variables.verification_hash;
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
