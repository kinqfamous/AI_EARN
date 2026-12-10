'use client';

import { useCallback, useEffect, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';
import type { Assessment } from '@/lib/fraud/core';

type CaseRow = { id: string; user_id: string | null; kind?: 'account' | 'shared_ip' | 'rule'; rule?: string | null; title?: string | null; confidence?: string | null; score: number; severity: string; status: string; version: number; assigned_to: string | null; updated_at: string };
function caseRisk(row: CaseRow) {
  if (row.kind === 'rule') {
    if (row.severity === 'high') return 'Security alert · High confidence';
    return row.confidence === 'Informational' ? row.confidence : `${row.confidence ?? 'Low'} confidence`;
  }
  return row.user_id ? `${row.score}/100 · ${row.severity}` : 'Informational';
}
type SharedIp = {
  accountCount: number; firstObservedAt: string; latestObservedAt: string; expiresAt: string;
  lastNearTimeAt: string | null; windowHours: number; page: number; pageSize: number;
  accounts: Array<{ userId: string; username: string | null; firstObservedAt: string; latestObservedAt: string; firstEventId: string; latestEventId: string }>;
};
type Comparison = {
  accounts: Array<{ userId: string; username: string | null; createdAt: string;
    rewardEvents: Array<{ id: string; at: string }>;
    events: Array<{ key: string; category: string; sourceId: string; occurredAt: string }> }>;
  referralIds: string[];
  withdrawalMatches: Array<{ first_id: string; second_id: string }>;
  ruleMatches: Array<{ id: string; title: string; confidence: string; updated_at: string }>;
  networkMatches: Array<{ case_id: string; first_seen: string; second_seen: string; first_event: string; second_event: string }>;
};
type EngineHealth = { lastEvaluated: string | null; lastEvent: string | null; evaluatedEvents: number; findings: number; lastError: string | null; lastErrorCode: string | null; failures: number };
type ScanProgress = { inspected: number; done: boolean; ruleMatches: number; newRuleAlerts: number; ruleErrors: number; missingRuleCoverage: number };
const emptyScan = { inspected: 0, done: false, ruleMatches: 0, newRuleAlerts: 0, ruleErrors: 0, missingRuleCoverage: 0 };
type Details = { case: CaseRow & { assessment: Assessment & { confidence?: string } }; sharedIp?: SharedIp; history: Array<{ id: number; action: string; note: string | null; actor_id: string | null; created_at: string }> };
type Dashboard = { cases: CaseRow[]; unreadAlerts: number; openCases: number; highRiskCases: number; page: number; pageSize: number; totalCases: number;
  health?: Partial<Record<'shared_ip' | 'activity' | 'attempts', EngineHealth>>;
  monitoring?: { enabled: boolean; networkConfigured: boolean; windowHours: number | null };
};
const time = (value: string | null) => value ? new Date(value).toLocaleString() : 'No recorded event';
function networkStatus(dashboard: Dashboard) {
  if (!dashboard.monitoring?.enabled) return 'IP capture unavailable · automatic monitoring is disabled';
  if (!dashboard.monitoring.networkConfigured) return 'IP capture partially configured · check the HMAC key and observation window';
  const health = dashboard.health?.shared_ip;
  if (health?.lastError && (!health.lastEvaluated || health.lastError > health.lastEvaluated)) {
    return `IP association storage failing · latest database error ${time(health.lastError)}`;
  }
  if (!health?.lastEvaluated) return 'IP capture configured · awaiting a verified Netlify request';
  return 'IP detection operational · a trusted network observation was processed';
}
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
  const [secondUserId, setSecondUserId] = useState('');
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [filter, setFilter] = useState('');
  const [status, setStatus] = useState('under_review');
  const [note, setNote] = useState('');
  const [reviewerId, setReviewerId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const [caseType, setCaseType] = useState('all');
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [inspection, setInspection] = useState('');
  const reload = useCallback(async (targetPage = page) => { setDashboard(await api(`?page=${targetPage}&type=${caseType}`)); }, [caseType, page]);
  useEffect(() => { void reload(page).catch(e => setError(e instanceof Error ? e.message : 'Fraud monitoring is temporarily unavailable.')); }, [reload, page]);
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await work(); await reload(); } catch (e) { setError(e instanceof Error ? e.message : 'Monitoring unavailable'); }
    finally { setBusy(false); }
  };
  const scanAllAccounts = () => void run(async () => {
    let cursor: string | null = null;
    let progress = emptyScan;
    setInspection('');
    setScanProgress(progress);
    while (!progress.done) {
      const batch = await api('', { action: 'scan_batch', after: cursor });
      cursor = batch.lastUserId;
      progress = {
        inspected: progress.inspected + batch.inspected,
        done: batch.done,
        ruleMatches: progress.ruleMatches + (batch.ruleMatches ?? 0),
        newRuleAlerts: progress.newRuleAlerts + (batch.newRuleAlerts ?? 0),
        ruleErrors: progress.ruleErrors + (batch.ruleErrors ?? 0),
        missingRuleCoverage: progress.missingRuleCoverage + (batch.missingRuleCoverage ?? batch.inspected),
      };
      setScanProgress(progress);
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
    {dashboard?.monitoring && <details>
      <summary>Automatic monitoring health{!dashboard.monitoring.enabled ? ' · disabled'
        : !dashboard.health?.activity?.lastEvaluated ? ' · no recent activity evaluations' : ''}</summary>
      <p>{networkStatus(dashboard)}{dashboard.monitoring.networkConfigured
        ? ` · Shared-IP window ${dashboard.monitoring.windowHours} hours` : ''}</p>
      <p className="help">Metrics cover the last 30 UTC days. Network evidence starts when collection is enabled. Account activity rules use a bounded 30-day sample of committed records.</p>
      {(['shared_ip', 'activity', 'attempts'] as const).map(engine => {
        const health = dashboard.health?.[engine];
        return <div key={engine}>
          <h4>{engine === 'shared_ip' ? 'Shared IP' : engine === 'activity' ? 'Committed activity rules' : 'Observed attempt rules'}</h4>
          <p>Latest evaluation {time(health?.lastEvaluated ?? null)} · Latest processed event {time(health?.lastEvent ?? null)}</p>
          <p>{health?.evaluatedEvents ?? 0} evaluations · {health?.findings ?? 0} findings · {health?.failures ?? 0} recorded failures. Latest failure {time(health?.lastError ?? null)}{health?.lastErrorCode && ` (${health.lastErrorCode})`}.</p>
        </div>;
      })}
    </details>}
    {primary && <div><p className="help">Scan all registered accounts for committed activity and refresh their investigation records. The scan runs in resumable batches.</p>
      <button className="btn btn-primary" disabled={busy} onClick={scanAllAccounts}>Inspect all user activity</button>
      {scanProgress && <p role="status">Inspected {scanProgress.inspected} accounts{scanProgress.done ? ' · scan complete' : busy ? ' · scanning…' : ' · scan stopped'}
        {' · '}{scanProgress.ruleMatches} independent rule matches · {scanProgress.newRuleAlerts} new rule alerts
        {scanProgress.ruleErrors > 0 && ` · ${scanProgress.ruleErrors} rule checks failed`}
        {scanProgress.missingRuleCoverage > 0 && ` · Independent rules unavailable for ${scanProgress.missingRuleCoverage} accounts. Check the fraud monitoring migration.`}
      </p>}
    </div>}
    {primary && <form onSubmit={e => { e.preventDefault(); void run(async () => {
      setInspection('');
      const { result } = await api('', { action: 'inspect', userId: userId.trim() });
      const rules = result?.rules;
      setInspection(rules
        ? `Independent rules: ${rules.matches} matches, ${rules.alerts} new alerts${rules.errors.length ? `, ${rules.errors.length} checks failed` : ''}.`
        : 'Independent rules were unavailable for this account. Check the fraud monitoring migration.');
      setDetails(null);
    }); }}>
      <label className="field">Inspect one account UUID<input className="input" value={userId} onChange={e => setUserId(e.target.value)} required/></label>
      <p className="help">Inspects one account using a bounded 30-day activity sample.</p>
      <button className="btn" disabled={busy || !userId.trim()}>Inspect account</button>
    </form>}
    {inspection && <p role="status">{inspection}</p>}
    {primary && <details>
      <summary>Compare two accounts</summary>
      <form onSubmit={e => { e.preventDefault(); void run(async () => {
        setComparison(null);
        setComparison(await api('', { action: 'compare', firstUserId: userId.trim(), secondUserId: secondUserId.trim() }));
      }); }}>
        <label className="field">First account UUID<input className="input" value={userId} onChange={e => setUserId(e.target.value)} required/></label>
        <label className="field">Second account UUID<input className="input" value={secondUserId} onChange={e => setSecondUserId(e.target.value)} required/></label>
        <button className="btn" disabled={busy || !userId.trim() || !secondUserId.trim()}>Compare recorded evidence</button>
      </form>
      {comparison && <div>
        <p className="help">This comparison uses bounded 30-day activity samples and retained network evidence. Device identifiers and task proof similarity are unavailable.</p>
        {comparison.accounts.map(account => <div key={account.userId}>
          <h4>{account.username ?? 'Account'}</h4>
          <p>{account.userId} · Registered {time(account.createdAt)} · {account.rewardEvents.length} sampled rewarded conversations</p>
          <details><summary>Recorded activity references</summary>
            <ul>{account.events.map(event => <li key={event.key}>{event.category} · {time(event.occurredAt)} · {event.sourceId}</li>)}</ul>
          </details>
        </div>)}
        <p>Direct referral references {comparison.referralIds.join(', ') || 'None found'}</p>
        <details><summary>Shared withdrawal destination references ({comparison.withdrawalMatches.length})</summary>
          <ul>{comparison.withdrawalMatches.map(match => <li key={`${match.first_id}:${match.second_id}`}>{match.first_id} · {match.second_id}</li>)}</ul>
        </details>
        {comparison.ruleMatches?.length > 0 && <details><summary>Independent findings involving both accounts ({comparison.ruleMatches.length})</summary>
          <ul>{comparison.ruleMatches.map(match => <li key={match.id}>
            <button className="btn" disabled={busy} onClick={() => void run(async () => {
              setDetails(await api(`?caseId=${match.id}`)); setNote('');
            })}>{match.title}</button> · {match.confidence} confidence · {time(match.updated_at)}
          </li>)}</ul>
        </details>}
        <details><summary>Retained Shared IP investigations ({comparison.networkMatches.length})</summary>
          <ul>{comparison.networkMatches.map(match => <li key={match.case_id}>{time(match.first_seen)} · {match.first_event} and {time(match.second_seen)} · {match.second_event}</li>)}</ul>
        </details>
      </div>}
    </details>}
    <label className="field">Investigation type<select className="input" value={caseType} onChange={e => {
      setPage(0); setCaseType(e.target.value); setFilter(''); setDetails(null);
    }}>
      <option value="all">All investigations</option><option value="shared_ip">Shared IP</option><option value="rule">Independent rule findings</option>
    </select></label>
    <label className="field">Filter listed cases by account ID, finding type, severity, or status<input className="input" value={filter} onChange={e => setFilter(e.target.value)}/></label>
    <p className="help">Cases are sorted by highest risk first. Showing {dashboard?.cases.length ?? 0} of {dashboard?.totalCases ?? 0} investigations on this page.</p>
    <div style={{ overflowX: 'auto' }}><table><thead><tr><th>Account</th><th>Risk</th><th>Status</th><th>Investigation</th></tr></thead><tbody>
      {dashboard?.cases.filter(c => `${c.user_id ?? (c.kind === 'rule' ? `${c.title} ${c.rule}` : 'shared ip informational')} ${c.severity} ${c.status}`.includes(filter.trim().toLowerCase())).map(c => <tr key={c.id}>
        <td>{c.user_id ?? c.title ?? 'Shared IP'}</td><td>{caseRisk(c)}</td><td>{c.status}</td>
        <td><button className="btn" disabled={busy} onClick={() => void run(async () => { const result = await api(`?caseId=${c.id}`);
          if (!result.case) { setDetails(null); throw new Error('The investigation evidence has expired.'); }
          setDetails(result); setNote(''); })}>Review evidence</button></td>
      </tr>)}
    </tbody></table></div>
    {dashboard && dashboard.totalCases > dashboard.pageSize && <nav aria-label="Fraud investigation pages" style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 }}>
      <button className="btn" disabled={busy || page <= 0} onClick={() => setPage(value => Math.max(0, value - 1))}>Previous</button>
      <span>Page {dashboard.page + 1} of {Math.ceil(dashboard.totalCases / dashboard.pageSize)}</span>
      <button className="btn" disabled={busy || (page + 1) * dashboard.pageSize >= dashboard.totalCases} onClick={() => setPage(value => value + 1)}>Next</button>
    </nav>}
    {details?.case && <div>
      <h4>Investigation {details.case.id}</h4>
      <p>Assigned reviewer: {details.case.assigned_to || 'Primary admin review'}</p>
      {details.sharedIp ? <SharedIpDetails evidence={details.sharedIp} busy={busy} onPage={accountPage => void run(async () => {
        setDetails(await api(`?caseId=${details.case.id}&accountPage=${accountPage}`));
      })}/> : <>
      {details.case.kind === 'rule'
        ? <p>{details.case.assessment.findings[0]?.rule} · {details.case.assessment.confidence} confidence · Evidence recorded {time(details.case.assessment.sampledAt)}</p>
        : <p>Sampled {new Date(details.case.assessment.sampledAt).toLocaleString()}. This is a limited sample, with no complete financial exposure calculation.</p>}
      <h4>Directly associated accounts</h4>
      <ul>{details.case.assessment.accountIds.map(id => <li key={id}>{id}</li>)}</ul>
      <h4>Explainable findings</h4>
      <ul>{details.case.assessment.findings.map(f => <li key={f.rule}>
        <strong>{f.rule}{details.case.kind !== 'rule' && ` · ${f.points} points`}</strong><p>{f.explanation}</p>
        <details><summary>Recorded source IDs</summary><p style={{ overflowWrap: 'anywhere' }}>{f.sourceIds.join(', ') || 'Account creation timestamps'}</p></details>
      </li>)}</ul>
      </>}
      <form onSubmit={e => { e.preventDefault(); void run(async () => {
        await api('', { action: 'review', caseId: details.case.id, status, note, expectedVersion: details.case.version });
        setDetails(await api(`?caseId=${details.case.id}`)); setNote('');
      }); }}>
        <label className="field">Investigation status<select className="input" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="under_review">Under review</option><option value="dismissed">{details.sharedIp ? 'Dismiss shared-IP investigation' : 'Dismiss false positive'}</option>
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
      <ul>{details.history.map(h => <li key={h.id}>{new Date(h.created_at).toLocaleString()} · {h.actor_id ?? 'Automatic monitoring'} · {h.action}{h.note && <p>{h.note}</p>}</li>)}</ul>
    </div>}
  </section>;
}


function SharedIpDetails({ evidence, onPage, busy }: { evidence: SharedIp; onPage(page: number): void; busy: boolean }) {
  return <div>
    <h4>Shared IP · Informational</h4>
    <p className="help">Households, mobile carriers, and other networks can share a public address. A match carries zero risk points.</p>
    <p>{evidence.accountCount} accounts observed within {evidence.windowHours} hours.</p>
    <p>Earliest retained observation {time(evidence.firstObservedAt)} · Latest {time(evidence.latestObservedAt)}</p>
    <p>{evidence.lastNearTimeAt
      ? `Accounts were observed within five minutes of each other near ${time(evidence.lastNearTimeAt)}. This shows proximity in time.`
      : 'Historical use within the observation window. The address may have been reassigned.'}</p>
    <p>Current evidence expires {time(evidence.expiresAt)}.</p>
    <div style={{ overflowX: 'auto' }}><table>
      <thead><tr><th>Username</th><th>Account UUID</th><th>Observations and event references</th></tr></thead>
      <tbody>{evidence.accounts.map(account => <tr key={account.userId}>
        <td>{account.username ?? 'Unavailable'}</td><td>{account.userId}</td>
        <td><div>{time(account.firstObservedAt)} · {account.firstEventId}</div>
          {account.latestEventId !== account.firstEventId && <div>{time(account.latestObservedAt)} · {account.latestEventId}</div>}</td>
      </tr>)}</tbody>
    </table></div>
    {evidence.accountCount > evidence.pageSize && <nav aria-label="Shared IP account pages">
      <button className="btn" disabled={busy || evidence.page === 0} onClick={() => onPage(evidence.page - 1)}>Previous accounts</button>
      <button className="btn" disabled={busy || (evidence.page + 1) * evidence.pageSize >= evidence.accountCount} onClick={() => onPage(evidence.page + 1)}>Next accounts</button>
    </nav>}
  </div>;
}
