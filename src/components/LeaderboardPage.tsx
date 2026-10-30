'use client';

import { useCallback, useEffect, useState } from 'react';
import { Trophy, RefreshCw, ExternalLink, Medal } from 'lucide-react';
import { getAccessToken } from '@/lib/supabase/auth';

type Leader = { rank: number; username: string; diamonds: number };
type Payout = { username: string; amountUsdc: string; signature: string; completedAt: string };
type Period = 'all_time' | 'daily' | 'weekly' | 'monthly';
type Mine = { rank: number | null; username: string; lifetimeDiamonds: number };

export function LeaderboardPage() {
  const [tab, setTab] = useState<'earners' | 'payouts'>('earners');
  const [period, setPeriod] = useState<Period>('all_time');
  const [offset, setOffset] = useState(0);
  const [leaders, setLeaders] = useState<Leader[]>([]);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [updated, setUpdated] = useState<Date | null>(null);
  const [mine, setMine] = useState<Mine | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      const [leaderResponse, payoutResponse] = await Promise.all([
        fetch(`/api/leaderboard?period=${period}&limit=25&offset=${offset}`, { cache: 'no-store' }),
        fetch('/api/leaderboard/payouts?limit=20', { cache: 'no-store' }),
      ]);
      if (!leaderResponse.ok || !payoutResponse.ok) throw new Error('Leaderboard data is temporarily unavailable.');
      const [leaderData, payoutData] = await Promise.all([leaderResponse.json(), payoutResponse.json()]);
      setLeaders(leaderData.items ?? []); setPayouts(payoutData.items ?? []); setUpdated(new Date()); setError('');
      const token = getAccessToken();
      if (token) { const response = await fetch('/api/leaderboard/me', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }); if (response.ok) setMine(await response.json()); }
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load leaderboard.'); }
    finally { setLoading(false); }
  }, [period, offset]);
  useEffect(() => { void refresh(); const timer = window.setInterval(() => void refresh(), 30000); return () => window.clearInterval(timer); }, [refresh]);
  return <>
    <div className="pagehead"><h2><Trophy size={23} style={{ verticalAlign: 'middle', color: '#e9ad00' }}/> Leaderboard</h2><p>Top diamond earners and verified USDC payouts.</p></div>
    <section className="card" style={{ marginBottom: 20 }}><div className="section-row" style={{ margin: 0 }}><div><h3 className="section-title">Your ranking</h3><p className="help">{mine ? `@${mine.username} · ${mine.rank ? `Rank #${mine.rank}` : 'Not ranked yet'} · ${mine.lifetimeDiamonds.toLocaleString()} lifetime diamonds` : 'Sign in to view your private lifetime total and rank.'}</p></div>{!mine && <a className="subtle-link" href="/login">Log in <ExternalLink size={14}/></a>}</div></section>
    <div className="tabs"><button className={tab === 'earners' ? 'active' : ''} onClick={() => setTab('earners')}>Top Earners</button><button className={tab === 'payouts' ? 'active' : ''} onClick={() => setTab('payouts')}>Live Payouts</button></div>
    <section className="card" style={{ marginTop: 14 }}>
      <div className="section-row"><h3 className="section-title">{tab === 'earners' ? 'Diamond earnings' : 'Verified payouts'}</h3><div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>{tab === 'earners' && <select aria-label="Leaderboard period" className="input" style={{ width: 140 }} value={period} onChange={e => { setOffset(0); setPeriod(e.target.value as Period); }}><option value="all_time">All time</option><option value="daily">Today (UTC)</option><option value="weekly">This week (UTC)</option><option value="monthly">This month (UTC)</option></select>}<button className="iconbtn" onClick={() => void refresh()} aria-label="Refresh"><RefreshCw size={16}/></button></div></div>
      {error && <div className="notice" role="status">{error}</div>}
      {loading ? <p className="help">Loading verified data…</p> : tab === 'earners' ? leaders.length ? <div className="activity-table"><div className="activity-row activity-head"><span>Rank</span><span>Username</span><span>Lifetime diamonds</span></div>{leaders.map(row => <div className="activity-row" key={row.rank}><span>{row.rank <= 3 ? <Medal size={17} color="#dca900"/> : `#${row.rank}`}</span><b>{row.username}</b><strong>{Number(row.diamonds).toLocaleString()} ◆</strong></div>)}</div> : <div className="notice">No eligible earnings yet.</div> : payouts.length ? <div className="activity-table">{payouts.map(row => <div className="activity-row" key={row.signature}><span>✓ Verified</span><b>{row.username} received {row.amountUsdc} USDC</b><a className="subtle-link" href={`https://explorer.solana.com/tx/${encodeURIComponent(row.signature)}`} target="_blank" rel="noreferrer">{row.signature.slice(0, 5)}…{row.signature.slice(-5)} <ExternalLink size={13}/></a><small>{new Date(row.completedAt).toLocaleString()}</small></div>)}</div> : <div className="notice">No public verified payouts yet.</div>}
      {tab === 'earners' && <div className="actions" style={{ justifyContent: 'space-between' }}><button className="btn" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 25))}>Previous</button><button className="btn" disabled={leaders.length < 25} onClick={() => setOffset(offset + 25)}>Next</button></div>}
      <p className="footer-note">{updated ? `Last updated ${updated.toLocaleTimeString()}` : 'Updates every 30 seconds.'} · Public usernames are masked. Payouts appear only with account holder consent.</p>
    </section>
  </>;
}
