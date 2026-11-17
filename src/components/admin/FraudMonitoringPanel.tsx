'use client';

import { useCallback, useEffect, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';
import type { Assessment } from '@/lib/fraud/core';

type CaseRow = { id: string; user_id: string; score: number; severity: string; status: string; version: number; assigned_to: string | null; updated_at: string };
type Details = { case: CaseRow & { assessment: Assessment }; history: Array<{ id: number; action: string; note: string | null; actor_id: string; created_at: string }> };
type Dashboard = { cases: CaseRow[]; unreadAlerts: number; openCases: number; highRiskCases: number; page: number; pageSize: number; totalCases: number };
async function api(query = '', body?: Record<string, unknown>) {
  const response = await fetch(`/api/admin/fraud${query}`, {
    method: body ? 'POST' : 'GET', cache: 'no-store', signal: AbortSignal.timeout(25000),
    headers: { Authorization: `Bearer ${getAccessToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const value = await response.json();
  if (!response.ok) {
    const messages: Record<string, string> = {
      FRAUD_MONITORING_PERMISSIONS_REQUIRED: 'Monitoring database permissions need repair. Apply the latest fraud monitoring migration, then refresh.',
      FRAUD_MONITORING_MIGRATION_REQUIRED: 'The monitoring database needs its latest migration. Apply it, then refresh.',
    };
    const reference = typeof value.requestId === 'string' && /^[0-9a-f-]{36}$/i.test(value.requestId) ? ` Reference: ${value.requestId}.` : '';
    throw new Error(`${messages[value.code] || 'Fraud monitoring is temporarily unavailable. Try refreshing.'}${reference}`);
  }
  return value;
}

export function FraudMonitoringPanel({ primary }: { primary: boolean }) {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [details, setDetails] = useState<Details | null>(null);
  const [userId, setUserId] = useState('');
  const [filter, setFilter] = useState('');
  const [status, setStatus] = useState('under_review');
  const [note, setNote] = useState('');
  const [reviewerId, setReviewerId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const [scanProgress, setScanProgress] = useState<{ inspected: number; done: boolean } | null>(null);
  const reload = useCallback(async (targetPage = page) => { setDashboard(await api(`?page=${targetPage}`)); }, [page]);
  useEffect(() => { void reload(page).catch(e => setError(e instanceof Error ? e.message : 'Fraud monitoring is temporarily unavailable.')); }, [reload, page]);
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await work(); await reload(); } catch (e) { setError(e instanceof Error ? e.message : 'Monitoring unavailable'); }
    finally { setBusy(false); }
  };
  const scanAllAccounts = () => void run(async () => {
    let cursor: string | null = null, inspected = 0, done = false;
    setScanProgress({ inspected: 0, done: false });
    while (!done) {
      const batch = await api('', { action: 'scan_batch', after: cursor });
      inspected += batch.inspected;
      cursor = batch.lastUserId;
      done = batch.done;
      setScanProgress({ inspected, done });
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    setDetails(null);
  });
  return <section className="card form-card">
    <h3 className="section-title">Fraud Detection Center</h3>
    <p className="help">Monitoring only. Scores and alerts are investigative leads. Case reviews record staff decisions; account and financial actions require the existing separate admin process.</p>
    {error && <p role="alert">{error}</p>}
    {dashboard && <p>{dashboard.unreadAlerts} unread alerts · {dashboard.openCases} open investigations · {dashboard.highRiskCases} high or critical investigations</p>}
    <button className="btn" disabled={busy} onClick={() => void run(reload)}>Refresh monitoring</button>
    {primary && <div><p className="help">Scan all registered accounts for committed activity and refresh their investigation records. The scan runs in resumable batches.</p>
      <button className="btn btn-primary" disabled={busy} onClick={scanAllAccounts}>Inspect all user activity</button>
      {scanProgress && <p role="status">Inspected {scanProgress.inspected} accounts{scanProgress.done ? ' · scan complete' : ' · scanning…'}</p>}
    </div>}
    {primary && <form onSubmit={e => { e.preventDefault(); void run(async () => {
      await api('', { action: 'inspect', userId: userId.trim() }); setDetails(null);
    }); }}>
      <label className="field">Inspect one account UUID<input className="input" value={userId} onChange={e => setUserId(e.target.value)} required/></label>
      <p className="help">Inspects one account using a bounded 30-day activity sample.</p>
      <button className="btn" disabled={busy || !userId.trim()}>Inspect account</button>
    </form>}
    <label className="field">Filter listed cases by account ID, severity, or status<input className="input" value={filter} onChange={e => setFilter(e.target.value)}/></label>
    <p className="help">Cases are sorted by highest risk first. Showing {dashboard?.cases.length ?? 0} of {dashboard?.totalCases ?? 0} investigations on this page.</p>
    <div style={{ overflowX: 'auto' }}><table><thead><tr><th>Account</th><th>Risk</th><th>Status</th><th>Investigation</th></tr></thead><tbody>
      {dashboard?.cases.filter(c => `${c.user_id} ${c.severity} ${c.status}`.includes(filter.trim().toLowerCase())).map(c => <tr key={c.id}>
        <td>{c.user_id}</td><td>{c.score}/100 · {c.severity}</td><td>{c.status}</td>
        <td><button className="btn" disabled={busy} onClick={() => void run(async () => { setDetails(await api(`?caseId=${c.id}`)); setNote(''); })}>Review evidence</button></td>
      </tr>)}
    </tbody></table></div>
    {dashboard && dashboard.totalCases > dashboard.pageSize && <nav aria-label="Fraud investigation pages" style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 }}>
      <button className="btn" disabled={busy || page <= 0} onClick={() => setPage(value => Math.max(0, value - 1))}>Previous</button>
      <span>Page {page + 1} of {Math.ceil(dashboard.totalCases / dashboard.pageSize)}</span>
      <button className="btn" disabled={busy || (page + 1) * dashboard.pageSize >= dashboard.totalCases} onClick={() => setPage(value => value + 1)}>Next</button>
    </nav>}
    {details?.case && <div>
      <h4>Investigation {details.case.id}</h4>
      <p>Assigned reviewer: {details.case.assigned_to || 'Primary admin review'}</p>
      <p>Sampled {new Date(details.case.assessment.sampledAt).toLocaleString()}. This is a limited sample, with no complete financial exposure calculation.</p>
      <h4>Directly associated accounts</h4>
      <ul>{details.case.assessment.accountIds.map(id => <li key={id}>{id}</li>)}</ul>
      <h4>Explainable findings</h4>
      <ul>{details.case.assessment.findings.map(f => <li key={f.rule}>
        <strong>{f.rule} · {f.points} points</strong><p>{f.explanation}</p>
        <details><summary>Recorded source IDs</summary><p style={{ overflowWrap: 'anywhere' }}>{f.sourceIds.join(', ') || 'Account creation timestamps'}</p></details>
      </li>)}</ul>
      <form onSubmit={e => { e.preventDefault(); void run(async () => {
        await api('', { action: 'review', caseId: details.case.id, status, note, expectedVersion: details.case.version });
        setDetails(await api(`?caseId=${details.case.id}`)); setNote('');
      }); }}>
        <label className="field">Investigation status<select className="input" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="under_review">Under review</option><option value="dismissed">Dismiss false positive</option>
          <option value="escalated">Escalate investigation</option><option value="resolved">Resolve investigation</option>
        </select></label>
        <label className="field">Reason or analyst note<textarea className="input" value={note} onChange={e => setNote(e.target.value)} minLength={8} maxLength={2000} required/></label>
        <button className="btn btn-primary" disabled={busy || note.trim().length < 8}>Record investigation decision</button>
      </form>
      {primary && <form onSubmit={e => { e.preventDefault(); void run(async () => {
        await api('', { action: 'assign', caseId: details.case.id, reviewerId: reviewerId.trim(), note, expectedVersion: details.case.version });
        setDetails(await api(`?caseId=${details.case.id}`)); setNote(''); setReviewerId('');
      }); }}>
        <label className="field">Staff reviewer UUID<input className="input" value={reviewerId} onChange={e => setReviewerId(e.target.value)} required/></label>
        <p className="help">Enter the assignment reason in the analyst note above. Moderators can access only cases assigned to them.</p>
        <button className="btn" disabled={busy || !reviewerId.trim() || note.trim().length < 8}>Assign investigator</button>
      </form>}
      <h4>Audit history (latest 100)</h4>
      <ul>{details.history.map(h => <li key={h.id}>{new Date(h.created_at).toLocaleString()} · {h.actor_id} · {h.action}{h.note && <p>{h.note}</p>}</li>)}</ul>
    </div>}
  </section>;
}
