'use client';
import { useCallback, useEffect, useState } from 'react';
import { CampaignAdminPanel } from '@/components/campaigns/CampaignAdminPanel';
import { CheckCircle2, Clock3, ExternalLink, RefreshCw, X } from 'lucide-react';
import { challengeMfaFactor, getAccessToken, listMfaFactors, verifyMfaFactor } from '@/lib/supabase/auth';
type Row = { id: string; username: string; post_url: string; x_username: string|null; submitted_at: string; status: string; reward_diamonds: string; rejection_reason: string|null; reviewed_at: string|null };
type Report = { task: { id: string; title: string; reward_diamonds: string; minimum_followers: number; is_open: boolean }; submissions: Row[]; counts: { total: number; pending: number; approved: number; rejected: number; awarded: string }; hasMore: boolean };
async function api(path: string, init: RequestInit = {}) {
 const token = getAccessToken();
 const response = await fetch(path, { ...init, cache: 'no-store', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers } });
 const data = await response.json().catch(() => ({}));
 if (!response.ok) throw new Error(data.code === 'MFA_REQUIRED' ? 'MFA_REQUIRED' : data.message || data.code || 'Request failed');
 return data;
}
export function SocialTasksPanel() {
 const [report, setReport] = useState<Report|null>(null);
 const [filter, setFilter] = useState('pending');
 const [page, setPage] = useState(0);
 const [busy, setBusy] = useState(false);
 const [error, setError] = useState('');
 const [message, setMessage] = useState('');
 const [needsRefresh, setNeedsRefresh] = useState(false);
 const [reasons, setReasons] = useState<Record<string,string>>({});
 const [mfaCode, setMfaCode] = useState('');
 const [pending, setPending] = useState<{ method: 'PATCH'|'POST'; body: object; endpoint?: string }|null>(null);
 const load = useCallback(async () => { const current = await api(`/api/admin/social-tasks?status=${filter}&page=${page}`) as Report; setReport(current); setNeedsRefresh(false); return current; }, [filter,page]);
 useEffect(() => { void load().catch(cause => setError(cause.message)); }, [load]);
 const refresh = () => {
  setBusy(true);
  void load().then(() => { setError(''); setMessage('Task status refreshed.'); }).catch(cause => setError(cause instanceof Error ? cause.message : 'Could not refresh task status.')).finally(() => setBusy(false));
 };
 const perform = async (method: 'PATCH'|'POST', body: object, endpoint = '/api/admin/social-tasks') => {
  if (busy || needsRefresh) return;
  setBusy(true); setError(''); setMessage('');
  let reconciled = false;
  try {
   try { await api(endpoint, { method, body: JSON.stringify(body) }); }
   catch (cause) {
    const detail = cause instanceof Error ? cause.message : 'Action failed';
    if (detail === 'MFA_REQUIRED') { setPending({ method, body, endpoint }); return; }
    if(endpoint !== '/api/admin/social-tasks') { setNeedsRefresh(true); setError('Could not confirm the lifecycle change. Refresh task status before trying again.'); return; }
    try {
     if (method === 'PATCH') {
      const current = await load();
      if (current.task.is_open !== (body as { open: boolean }).open) {
       setNeedsRefresh(true);
       setError('The task availability change is not confirmed yet. Refresh status before trying again.');
       return;
      }
     } else {
      const action = body as { submissionId: string; action: 'approve'|'reject' };
      const current = await api(`/api/admin/social-tasks?submissionId=${encodeURIComponent(action.submissionId)}`) as { submission: { status: string } };
      const expected = action.action === 'approve' ? 'approved' : 'rejected';
      if (current.submission.status !== expected) {
       setNeedsRefresh(true);
       setError(current.submission.status === 'pending' ? 'The review is not confirmed yet. Refresh status before trying again.' : `Submission is already ${current.submission.status}. Refresh the list before taking another action.`);
       return;
      }
     }
    } catch {
     setNeedsRefresh(true);
     setError('Could not confirm whether the action was saved. Refresh task status before trying again.');
     return;
    }
    reconciled = true;
   }
   setPending(null); setMfaCode('');
   try { await load(); setMessage(reconciled ? 'Task status confirmed.' : 'Changes saved.'); }
   catch { setNeedsRefresh(true); setMessage(reconciled ? 'Task status was confirmed, but the list could not refresh. Refresh before another action.' : 'Changes were saved, but the list could not refresh. Refresh task status before another action.'); }
  } finally { setBusy(false); }
 };
 const verify = async () => {
  if (!pending || !/^\d{6,8}$/.test(mfaCode)) return;
  setBusy(true); setError('');
  try {
   const token = getAccessToken(); if (!token) throw new Error('Sign in again.');
   const factor = (await listMfaFactors(token)).find(item => item.factor_type === 'totp' && item.status === 'verified');
   if (!factor) throw new Error('Set up a verified admin authenticator in Manual rewards first.');
   const challenge = await challengeMfaFactor(factor.id, token);
   await verifyMfaFactor(factor.id, challenge, mfaCode, token);
   const action = pending; setPending(null); setMfaCode(''); setBusy(false);
   await perform(action.method, action.body, action.endpoint);
  } catch (cause) { setError(cause instanceof Error ? cause.message : 'MFA verification failed'); setBusy(false); }
 };
 const task = report?.task;
 return <div className="earn-admin social-admin"><CampaignAdminPanel/>
  {message && <p className="notice" role="status">{message}</p>}{error && <p className="notice" role="alert">{error}</p>}
  {!report ? <section className="card"><p role="status">Loading social tasks…</p><button className="btn" disabled={busy} onClick={refresh}>Retry</button></section> : <>
   <section className="card"><div className="social-admin-head"><div><p className="eyebrow">X SOCIAL TASK</p><h3>{task?.title}</h3><p className="help">Reward: {task?.reward_diamonds} diamonds · Minimum followers: {task?.minimum_followers}</p></div><span className="predict-state">{task?.is_open ? 'OPEN' : 'CLOSED'}</span></div><div className="admin-actions">{['hide','unhide','archive','restore','delete'].map(action => <button key={action} className="btn" disabled={busy} onClick={() => { if(action==='delete' && !window.confirm('Remove the X task from discovery and close it? All submissions, reviews and financial history will be preserved.')) return; void perform('POST', {action:`legacy_${action}`}, '/api/admin/campaigns'); }}>{action[0].toUpperCase()+action.slice(1)}</button>)}<button className="btn btn-primary" disabled={busy || needsRefresh || task?.is_open} onClick={() => void perform('PATCH', { open: true })}>Open task</button><button className="btn" disabled={busy || needsRefresh || !task?.is_open} onClick={() => void perform('PATCH', { open: false })}>Close task</button><button className="btn" disabled={busy} onClick={refresh}><RefreshCw size={15}/> Refresh</button></div></section>
   <div className="earn-stats" aria-label="Social task statistics"><span><b>{report.counts.total}</b><small>Total submissions</small></span><span><b>{report.counts.pending}</b><small>Pending reviews</small></span><span><b>{report.counts.approved}</b><small>Approved</small></span><span><b>{report.counts.rejected}</b><small>Rejected</small></span><span><b>{report.counts.awarded} ◆</b><small>Diamonds awarded</small></span></div>
   <section className="card"><div className="social-admin-head"><h3>Manual review</h3><div className="social-filters" role="group" aria-label="Submission filter">{(['pending','approved','rejected','all'] as const).map(value => <button key={value} className={`btn ${filter===value ? 'btn-primary' : ''}`} aria-pressed={filter===value} onClick={() => { setFilter(value); setPage(0); }}>{value==='all' ? 'All Submissions' : value[0].toUpperCase()+value.slice(1)}</button>)}</div></div>
    {report.submissions.length ? <div className="social-review-list">{report.submissions.map(row => <article key={row.id} className="social-review-card"><div className="social-admin-head"><div><strong>@{row.username}</strong><p className="help">X: {row.x_username ? `@${row.x_username}` : 'username unavailable from share link'} · {new Date(row.submitted_at).toLocaleString()}</p></div><span className="predict-state">{row.status}</span></div><a href={row.post_url} target="_blank" rel="noopener noreferrer" className="social-post-link">View X Post <ExternalLink size={14}/></a><p className="help">{row.post_url}</p><p className="help">Reward: {row.reward_diamonds} diamonds{row.reviewed_at ? ` · Reviewed ${new Date(row.reviewed_at).toLocaleString()}` : ''}</p>{row.rejection_reason && <p className="help">Reason: {row.rejection_reason}</p>}{row.status==='pending' && <><p className="help">Verify 100 followers, follow of @AiearnChat, AI EARN content, and the @AiearnChat tag on X before approving.</p><label className="field">Optional rejection reason<input className="input" value={reasons[row.id] ?? ''} maxLength={1000} onChange={event => setReasons({ ...reasons, [row.id]: event.target.value })}/></label><div className="admin-actions"><button className="btn btn-primary" disabled={busy || needsRefresh} onClick={() => void perform('POST', { submissionId: row.id, action: 'approve' })}><CheckCircle2 size={15}/> Approve</button><button className="btn" disabled={busy || needsRefresh} onClick={() => void perform('POST', { submissionId: row.id, action: 'reject', reason: reasons[row.id] ?? '' })}><X size={15}/> Reject</button></div></>}</article>)}</div> : <p>No {filter === 'all' ? '' : filter} submissions yet.</p>}
    <div className="admin-actions"><button className="btn" disabled={page===0} onClick={() => setPage(page-1)}>Previous</button><span>Page {page+1}</span><button className="btn" disabled={!report.hasMore} onClick={() => setPage(page+1)}>Next</button></div>
   </section>
  </>}
  {pending && <div className="overlay mfa-overlay"><section className="dialog reward-mfa-dialog" role="dialog" aria-modal="true" aria-labelledby="social-mfa-title"><h3 id="social-mfa-title">Verify admin MFA</h3><p className="help">Enter your authenticator code to complete this action.</p><label className="field">Authenticator code<input className="input" autoFocus inputMode="numeric" autoComplete="one-time-code" value={mfaCode} onChange={event => setMfaCode(event.target.value.replace(/\D/g,''))} maxLength={8}/></label><div className="admin-actions"><button className="btn" onClick={() => { setPending(null); setMfaCode(''); }}>Cancel</button><button className="btn btn-primary" disabled={busy || !/^\d{6,8}$/.test(mfaCode)} onClick={() => void verify()}>{busy ? 'Verifying…' : 'Verify and continue'}</button></div></section></div>}
 </div>;
}
