'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Gamepad2, RefreshCw, Trophy } from 'lucide-react';
import { getAccessToken } from '@/lib/supabase/auth';
import { verifyRound } from '@/lib/earn-more/verify';
import { predictionOptions } from '@/lib/earn-more/options';
import { predictionLifecycle } from '@/lib/earn-more/lifecycle';
import { PredictionNumberGrid } from '@/components/PredictionNumberGrid';

type Round = { id: string; status: string; entry_cost: string; max_user_diamonds: string; max_pool: string; fee_bps: number; audience: string; number_min: number; number_max: number; number_options: number; terms_version: string; opens_at: string; closes_at: string; seed_commitment: string; seed_reveal: string | null; draw_counter: number | null; winning_number: number | null; pool: string; entry_count: number; completed_at: string | null };
type Data = { enabled: boolean; serverTime: string; activities: Array<{ id: string; activity_type: string; display_name: string; description: string; enabled: boolean; route: string }>; round: Round | null; recentRound: Round | null; settlement: { gross_pool: string; fee: string; distributable: string; winning_entries: number } | null; terms: { version: string; reference: string; body: string } | null; termsAccepted: boolean; availableDiamonds: string; hasPaidMembership: boolean; unclaimedDiamonds: string };
type Entry = { id: string; round_id: string; number: number; stake: string; created_at: string; prediction_rounds: Round; prediction_allocations: Array<{ id: string; amount: string; claimed_at: string | null }> | { id: string; amount: string; claimed_at: string | null } | null; prediction_refunds: Array<{ amount: string; reason: string }> | { amount: string; reason: string } | null };
const fmt = (n: string | number | undefined) => BigInt(n ?? 0).toLocaleString();
const single = <T,>(value: T | T[] | null | undefined): T | null => Array.isArray(value) ? value[0] ?? null : value ?? null;
async function api(path: string, init: RequestInit = {}) {
  const token = getAccessToken();
  const response = await fetch(path, { ...init, cache: 'no-store', headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.code || 'Request failed');
  return data;
}
function remaining(closesAt: string, serverNow: number) {
  const secs = Math.max(0, Math.ceil((new Date(closesAt).getTime() - serverNow) / 1000));
  return `${Math.floor(secs / 3600)}h ${Math.floor(secs % 3600 / 60)}m ${secs % 60}s`;
}
export function EarnMorePage({ view }: { view: 'landing' | 'game' | 'history' }) {
  const [data, setData] = useState<Data | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [historyPage, setHistoryPage] = useState(0);
  const [historyMore, setHistoryMore] = useState(false);
  const [winners, setWinners] = useState<Array<{ username: string; roundId: string; amount: string; status: string; completedAt: string }>>([]);
  const [winnerPage, setWinnerPage] = useState(0);
  const [winnerMore, setWinnerMore] = useState(false);
  const [numbers, setNumbers] = useState<number[]>([]);
  const [selectedNumber, setSelectedNumber] = useState<number | null>(null);
  const submission = useRef<{ roundId: string; entries: Array<{ number: number; key: string }> } | null>(null);
  const clearSubmission = () => { submission.current = null; window.sessionStorage.removeItem('prediction-pending-entry'); };
  const [accepted, setAccepted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [serverOffset, setServerOffset] = useState(0);
  const [clock, setClock] = useState(Date.now());
  const [verification, setVerification] = useState<string | null>(null);
  const load = useCallback(async () => {
    const result = await api('/api/earn-more') as Data;
    setData(result); setServerOffset(new Date(result.serverTime).getTime() - Date.now());
  }, []);
  const loadHistory = useCallback(async (page = 0) => {
    const result = await api(`/api/earn-more/history?page=${page}`) as { entries: Entry[]; hasMore: boolean };
    setEntries((prior) => page ? [...prior, ...result.entries] : result.entries); setHistoryPage(page); setHistoryMore(result.hasMore);
  }, []);
  const loadWinners = useCallback(async (page = 0) => {
    const result = await api(`/api/earn-more/winners?page=${page}`) as { winners: typeof winners; hasMore: boolean };
    setWinners((prior) => page ? [...prior, ...result.winners] : result.winners); setWinnerPage(page); setWinnerMore(result.hasMore);
  }, []);
  const visibleRoundId = data?.round?.id;
  const visibleRoundStatus = data?.round?.status;
  useEffect(() => {
    void load().catch((e) => setError(e.message));
    void loadHistory().catch(() => {});
    if (view === 'game') void loadWinners().catch(() => {});
    if (view === 'history') return;
    const timer = window.setInterval(() => { void load().catch(() => {}); }, 10_000);
    return () => window.clearInterval(timer);
  }, [load, loadHistory, loadWinners, view]);
  useEffect(() => {
    if (view === 'game' && visibleRoundId) {
      void loadHistory().catch(() => {});
      void loadWinners().catch(() => {});
    }
  }, [visibleRoundId, visibleRoundStatus, loadHistory, loadWinners, view]);
  useEffect(() => { const timer = window.setInterval(() => setClock(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(''); setNotice(''); try { await action(); await Promise.all([load(), loadHistory()]); } catch (e) { setError(e instanceof Error ? e.message : 'Request failed'); } finally { setBusy(false); } };
  if (!data) return <section className="card"><h2>Earn More</h2><p role="status">{error || 'Loading activities…'}</p><button className="btn" onClick={() => void load().catch((e) => setError(e.message))}>Retry</button></section>;
  const r = data.round;
  const now = clock + serverOffset;
  const lifecycle = r ? predictionLifecycle(r, now) : null;
  const accepting = Boolean(data.enabled && r && lifecycle?.canEnter && BigInt(r.pool) + BigInt(r.entry_cost) <= BigInt(r.max_pool));
  const own = entries.filter((e) => e.round_id === r?.id);
  const options = r ? predictionOptions(r) : [];
  const chosenNumber = selectedNumber !== null && options.includes(selectedNumber) ? selectedNumber : options[0];
  const remainingEntries = r ? Math.max(0, Number(BigInt(r.max_user_diamonds) / BigInt(r.entry_cost)) - own.length) : 0;
  const eligible = r?.audience !== 'subscribers' || data.hasPaidMembership;
  const total = r ? BigInt(r.entry_cost) * BigInt(numbers.length) : 0n;
  const feePercent = r ? `${(r.fee_bps / 100).toFixed(2).replace(/\.00$/, '')}%` : '';
  return <div className="earn-page">
    <div className="pagehead"><p className="eyebrow">EARN MORE</p><h2>{view === 'history' ? 'My Predictions' : view === 'game' ? 'Predict Number' : 'Activities'}</h2><p>Use diamonds in activities with published rules and results.</p></div>
    <div className="earn-links"><Link className="btn" href="/earn-more">Activities</Link><Link className="btn" href="/earn-more/predict-number">Predict Number</Link><Link className="btn" href="/earn-more/my-predictions">My Predictions{BigInt(data.unclaimedDiamonds) > 0n ? ` · ${fmt(data.unclaimedDiamonds)} ◆ unclaimed` : ''}</Link></div>
    {error && <div className="notice" role="alert">{error}</div>}{notice && <div className="notice" role="status">{notice}</div>}
    {view === 'landing' && !data.activities.length && <section className="card"><h3>Activities are coming soon</h3><p>Predict Number is not available for entries yet.</p></section>}
    {view === 'landing' && <div className="earn-cards">{data.activities.map((activity) => <article className="card" key={activity.id}><Gamepad2 size={26}/><h3>{activity.display_name}</h3><p>{activity.description}</p><p><b>{!data.enabled ? 'Coming soon' : lifecycle?.title ?? 'No round available'}</b></p><p>{r ? `Pool: ${fmt(r.pool)} / ${fmt(r.max_pool)} ◆` : 'No round has been scheduled yet.'}</p>{r && <p>{lifecycle?.countdownTarget ? `${lifecycle.countdownLabel}: ${remaining(lifecycle.countdownTarget, now)}` : lifecycle?.countdownLabel}</p>}<p>{r?.audience === 'subscribers' && !eligible ? 'Active paid membership required' : 'Eligibility: ' + (eligible ? 'Eligible' : 'Unavailable')}</p><Link className="btn btn-primary" href={activity.route}>View activity</Link></article>)}</div>}
    {view === 'game' && <>
      {!data.enabled && <section className="card"><h3>Predict Number is unavailable</h3><p>The game is not open for entries.</p></section>}
      {r && <section className="card"><div className="earn-round-head"><div><p className="eyebrow">ROUND {r.id.slice(0, 8).toUpperCase()}</p><h3>{lifecycle?.title}</h3></div><span className="status">{lifecycle?.statusLabel}</span></div><p><b>{lifecycle?.countdownLabel}:</b> {lifecycle?.countdownTarget ? remaining(lifecycle.countdownTarget, now) : r.status === 'completed' ? new Date(r.completed_at || r.closes_at).toLocaleString() : '—'}</p><div className="earn-stats"><span><b>{fmt(r.pool)} ◆</b> current pool</span><span><b>{fmt(r.max_pool)} ◆</b> capacity</span><span><b>{fmt(r.entry_cost)} ◆</b> per entry</span><span><b>{feePercent}</b> platform fee</span></div><p>Numbers {r.number_min}–{r.number_max} ({r.number_options} options) · Up to {fmt(r.max_user_diamonds)} ◆ per user · {r.audience === 'subscribers' ? 'Subscribers only' : 'Everyone'} · {r.entry_count} entries</p><p className="help">Round ID: <code>{r.id}</code></p><p className="help">Commitment published before entries: <code>{r.seed_commitment}</code></p>{r.status === 'completed' && <><p>Gross pool {fmt(data.settlement?.gross_pool ?? r.pool)} ◆ · Fee {fmt(data.settlement?.fee ?? '0')} ◆ · Distributable {fmt(data.settlement?.distributable ?? '0')} ◆ · Winning entries {data.settlement?.winning_entries ?? '—'}</p><details><summary>How results are determined / Verify result</summary><p>The committed seed is revealed after closing. SHA-256(seed bytes + round UUID bytes) must match the commitment. SHA-256(seed bytes + UUID bytes + a big-endian counter) produces a 256-bit value. Values outside the largest multiple of the number of choices are rejected; the remainder selects the winning number.</p><p>Seed: <code>{r.seed_reveal}</code> · Counter: {r.draw_counter}</p><button className="btn" onClick={() => void verifyRound(r).then((valid) => setVerification(valid ? 'Result verified' : 'Verification failed'))}>Verify result</button>{verification && <p role="status">{verification}</p>}</details></>}</section>}
      {r && own.length > 0 && <section className="card"><h3>Your entries in this round</h3><p>{own.map((e) => e.number).join(', ')} · {own.length} entries · {fmt((BigInt(r.entry_cost) * BigInt(own.length)).toString())} ◆ entered</p>{r.status === 'completed' && <p>{own.filter((e) => e.number === r.winning_number).length} winning entries · {fmt(own.reduce((sum, e) => sum + BigInt(single(e.prediction_allocations)?.amount ?? 0), 0n).toString())} ◆ allocated</p>}{own.map((e) => { const a = single(e.prediction_allocations), refund = single(e.prediction_refunds); return <p key={e.id}>Number {e.number}: {a ? <>{fmt(a.amount)} ◆ {a.claimed_at ? 'claimed' : <button className="btn btn-primary" disabled={busy} onClick={() => void run(async () => { await api('/api/earn-more/claim', { method: 'POST', body: JSON.stringify({ allocationId: a.id }) }); setNotice('Winnings claimed.'); })}>Claim</button>}</> : refund ? `${fmt(refund.amount)} ◆ refunded` : r.status === 'completed' ? e.number === r.winning_number ? 'Winning entry, 0 whole diamonds allocated' : 'No winnings' : 'Pending'}</p>; })}</section>}
      {data.terms && <details className="card"><summary>Read Predict Number terms · version {data.terms.version}</summary><div className="earn-terms">{data.terms.body.split('\n').map((line) => <p key={line}>{line}</p>)}</div></details>}
      {r?.status === 'completed' && <p className="help">Completed round results are final. Claims for older rounds remain available in My Predictions.</p>}
      {r && !eligible && <section className="card"><h3>Subscribers only</h3><p>You need a currently active paid membership to enter. Results and past claims remain available.</p><Link href="/premium" className="btn btn-primary">View Membership Plans</Link></section>}
      {r && accepting && eligible && !data.termsAccepted && data.terms && <section className="card"><h3>Predict Number terms</h3><p className="help">Accept version {data.terms.version} before your first entry under these terms.</p><div className="earn-terms" tabIndex={0}>{data.terms.body.split('\n').map((line) => <p key={line}>{line}</p>)}</div><label className="earn-checkbox"><input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)}/> I have read and accept the Predict Number terms.</label><button className="btn btn-primary" disabled={!accepted || busy} onClick={() => void run(async () => { await api('/api/earn-more/terms', { method: 'POST', body: JSON.stringify({ version: data.terms?.version, accepted: true }) }); setNotice('Terms accepted.'); })}>Accept & Continue</button></section>}
      {r && accepting && eligible && data.termsAccepted && <section className="card"><h3>Choose your predictions</h3><p>Available balance: {fmt(data.availableDiamonds)} ◆ · {remainingEntries} entries left this round</p>{remainingEntries ? <><PredictionNumberGrid options={options} selected={chosenNumber} onSelect={setSelectedNumber}/><button className="btn" disabled={numbers.length >= remainingEntries || chosenNumber === undefined} onClick={() => { clearSubmission(); setNumbers([...numbers, chosenNumber]); }}>Add {chosenNumber} to predictions</button></> : <p>Personal entry limit reached.</p>}{numbers.length > 0 && <div className="earn-review"><p>Review: {numbers.map((n, i) => <span className="status" key={i}>#{i+1}: {n} <button aria-label={`Remove prediction ${i+1}`} onClick={() => { clearSubmission(); setNumbers(numbers.filter((_, j) => j !== i)); }}>×</button></span>)}</p><p>Total: <b>{fmt(total.toString())} ◆</b> · Fee on completed rounds: {feePercent}. Correct entries share the remaining pool; no-winner rounds refund after the fee.</p>{total > BigInt(data.availableDiamonds) && <p role="alert">Insufficient balance.</p>}{!confirming ? <button className="btn btn-primary" disabled={total > BigInt(data.availableDiamonds) || busy} onClick={() => setConfirming(true)}>Review & Confirm</button> : <div><p>Confirm {numbers.length} irreversible {numbers.length === 1 ? 'entry' : 'entries'} for {fmt(total.toString())} ◆?</p><button className="btn btn-primary" disabled={busy} onClick={() => void run(async () => { const saved = window.sessionStorage.getItem('prediction-pending-entry'); const previous = saved ? JSON.parse(saved) as { roundId: string; entries: Array<{ number: number; key: string }> } : null; const payload = submission.current ?? (previous?.roundId === r.id && previous.entries?.map((e) => e.number).join(',') === numbers.join(',') ? previous : null) ?? { roundId: r.id, entries: numbers.map((number) => ({ number, key: crypto.randomUUID() })) }; submission.current = payload; window.sessionStorage.setItem('prediction-pending-entry', JSON.stringify(payload)); await api('/api/earn-more/entries', { method: 'POST', body: JSON.stringify(payload) }); clearSubmission(); setNumbers([]); setConfirming(false); setNotice('Predictions entered.'); })}>Confirm entries</button> <button className="btn" onClick={() => setConfirming(false)}>Back</button></div>}</div>}</section>}
      <section className="card"><h3>Recent winners <Trophy size={18}/></h3>{winners.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Member</th><th>Round</th><th>Diamonds</th><th>Status</th></tr></thead><tbody>{winners.map((w, i) => <tr key={`${w.roundId}-${i}`}><td>{w.username}</td><td>{w.roundId.slice(0,8)}</td><td>{fmt(w.amount)} ◆</td><td>{w.status}</td></tr>)}</tbody></table></div> : <p>No finalized winners yet.</p>}{winnerMore && <button className="btn" onClick={() => void loadWinners(winnerPage+1)}>Older winners</button>}</section>
    </>}
    {view === 'history' && <section className="card"><h3>Entries and claims</h3>{entries.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Round</th><th>Number</th><th>Entered</th><th>Result</th><th>Diamonds</th><th>Action</th></tr></thead><tbody>{entries.map((e) => { const a = single(e.prediction_allocations), refund = single(e.prediction_refunds), round = e.prediction_rounds; return <tr key={e.id}><td>{e.round_id.slice(0,8)}<small style={{display:'block'}}>{new Date(e.created_at).toLocaleDateString()}</small><small style={{display:'block'}}>Numbers {round?.number_min}–{round?.number_max}</small></td><td>{e.number}</td><td>{fmt(e.stake)} ◆</td><td>{round?.status === 'completed' ? `Won: ${round.winning_number}` : round?.status === 'cancelled' ? 'Cancelled' : round?.status?.replaceAll('_',' ')}</td><td>{a ? `${fmt(a.amount)} ◆ won` : refund ? `${fmt(refund.amount)} ◆ refunded` : round?.status === 'completed' ? e.number === round.winning_number ? 'Winning entry · 0 ◆' : 'No win' : 'Pending'}</td><td>{a && !a.claimed_at ? <button className="btn btn-primary" disabled={busy} onClick={() => void run(async () => { await api('/api/earn-more/claim', { method: 'POST', body: JSON.stringify({ allocationId: a.id }) }); setNotice('Winnings claimed.'); })}>Claim</button> : a?.claimed_at ? 'Claimed' : '—'}{round?.status === 'completed' && <button className="btn" onClick={() => void verifyRound(round).then((valid) => setNotice(`${e.round_id.slice(0,8)}: ${valid ? 'result verified' : 'verification failed'}`))}>Verify result</button>}</td></tr>; })}</tbody></table></div> : <p>No predictions yet.</p>}{historyMore && <button className="btn" onClick={() => void loadHistory(historyPage+1)}>Older predictions</button>}</section>}
    <button className="btn" onClick={() => void Promise.all([load(), loadHistory(), ...(view === 'game' ? [loadWinners()] : [])]).catch((e) => setError(e.message))}><RefreshCw size={15}/> Refresh</button>
  </div>;
}
