'use client';

import { useCallback, useEffect, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';

type Analytics = { activeSubscribers: number; unsubscribedUsers: number; newSubscribers30Days: number; eligibleRecipients: number };
type Dashboard = { verifiedUsers: number; analytics: Analytics; campaigns: Array<Record<string, unknown>>; campaignStats: Array<Record<string, unknown>> };
const errorMessage = (code: string) => code === 'EMAIL_NEWSLETTER_MIGRATION_REQUIRED'
  ? 'Marketing email database updates are not installed. Ask the platform owner to apply the pending Supabase migrations, then retry.'
  : code;

export function EmailManagementPanel() {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [audience, setAudience] = useState('marketing_subscribers');
  const [subject, setSubject] = useState('');
  const [topic, setTopic] = useState('offers');
  const [html, setHtml] = useState('<p>Write your update here.</p>');
  const [scheduledAt, setScheduledAt] = useState('');
  const [includeMarketingInvitation, setIncludeMarketingInvitation] = useState(false);
  const [service, setService] = useState('payments');
  const [notice, setNotice] = useState('service_interruption');
  const [startedAt, setStartedAt] = useState('');
  const [expectedAt, setExpectedAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const token = getAccessToken();
    if (!token) throw new Error('Sign in as Super Admin and complete MFA.');
    const response = await fetch('/api/admin/email', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.code || 'EMAIL_ADMIN_UNAVAILABLE');
    setDashboard(data);
    setError('');
  }, []);
  useEffect(() => { void load().catch((e) => setError(errorMessage(e.message))); }, [load]);
  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void load().catch((e) => setError(errorMessage(e.message)));
    };
    const timer = window.setInterval(refreshWhenVisible, 30_000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refreshWhenVisible); };
  }, [load]);

  const submit = async (test = false) => {
    const token = getAccessToken();
    if (!token) { setError('Sign in as Super Admin and complete MFA.'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      const operationalNotice = { service, notice, startedAt, expectedAt: expectedAt || null };
      const iso = (value: string) => value ? new Date(value).toISOString() : null;
      const response = await fetch('/api/admin/email', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          audience,
          ...(audience === 'marketing_subscribers'
            ? { subject, html, topic }
            : { operationalNotice: { ...operationalNotice, startedAt: iso(startedAt), expectedAt: iso(expectedAt) }, includeMarketingInvitation }),
          scheduledAt: iso(scheduledAt),
          ...(test ? { testEmail: window.prompt('Enter your own registered and verified address to receive this test:') } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.code || 'EMAIL_CAMPAIGN_CREATE_FAILED');
      setMessage(test ? 'Test email queued to the registered address.' : `Campaign ${data.campaignId} queued for ${data.recipients} eligible recipients.`);
      if (!test) { setSubject(''); setHtml('<p></p>'); setScheduledAt(''); setIncludeMarketingInvitation(false); }
      await load();
    } catch (e) { setError(errorMessage(e instanceof Error ? e.message : 'Email operation failed.')); }
    finally { setBusy(false); }
  };

  const insert = (tag: string) => setHtml((value) => `${value}<${tag}></${tag}>`);
  const previewHtml = audience === 'marketing_subscribers'
    ? html
    : `<div style="font-family:Arial;color:#111"><h1>AI EARN</h1><h2>${notice === 'maintenance_scheduled' ? 'Scheduled maintenance' : notice === 'service_restored' ? 'Service restored' : 'Service interruption'}</h2><p>Service: ${{ chat: 'AI chat', payments: 'Payments', subscriptions: 'Subscriptions', withdrawals: 'Withdrawals', account_access: 'Account access' }[service]}</p><p>Started: ${startedAt || 'Choose a start time'}</p><p>${notice === 'service_restored' ? 'The service is available again.' : expectedAt ? `Current estimate for restoration: ${expectedAt} UTC.` : 'We are working to restore service and will share updates when available.'}</p><p>This operational notice was sent to verified account addresses.</p><p><a href="https://aiearn.chat/dashboard">Open your AI EARN dashboard</a></p>${includeMarketingInvitation ? '<section style="margin-top:28px;padding:20px;background:#fff9df;border:1px solid #f4c430;border-radius:10px;text-align:center"><h2>Stay Connected with AI EARN</h2><p>Get updates about new features, community rewards, promotions, and special offers.</p><a href="https://aiearn.chat/api/email/subscribe#t=preview-token" style="display:inline-block;background:#f4c430;color:#111;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:6px">Subscribe to Marketing Updates</a></section>' : ''}</div>`;
  const analytics = dashboard?.analytics;
  const format = (value: number | undefined) => value === undefined ? '—' : value.toLocaleString();

  return <div className="form">
    <section className="card">
      <div className="section-row"><div><h3 className="section-title">Marketing Email Analytics</h3><p className="help">Active and eligible counts include verified subscribers with consent, including guests; new subscribers counts each registered user once in the rolling 30-day period.</p></div><button className="btn" type="button" disabled={busy} onClick={() => void load().catch((e) => setError(errorMessage(e.message)))}>Refresh</button></div>
      {!dashboard && error ? <p className="error" role="alert">Analytics are unavailable. {error}</p> : !dashboard ? <p className="help" role="status">Loading marketing analytics…</p> : <div className="grid2">
        <div className="mini-card"><small>Active Subscribers</small><b>{format(analytics?.activeSubscribers)}</b></div>
        <div className="mini-card"><small>Unsubscribed</small><b>{format(analytics?.unsubscribedUsers)}</b></div>
        <div className="mini-card"><small>New Subscribers · 30 days</small><b>{format(analytics?.newSubscribers30Days)}</b></div>
        <div className="mini-card"><small>Eligible Marketing Recipients</small><b>{format(analytics?.eligibleRecipients)}</b></div>
      </div>}
      {dashboard && error && <p className="error" role="alert">Latest refresh failed; showing the last successful counts. {error}</p>}
    </section>

    <div className="grid2">
      <section className="card"><h3 className="section-title">Audience</h3><b>{format(dashboard?.verifiedUsers)}</b><p className="help">Verified email accounts</p><b>{format(analytics?.eligibleRecipients)}</b><p className="help">Eligible registered and guest marketing subscribers</p></section>
      <section className="card">
        <h3 className="section-title">Compose email</h3>
        <label className="field">Recipient audience<select className="input" value={audience} onChange={(event) => { setAudience(event.target.value); if (event.target.value !== 'verified_users') setIncludeMarketingInvitation(false); }} disabled={busy}><option value="marketing_subscribers">Marketing subscribers (consent required)</option><option value="verified_users">Verified users (fixed operational notice)</option></select></label>
        {audience === 'marketing_subscribers' ? <><p className="help">Campaigns reach verified subscribers who consented to the selected topic.</p><label className="field">Email topic<select className="input" value={topic} onChange={(event) => setTopic(event.target.value)} disabled={busy}><option value="offers">Promotions and special offers</option><option value="updates">Product updates and announcements</option><option value="blog">Blog articles and educational content</option></select></label><label className="field">Subject<input className="input" maxLength={160} value={subject} onChange={(event) => setSubject(event.target.value)}/></label><div className="actions"><button className="btn" type="button" onClick={() => insert('strong')}>Bold</button><button className="btn" type="button" onClick={() => insert('em')}>Italic</button><button className="btn" type="button" onClick={() => insert('p')}>Paragraph</button><button className="btn" type="button" onClick={() => insert('ul')}>List</button></div><label className="field">Rich text HTML<textarea className="input" rows={9} maxLength={30000} value={html} onChange={(event) => setHtml(event.target.value)}/></label></> : <><p className="help">Only the fixed service notice can reach verified users. This invitation option does not change the eligible recipient list.</p><label className="field">Service<select className="input" value={service} onChange={(event) => setService(event.target.value)}><option value="chat">AI chat</option><option value="payments">Payments</option><option value="subscriptions">Subscriptions</option><option value="withdrawals">Withdrawals</option><option value="account_access">Account access</option></select></label><label className="field">Notice type<select className="input" value={notice} onChange={(event) => setNotice(event.target.value)}><option value="maintenance_scheduled">Scheduled maintenance</option><option value="service_interruption">Service interruption</option><option value="service_restored">Service restored</option></select></label><label className="field">Started at<input className="input" type="datetime-local" value={startedAt} onChange={(event) => setStartedAt(event.target.value)}/></label>{notice !== 'service_restored' && <label className="field">Estimated restoration (optional)<input className="input" type="datetime-local" value={expectedAt} onChange={(event) => setExpectedAt(event.target.value)}/></label>}<label className="checkrow"><input type="checkbox" checked={includeMarketingInvitation} disabled={busy} onChange={(event) => setIncludeMarketingInvitation(event.target.checked)}/> Include Marketing Subscription Button</label><p className="help">Optional invitation shown only in this fixed service notice. Already subscribed or suppressed recipients do not receive a subscription button.</p></>}
        <label className="field">Send at (optional)<input className="input" type="datetime-local" value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)}/></label>
        <h4>Email preview</h4><iframe title="Email preview" sandbox="" srcDoc={`<!doctype html><meta name="viewport" content="width=device-width"><body style="font:16px Arial;color:#111;padding:18px;border-top:6px solid #f4c430">${previewHtml}</body>`} style={{ width: '100%', height: 360, background: 'white', border: '1px solid #ddd', borderRadius: 8 }}/>
        <div className="actions"><button className="btn" disabled={busy || (audience === 'marketing_subscribers' ? !subject.trim() || !html.trim() : !startedAt)} onClick={() => void submit(true)}>Send test email</button><button className="btn btn-primary" disabled={busy || (audience === 'marketing_subscribers' ? !subject.trim() || !html.trim() : !startedAt)} onClick={() => void submit(false)}>{scheduledAt ? 'Schedule email' : 'Queue email'}</button></div>
        {message && <p className="help" role="status">{message}</p>}{error && <p className="error" role="alert">{error}</p>}
      </section>
    </div>

    <section className="card"><h3 className="section-title">Campaign history and delivery statistics</h3><div className="tablewrap"><table className="table"><thead><tr><th>Created</th><th>Subject</th><th>Audience</th><th>Invitation</th><th>Status</th><th>Sent</th><th>Delivered</th><th>Failed / suppressed</th><th>Scheduled</th></tr></thead><tbody>{dashboard?.campaigns.map((item) => { const stats = dashboard.campaignStats.find((row) => String(row.campaignId) === String(item.id)); return <tr key={String(item.id)}><td>{new Date(String(item.created_at)).toLocaleString()}</td><td>{String(item.subject)}</td><td>{String(item.audience)}</td><td>{item.include_marketing_invitation ? 'Included' : '—'}</td><td>{String(item.status)}</td><td>{format(Number(stats?.sent ?? 0))}</td><td>{format(Number(stats?.delivered ?? 0))}</td><td>{format(Number(stats?.failed ?? 0) + Number(stats?.suppressed ?? 0) + Number(stats?.bounced ?? 0) + Number(stats?.complained ?? 0))}</td><td>{item.scheduled_at ? new Date(String(item.scheduled_at)).toLocaleString() : 'Now'}</td></tr>; })}</tbody></table></div></section>
  </div>;
}
