import { createHash, randomBytes } from 'node:crypto';
import { adminDb, adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
import { emailAppUrl } from '@/lib/email/app-url';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const allowedTags = new Set(['p','br','strong','b','em','i','u','ul','ol','li','h2','h3','blockquote','a']);
function cleanHtml(input: string) {
  if (/<\s*(script|style|iframe|object|svg|form)\b/i.test(input)) throw new Error('UNSAFE_HTML');
  return input.replace(/<([^>]+)>/g, (whole, raw: string) => {
    const closing = raw.startsWith('/'); const match = raw.replace(/^\//, '').match(/^([a-z0-9]+)/i); if (!match) return '';
    const tag = match[1].toLowerCase(); if (!allowedTags.has(tag)) return '';
    if (closing) return `</${tag}>`;
    if (tag !== 'a') return `<${tag}>`;
    const href = raw.match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2] || '';
    if (!/^https:\/\//i.test(href)) return '<a>';
    return `<a href="${href.replace(/[&"<>]/g, '')}" rel="noopener noreferrer">`;
  }).replace(/\s+on[a-z]+\s*=\s*(["']).*?\1/gi, '');
}
const textFromHtml = (html: string) => html.replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/(p|li|h2|h3)>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

type CampaignRecipient = { id: string; user_id: string; email: string };
type ActionPurpose = 'subscribe_invitation' | 'unsubscribe';
function newActionToken() {
  const token = randomBytes(32).toString('base64url');
  return { token, token_hash: createHash('sha256').update(token).digest('hex') };
}
async function createActionTokens(campaignId: string | null, recipients: CampaignRecipient[], purpose: ActionPurpose) {
  const generated = recipients.map((recipient) => ({ recipient, ...newActionToken(), purpose }));
  const byHash = new Map(generated.map((item) => [item.token_hash, item]));
  const accepted = new Map<string, string>();
  for (let offset = 0; offset < generated.length; offset += 250) {
    const rows = generated.slice(offset, offset + 250).map(({ recipient, token_hash, purpose: tokenPurpose }) => ({ user_id: recipient.user_id, email: recipient.email.toLowerCase(), purpose: tokenPurpose, token_hash }));
    const inserted = await adminRpc<Array<{ user_id: string; purpose: ActionPurpose; token_hash: string }>>('create_email_action_tokens', { p_campaign_id: campaignId, p_tokens: rows });
    for (const row of inserted) {
      const item = byHash.get(row.token_hash);
      if (item) accepted.set(row.user_id, item.token);
    }
  }
  return accepted;
}
const subscribeInvitationUrl = (token: string) => `${emailAppUrl('/api/email/subscribe')}#t=${token}`;
const unsubscribeUrl = (token: string) => `${emailAppUrl('/api/email/unsubscribe')}?t=${encodeURIComponent(token)}`;

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  try {
    const [users, analytics, campaigns, campaignStats, logs] = await Promise.all([
      adminRpc<number>('count_verified_email_users', {}),
      adminRpc<{ activeSubscribers: number; unsubscribedUsers: number; newSubscribers30Days: number; eligibleRecipients: number }>('admin_email_marketing_analytics', {}),
      adminDb<Array<Record<string, unknown>>>('email_campaigns?select=id,audience,subject,status,scheduled_at,created_at,completed_at,include_marketing_invitation&order=created_at.desc&limit=50'),
      adminRpc<Array<Record<string, number | string>>>('admin_email_campaign_delivery_stats', {}),
      adminDb<Array<Record<string, unknown>>>('email_delivery_logs?select=id,recipient_email,event_type,provider_id,detail,created_at&order=created_at.desc&limit=100'),
    ]);
    return Response.json({ verifiedUsers: Number(users), analytics, campaigns, campaignStats, logs }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'EMAIL_ADMIN_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}

export async function POST(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { audience?: unknown; subject?: unknown; html?: unknown; scheduledAt?: unknown; testEmail?: unknown; includeMarketingInvitation?: unknown; operationalNotice?: { service?: unknown; notice?: unknown; startedAt?: unknown; expectedAt?: unknown } } | null;
  if (body?.audience === 'verified_users') {
    if (body.includeMarketingInvitation !== undefined && typeof body.includeMarketingInvitation !== 'boolean') return Response.json({ code: 'INVALID_MARKETING_INVITATION_OPTION' }, { status: 400, headers: noStoreHeaders() });
    const includeInvitation = body.includeMarketingInvitation === true;
    if (includeInvitation && (!process.env.EMAIL_UNSUBSCRIBE_SECRET || Buffer.byteLength(process.env.EMAIL_UNSUBSCRIBE_SECRET) < 32)) return Response.json({ code: 'EMAIL_ACTION_SECURITY_NOT_CONFIGURED' }, { status: 503, headers: noStoreHeaders() });
    const notice = body.operationalNotice;
    const services: Record<string,string> = { chat: 'AI chat', payments: 'Payments', subscriptions: 'Subscriptions', withdrawals: 'Withdrawals', account_access: 'Account access' };
    const notices: Record<string,string> = { maintenance_scheduled: 'Scheduled maintenance', service_interruption: 'Service interruption', service_restored: 'Service restored' };
    if (!notice || typeof notice.service !== 'string' || !(notice.service in services) || typeof notice.notice !== 'string' || !(notice.notice in notices) || typeof notice.startedAt !== 'string') return Response.json({ code: 'INVALID_OPERATIONAL_NOTICE' }, { status: 400, headers: noStoreHeaders() });
    const startedAt = new Date(notice.startedAt); const expectedAt = typeof notice.expectedAt === 'string' && notice.expectedAt ? new Date(notice.expectedAt) : null;
    const scheduled = typeof body.scheduledAt === 'string' && body.scheduledAt ? new Date(body.scheduledAt) : null;
    if (Number.isNaN(startedAt.getTime()) || (expectedAt && Number.isNaN(expectedAt.getTime())) || (scheduled && Number.isNaN(scheduled.getTime())) || (expectedAt && expectedAt < startedAt)) return Response.json({ code: 'INVALID_OPERATIONAL_NOTICE_TIME' }, { status: 400, headers: noStoreHeaders() });
    const expectedResolution = notice.notice === 'service_restored' ? 'The service is available again.' : expectedAt ? `Current estimate for restoration: ${expectedAt.toISOString().slice(0,16).replace('T',' ')} UTC.` : 'We are working to restore service and will share updates when available.';
    const variables = { service_name: services[notice.service], notice_label: notices[notice.notice], started_at: startedAt.toISOString(), expected_resolution: expectedResolution };
    const operationalHtml = `<div style="font-family:Arial;background:#fff;color:#111;padding:28px;border-top:6px solid #d4af37"><h1>AI EARN</h1><h2>{{notice_label}}</h2><p>Service: {{service_name}}</p><p>Started: {{started_at}}</p><p>{{expected_resolution}}</p><p>This operational notice was sent to verified account addresses.</p><p><a href="{{dashboard_url}}">Open your AI EARN dashboard</a></p>${includeInvitation ? '<section style="margin-top:28px;padding:20px;background:#fff9df;border:1px solid #f4c430;border-radius:10px;text-align:center"><h2 style="margin:0 0 8px">Stay Connected with AI EARN</h2><p style="margin:0 0 16px">Get updates about new features, community rewards, promotions, and special offers.</p><a href="{{marketing_invitation_url}}" style="display:inline-block;background:#f4c430;color:#111;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:6px">Subscribe to Marketing Updates</a></section>' : ''}</div>`;
    const operationalText = `AI EARN service notice: {{notice_label}}. Service: {{service_name}}. Started: {{started_at}}. {{expected_resolution}}. This operational notice was sent to verified account addresses. Dashboard: {{dashboard_url}}${includeInvitation ? '\nStay Connected with AI EARN. Get updates about new features, community rewards, promotions, and special offers. Subscribe to Marketing Updates: {{marketing_invitation_url}}' : ''}`;
    if (body.testEmail !== undefined) {
      if (typeof body.testEmail !== 'string' || body.testEmail.trim().toLowerCase() !== context.email) return Response.json({ code: 'TEST_MUST_USE_YOUR_VERIFIED_ADMIN_EMAIL' }, { status: 403, headers: noStoreHeaders() });
      try {
        const inviteTokens = includeInvitation ? await createActionTokens(null, [{ id: 'test', user_id: context.userId, email: context.email }], 'subscribe_invitation') : new Map<string, string>();
        if (includeInvitation && !inviteTokens.has(context.userId)) return Response.json({ code: 'TEST_INVITATION_UNAVAILABLE' }, { status: 409, headers: noStoreHeaders() });
        const testVariables = { ...variables, ...(inviteTokens.has(context.userId) ? { marketing_invitation_url: subscribeInvitationUrl(inviteTokens.get(context.userId)!) } : {}) };
        const templateId = `operational_test_${crypto.randomUUID().replaceAll('-', '')}`;
        await adminDb('email_templates', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ id: templateId, category: 'transactional', subject: `[TEST] AI EARN service notice: ${services[notice.service]}`, html_body: operationalHtml, text_body: operationalText, allowed_variables: [...Object.keys(testVariables), 'dashboard_url', ...(includeInvitation ? ['marketing_invitation_url'] : [])], version: 1 }) });
        await adminDb('email_outbox', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ event_key: `email-test:${crypto.randomUUID()}`, user_id: context.userId, recipient_email: context.email, template_id: templateId, template_version: 1, variables: testVariables }) });
        return Response.json({ testQueued: true }, { status: 202, headers: noStoreHeaders() });
      } catch { return Response.json({ code: 'EMAIL_TEST_QUEUE_FAILED' }, { status: 503, headers: noStoreHeaders() }); }
    }
    let operationalCampaignId: string | null = null;
    try {
      operationalCampaignId = await adminRpc<string>('create_operational_email_notice', { p_actor: context.userId, p_service: notice.service, p_notice: notice.notice, p_started_at: startedAt.toISOString(), p_expected_at: expectedAt?.toISOString() ?? null, p_scheduled_at: scheduled?.toISOString() ?? null });
      if (includeInvitation) await adminDb(`email_campaigns?id=eq.${operationalCampaignId}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ include_marketing_invitation: true }) });
      let recipients: Array<{ id: string; user_id: string; email: string }> = [];
      for (let offset = 0; ; offset += 1000) {
        const page = await adminDb<Array<{ id: string; user_id: string; email: string }>>(`campaign_recipients?select=id,user_id,email&campaign_id=eq.${operationalCampaignId}&order=id&limit=1000&offset=${offset}`);
        recipients = recipients.concat(page); if (page.length < 1000) break;
      }
      const inviteTokens = includeInvitation ? await createActionTokens(operationalCampaignId, recipients, 'subscribe_invitation') : new Map<string, string>();
      const [standardTemplate, invitationTemplate] = await Promise.all([
        adminDb<Array<{ version: number }>>('email_templates?select=version&id=eq.operational_notice&limit=1'),
        includeInvitation ? adminDb<Array<{ version: number }>>('email_templates?select=version&id=eq.operational_notice_with_invitation&limit=1') : Promise.resolve([]),
      ]);
      if (!standardTemplate[0] || (includeInvitation && !invitationTemplate[0])) throw new Error('OPERATIONAL_EMAIL_TEMPLATE_MISSING');
      const rows = recipients.map((recipient) => {
        const token = inviteTokens.get(recipient.user_id);
        return { event_key: `campaign:${operationalCampaignId}:${recipient.id}`, user_id: recipient.user_id, recipient_email: recipient.email, template_id: token ? 'operational_notice_with_invitation' : 'operational_notice', template_version: token ? invitationTemplate[0].version : standardTemplate[0].version, variables: token ? { ...variables, marketing_invitation_url: subscribeInvitationUrl(token) } : variables, campaign_recipient_id: recipient.id, campaign_id: operationalCampaignId, available_at: scheduled?.toISOString() ?? new Date().toISOString() };
      });
      for (let index = 0; index < rows.length; index += 500) await adminDb('email_outbox', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(rows.slice(index, index + 500)) });
      const status = scheduled && scheduled.getTime() > Date.now() ? 'scheduled' : 'queued';
      await adminDb(`email_campaigns?id=eq.${operationalCampaignId}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status }) });
      return Response.json({ campaignId: operationalCampaignId, recipients: recipients.length }, { status: 201, headers: noStoreHeaders() });
    } catch {
      if (operationalCampaignId) {
        await adminDb(`email_campaigns?id=eq.${operationalCampaignId}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: 'failed' }) }).catch(() => null);
        await adminDb(`campaign_recipients?campaign_id=eq.${operationalCampaignId}&status=eq.queued`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: 'failed', error: 'CAMPAIGN_QUEUE_FAILED' }) }).catch(() => null);
      }
      return Response.json({ code: 'OPERATIONAL_NOTICE_QUEUE_FAILED' }, { status: 503, headers: noStoreHeaders() });
    }
  }
  if (body?.includeMarketingInvitation !== undefined && typeof body.includeMarketingInvitation !== 'boolean') return Response.json({ code: 'INVALID_MARKETING_INVITATION_OPTION' }, { status: 400, headers: noStoreHeaders() });
  if (!body || body.audience !== 'marketing_subscribers' || body.includeMarketingInvitation === true || typeof body.subject !== 'string' || body.subject.trim().length < 1 || body.subject.length > 160 || typeof body.html !== 'string' || body.html.length < 1 || body.html.length > 30000) return Response.json({ code: 'INVALID_CAMPAIGN' }, { status: 400, headers: noStoreHeaders() });
  const html = cleanHtml(body.html);
  const scheduled = body.scheduledAt === null || body.scheduledAt === undefined || body.scheduledAt === '' ? null : new Date(String(body.scheduledAt));
  if (scheduled && Number.isNaN(scheduled.getTime())) return Response.json({ code: 'INVALID_SCHEDULE' }, { status: 400, headers: noStoreHeaders() });
  if (body.audience === 'marketing_subscribers' && (!process.env.EMAIL_UNSUBSCRIBE_SECRET || Buffer.byteLength(process.env.EMAIL_UNSUBSCRIBE_SECRET) < 32)) return Response.json({ code: 'EMAIL_UNSUBSCRIBE_SECRET_REQUIRED' }, { status: 503, headers: noStoreHeaders() });
  if (body.testEmail !== undefined) {
    if (typeof body.testEmail !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.testEmail)) return Response.json({ code: 'INVALID_TEST_EMAIL' }, { status: 400, headers: noStoreHeaders() });
    if (body.testEmail.trim().toLowerCase() !== context.email) return Response.json({ code: 'TEST_MUST_USE_YOUR_VERIFIED_ADMIN_EMAIL' }, { status: 403, headers: noStoreHeaders() });
    try {
      const marketing = body.audience === 'marketing_subscribers';
      const templateId = `test_${crypto.randomUUID().replaceAll('-', '')}`;
      const suffix = marketing ? '<p><a href="{{unsubscribe_url}}">Unsubscribe from marketing emails</a></p>' : '';
      const footer = '<p><a href="{{dashboard_url}}">Open your AI EARN dashboard</a></p>';
      const text = textFromHtml(html) + (marketing ? '\nUnsubscribe: {{unsubscribe_url}}' : '') + '\nDashboard: {{dashboard_url}}';
      await adminDb('email_templates', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ id: templateId, category: marketing ? 'marketing' : 'transactional', subject: `[TEST] ${body.subject.trim()}`, html_body: html + suffix + footer, text_body: text, allowed_variables: [...(marketing ? ['unsubscribe_url'] : []), 'dashboard_url'], version: 1 }) });
      const variables: Record<string,string | boolean> = {};
      if (marketing) {
        const unsubTokens = await createActionTokens(null, [{ id: 'test', user_id: context.userId, email: context.email }], 'unsubscribe');
        const unsubToken = unsubTokens.get(context.userId);
        if (!unsubToken) return Response.json({ code: 'TEST_UNSUBSCRIBE_UNAVAILABLE' }, { status: 409, headers: noStoreHeaders() });
        variables.unsubscribe_url = unsubscribeUrl(unsubToken);
        variables.test_mode = true;
      }
      await adminDb('email_outbox', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ event_key: `email-test:${crypto.randomUUID()}`, user_id: context.userId, recipient_email: context.email, template_id: templateId, template_version: 1, variables }) });
      return Response.json({ testQueued: true }, { status: 202, headers: noStoreHeaders() });
    } catch { return Response.json({ code: 'EMAIL_TEST_QUEUE_FAILED' }, { status: 503, headers: noStoreHeaders() }); }
  }
  let campaignId: string | null = null;
  try {
    campaignId = await adminRpc<string>('create_email_campaign', { p_actor: context.userId, p_audience: body.audience, p_subject: body.subject.trim(), p_html: html, p_text: textFromHtml(html), p_scheduled_at: scheduled?.toISOString() ?? null });
    await adminDb(`email_campaigns?id=eq.${campaignId}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ include_marketing_invitation: false }) });
    let recipients: Array<{ id: string; user_id: string; email: string }> = [];
    for (let offset = 0; ; offset += 1000) {
      const page = await adminDb<Array<{ id: string; user_id: string; email: string }>>(`campaign_recipients?select=id,user_id,email&campaign_id=eq.${campaignId}&order=id&limit=1000&offset=${offset}`);
      recipients = recipients.concat(page);
      if (page.length < 1000) break;
    }
    const templateId = `campaign_${campaignId.replaceAll('-', '')}`;
    const withUnsubscribe = true;
    const suffix = withUnsubscribe ? '<p><a href="{{unsubscribe_url}}">Unsubscribe from marketing emails</a></p>' : '';
    const footer = '<p><a href="{{dashboard_url}}">Open your AI EARN dashboard</a></p>';
    const text = textFromHtml(html) + (withUnsubscribe ? '\nUnsubscribe: {{unsubscribe_url}}' : '') + '\nDashboard: {{dashboard_url}}';
    await adminDb('email_templates', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ id: templateId, category: withUnsubscribe ? 'marketing' : 'transactional', subject: body.subject.trim(), html_body: html + suffix + footer, text_body: text, allowed_variables: [...(withUnsubscribe ? ['unsubscribe_url'] : []), 'dashboard_url'], version: 1 }) });
    const unsubTokens = await createActionTokens(campaignId, recipients, 'unsubscribe');
    const rows = recipients.map((recipient) => {
      const variables: Record<string,string> = {};
      if (withUnsubscribe) {
        const token = unsubTokens.get(recipient.user_id);
        if (!token) throw new Error('EMAIL_UNSUBSCRIBE_TOKEN_CREATE_FAILED');
        variables.unsubscribe_url = unsubscribeUrl(token);
      }
      return { event_key: `campaign:${campaignId}:${recipient.id}`, user_id: recipient.user_id, recipient_email: recipient.email, template_id: templateId, template_version: 1, variables, campaign_recipient_id: recipient.id, campaign_id: campaignId, available_at: scheduled?.toISOString() ?? new Date().toISOString() };
    });
    for (let index = 0; index < rows.length; index += 500) await adminDb('email_outbox', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(rows.slice(index, index + 500)) });
    const campaignStatus = scheduled && scheduled.getTime() > Date.now() ? 'scheduled' : 'queued';
    await adminDb(`email_campaigns?id=eq.${campaignId}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: campaignStatus }) });
    return Response.json({ campaignId, recipients: recipients.length }, { status: 201, headers: noStoreHeaders() });
  } catch (error) {
    console.error('[admin-email-campaign]', error instanceof Error ? error.message : 'unknown');
    if (campaignId) {
      await adminDb(`email_campaigns?id=eq.${campaignId}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: 'failed' }) }).catch(() => null);
      await adminDb(`campaign_recipients?campaign_id=eq.${campaignId}&status=eq.queued`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: 'failed', error: 'CAMPAIGN_QUEUE_FAILED' }) }).catch(() => null);
    }
    return Response.json({ code: 'EMAIL_CAMPAIGN_CREATE_FAILED' }, { status: 503, headers: noStoreHeaders() });
  }
}
