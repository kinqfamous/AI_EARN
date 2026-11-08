'use client';
import { useEffect, useState } from 'react';
import { challengeMfaFactor, getAccessToken, listMfaFactors, type SupabaseMfaFactor, verifyMfaFactor } from '@/lib/supabase/auth';
type Config = { enabled: boolean; auto_create: boolean; entry_cost: string; max_user_diamonds: string; max_pool: string; fee_bps: number; duration_seconds: number; audience: string; number_min: number; number_max: number; number_options: number };
type Round = { id: string; status: string; pool: string; max_pool: string; entry_count: number; number_min: number; number_max: number; number_options: number; opens_at: string; closes_at: string; winning_number: number | null; last_error: string | null };
type Report = { config: Config; rounds: Round[]; audit: Array<{ action_type: string; target_id: string; reason: string; created_at: string }>; totals: Record<string, string | number | Record<string, number>> };
async function api(path: string, init: RequestInit = {}) {
 const token = getAccessToken();
 const response = await fetch(path, { ...init, cache: 'no-store', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
 const data = await response.json().catch(() => ({}));
 if (!response.ok) throw new Error(data.code || 'Request failed');
 return data;
}
export function PredictionManagementPanel() {
 const [report, setReport] = useState<Report | null>(null), [config, setConfig] = useState<Config | null>(null);
 const [numberOptionsTouched, setNumberOptionsTouched] = useState(false);
 const [selectedRound, setSelectedRound] = useState<string | null>(null), [roundEntries, setRoundEntries] = useState<Array<{ id: string; user_id: string; number: number; stake: string; created_at: string }>>([]), [entryPage, setEntryPage] = useState(0), [moreEntries, setMoreEntries] = useState(false);
 const [reason, setReason] = useState(''), [opensAt, setOpensAt] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
 const [mfaOpen, setMfaOpen] = useState(false), [mfaCode, setMfaCode] = useState(''), [mfaError, setMfaError] = useState(''), [mfaBusy, setMfaBusy] = useState(false), [mfaFactors, setMfaFactors] = useState<SupabaseMfaFactor[]>([]), [mfaFactorId, setMfaFactorId] = useState('');
 const [pendingAction, setPendingAction] = useState<{ path: string; body?: unknown; method?: string } | null>(null);
 const load = async () => { const result = await api('/api/admin/prediction') as Report; setReport(result); setConfig(result.config); };
 useEffect(() => { void load().catch((e) => setMessage(e.message)); }, []);
 const inspect = async (roundId: string, page = 0) => { try { const result = await api(`/api/admin/prediction/entries?roundId=${roundId}&page=${page}`) as { entries: typeof roundEntries; hasMore: boolean }; setSelectedRound(roundId); setRoundEntries((prior) => page ? [...prior, ...result.entries] : result.entries); setEntryPage(page); setMoreEntries(result.hasMore); } catch (e) { setMessage(e instanceof Error ? e.message : 'Entries unavailable'); } };
 const requestMfa = async (action: { path: string; body?: unknown; method?: string }) => {
  setPendingAction(action); setMfaOpen(true); setMfaCode(''); setMfaError('Loading your verified authenticator…');
  try {
   const token = getAccessToken();
   if (!token) throw new Error('Your session expired. Sign in again before verifying MFA.');
   const factors = (await listMfaFactors(token)).filter((factor) => factor.factor_type === 'totp' && factor.status === 'verified');
   setMfaFactors(factors); setMfaFactorId(factors[0]?.id ?? '');
   setMfaError(factors.length ? '' : 'No verified authenticator is enrolled. Open Admin → Rewards and choose “Set up or verify admin authenticator,” then return here.');
  } catch (cause) { setMfaFactors([]); setMfaError(cause instanceof Error ? cause.message : 'Could not load your authenticator.'); }
 };
 const run = async (path: string, body: unknown, method = 'POST') => {
  const action = { path, body, method };
  setBusy(true); setMessage('');
  try { await api(path, { method, body: JSON.stringify(body) }); await load(); setNumberOptionsTouched(false); setMessage('Action completed.'); }
  catch (cause) {
   if (cause instanceof Error && cause.message === 'MFA_REQUIRED') await requestMfa(action);
   else setMessage(cause instanceof Error ? cause.message : 'Action failed');
  } finally { setBusy(false); }
 };
 const verifyMfaAndRetry = async () => {
  const code = mfaCode.trim(), token = getAccessToken();
  if (!pendingAction || !token || !mfaFactorId || !/^\d{6,8}$/.test(code)) { setMfaError('Enter the current 6 to 8 digit authenticator code.'); return; }
  setMfaBusy(true); setMfaError('');
  try {
   const challengeId = await challengeMfaFactor(mfaFactorId, token);
   await verifyMfaFactor(mfaFactorId, challengeId, code, token);
   const action = pendingAction;
   setPendingAction(null); setMfaOpen(false); setMfaCode('');
   await run(action.path, action.body, action.method);
  } catch (cause) { setMfaError(cause instanceof Error ? cause.message : 'Authenticator verification failed.'); }
  finally { setMfaBusy(false); }
 };
 const field = (key: keyof Config, label: string, type: 'number' | 'checkbox' = 'number') => <label className="field" key={key}>{label}<input className="input" type={type} min={key === 'number_options' ? 2 : undefined} max={key === 'number_options' ? 30 : undefined} step={type === 'number' ? 1 : undefined} checked={type === 'checkbox' ? Boolean(config?.[key]) : undefined} value={type === 'checkbox' ? undefined : String(config?.[key] ?? '')} onChange={(e) => { if (key === 'number_options') setNumberOptionsTouched(true); setConfig((prior) => prior && { ...prior, [key]: type === 'checkbox' ? e.target.checked : Number(e.target.value) }); }}/></label>;
 const saveConfig = () => { if (!config) return; const { enabled, auto_create, entry_cost, max_user_diamonds, max_pool, fee_bps, duration_seconds, audience, number_options } = config; const values = { enabled, auto_create, entry_cost, max_user_diamonds, max_pool, fee_bps, duration_seconds, audience, ...(numberOptionsTouched ? { number_options } : {}) }; void run('/api/admin/prediction', { values, reason }, 'PATCH'); };
 return <div className="earn-admin"><p className="help">Changes apply to future rounds only. The production server flag must also be enabled before any entries or scheduler work can run.</p>{message && <p className="notice" role="status">{message}</p>}{!report || !config ? <p>Loading game management…</p> : <>
 <div className="earn-stats">{Object.entries(report.totals).filter(([key]) => key !== 'participantsPerRound').map(([key, value]) => <span className="card" key={key}><b>{String(value)}</b><small>{key.replaceAll(/([A-Z])/g,' $1')}</small></span>)}</div>
 <section className="card"><h3>Future round settings</h3><div className="earn-form-grid">{field('enabled','Game enabled','checkbox')}{field('auto_create','Automatically create subsequent rounds','checkbox')}{field('entry_cost','Minimum / unit entry')}{field('max_user_diamonds','Maximum user commitment')}{field('max_pool','Maximum pool')}{field('fee_bps','Platform fee (basis points)')}{field('duration_seconds','Round duration (seconds)')}{field('number_options','Number of Prediction Options')}<label className="field">Audience<select className="input" value={config.audience} onChange={(e) => setConfig({ ...config, audience: e.target.value })}><option value="everyone">Everyone</option><option value="subscribers">Subscribers only</option></select></label></div><p className="help">Current default: {config.number_min}–{config.number_max} ({config.number_options} options). Selecting a count gives future rounds 1 through that count, up to 30. Existing rounds keep their original numbers. Maximum user and pool amounts must be exact multiples of the unit entry. 1000 basis points = 10%.</p><label className="field">Audit reason<input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="At least eight characters"/></label><button className="btn btn-primary" disabled={busy || reason.trim().length < 8} onClick={saveConfig}>Save future settings</button></section>
 <section className="card"><h3>Create or schedule a round</h3><p className="help">Leave opening time blank to launch now. Only one unfinished round can exist at a time.</p><label className="field">Opening time (local display; stored in UTC)<input className="input" type="datetime-local" value={opensAt} onChange={(e) => setOpensAt(e.target.value)}/></label><button className="btn btn-primary" disabled={busy || !config.enabled} onClick={() => void run('/api/admin/prediction/rounds', { opensAt: opensAt ? new Date(opensAt).toISOString() : undefined })}>Create round</button></section>
 <section className="card"><h3>Rounds</h3><div className="tablewrap"><table className="table"><thead><tr><th>Round</th><th>Status</th><th>Participants</th><th>Entries</th><th>Numbers</th><th>Pool</th><th>Close (UTC)</th><th>Result / Error</th><th>Action</th></tr></thead><tbody>{report.rounds.map((r) => <tr key={r.id}><td title={r.id}>{r.id.slice(0,8)}</td><td>{r.status}</td><td>{(report.totals.participantsPerRound as Record<string, number> | undefined)?.[r.id] ?? 0}</td><td>{r.entry_count}</td><td>{r.number_min}–{r.number_max}</td><td>{r.pool} / {r.max_pool} ◆</td><td>{new Date(r.closes_at).toISOString()}</td><td>{r.winning_number ?? r.last_error ?? '—'}</td><td><button className="btn" onClick={() => void inspect(r.id)}>View entries</button>{!['completed','cancelled'].includes(r.status) && <><button className="btn" disabled={busy || reason.trim().length < 8} onClick={() => void run('/api/admin/prediction/cancel', { roundId: r.id, reason })}>Cancel and refund</button>{new Date(r.closes_at).getTime() <= Date.now() && <button className="btn" disabled={busy || reason.trim().length < 8} onClick={() => void run('/api/admin/prediction/retry', { roundId: r.id, reason })}>Retry settlement</button>}</>}</td></tr>)}</tbody></table></div>{selectedRound && <div><h4>Entries for {selectedRound.slice(0,8)}</h4><div className="tablewrap"><table className="table"><thead><tr><th>User ID</th><th>Number</th><th>Stake</th><th>Entered</th></tr></thead><tbody>{roundEntries.map((e) => <tr key={e.id}><td>{e.user_id}</td><td>{e.number}</td><td>{e.stake} ◆</td><td>{new Date(e.created_at).toLocaleString()}</td></tr>)}</tbody></table></div>{moreEntries && <button className="btn" onClick={() => void inspect(selectedRound, entryPage+1)}>Older entries</button>}</div>}</section>
 <section className="card"><h3>Audited actions</h3>{report.audit.length ? <ul>{report.audit.map((a, i) => <li key={i}>{new Date(a.created_at).toLocaleString()} · {a.action_type} · {a.target_id} · {a.reason}</li>)}</ul> : <p>No actions yet.</p>}</section>
 </>}
 {mfaOpen && <div className="overlay mfa-overlay"><section className="dialog reward-mfa-dialog" role="dialog" aria-modal="true" aria-labelledby="prediction-mfa-title"><button className="close" type="button" aria-label="Close MFA verification" disabled={mfaBusy} onClick={() => { setMfaOpen(false); setPendingAction(null); }}>×</button><h3 id="prediction-mfa-title">Verify admin MFA</h3><p className="help">Verify your authenticator to create the round and complete this admin action.</p>{mfaError && <div className="notice" role="alert">{mfaError}</div>}{mfaFactors.length > 0 && <form className="form" onSubmit={(event) => { event.preventDefault(); void verifyMfaAndRetry(); }}>{mfaFactors.length > 1 && <label className="field">Authenticator<select className="input" value={mfaFactorId} onChange={(event) => setMfaFactorId(event.target.value)}>{mfaFactors.map((factor) => <option value={factor.id} key={factor.id}>{factor.friendly_name || 'Authenticator app'}</option>)}</select></label>}<label className="field">Authenticator code<input className="input" autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,8}" maxLength={8} value={mfaCode} onChange={(event) => setMfaCode(event.target.value.replace(/\D/g, ''))} placeholder="6-digit code"/></label><div className="actions reward-confirm-actions"><button className="btn" type="button" disabled={mfaBusy} onClick={() => { setMfaOpen(false); setPendingAction(null); }}>Cancel</button><button className="btn btn-primary" type="submit" disabled={mfaBusy || !/^\d{6,8}$/.test(mfaCode)}>{mfaBusy ? 'Verifying…' : 'Verify and continue'}</button></div></form>}</section></div>}
 </div>;
}
