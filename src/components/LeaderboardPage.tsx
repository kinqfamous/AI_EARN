'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Trophy, RefreshCw, ExternalLink, Medal } from 'lucide-react';
import { estimateDiamondUsdc } from '@/lib/redemption/estimate';
import { getAccessToken } from '@/lib/supabase/auth';

type Leader = { rank: number; username: string; diamonds: string | number };
type Payout = { username: string; amountUsdc: string; signature: string; completedAt: string };
type PayoutTotals = { totalPaidUsdcBaseUnits: string; payoutCount: string };
type DiamondTotals = { totalDiamondsMinted: string; totalDiamondsBurned: string };
type Period = 'all_time' | 'daily' | 'weekly' | 'monthly';
type Mine = { rank: number | null; username: string; lifetimeDiamonds: number };
const LEADERBOARD_PAGE_SIZE = 20;

function formatDiamonds(value: string | number) {
  const text = String(value ?? '0');
  if (/^\d+$/.test(text)) return BigInt(text).toLocaleString();
  const number = Number(text);
  return Number.isFinite(number) ? number.toLocaleString() : '0';
}

function formatUsdcBaseUnits(value: string) {
  if (!/^\d+$/.test(value)) return '$0.00';
  const amount = BigInt(value);
  return `$${(amount / 1_000_000n).toLocaleString()}.${String((amount % 1_000_000n) / 10_000n).padStart(2, '0')}`;
}

export function LeaderboardPage({ diamondsPerUsdc }: { diamondsPerUsdc: number | null }) {
  const [tab, setTab] = useState<'earners' | 'payouts'>('earners');
  const [period, setPeriod] = useState<Period>('all_time');
  const [offset, setOffset] = useState(0);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [leaders, setLeaders] = useState<Leader[]>([]);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [payoutTotals, setPayoutTotals] = useState<PayoutTotals | null>(null);
  const [diamondTotals, setDiamondTotals] = useState<DiamondTotals | null>(null);
  const [totalsLoading, setTotalsLoading] = useState(true);
  const [totalsError, setTotalsError] = useState('');
  const [updated, setUpdated] = useState<Date | null>(null);
  const [mine, setMine] = useState<Mine | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('tab') === 'payouts') setTab('payouts');
  }, []);
  const refresh = useCallback(async () => {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    let retryingPreviousPage = false;
    try {
      const payoutResponse = await fetch('/api/leaderboard/payouts?limit=20', { cache: 'no-store', signal: controller.signal });
      const payoutData = await payoutResponse.json();
      if (controller.signal.aborted) return;
      if (!payoutResponse.ok || !Array.isArray(payoutData.items)) throw new Error('Verified payouts are temporarily unavailable.');
      setPayouts(payoutData.items);
      setPayoutTotals(payoutData.totals ?? null);
      setDiamondTotals(payoutData.diamondTotals ?? null);
      setTotalsError(payoutData.totals && payoutData.diamondTotals ? '' : 'Global lifetime totals are temporarily unavailable.');
      if (tab === 'earners') {
        const response = await fetch(`/api/leaderboard?period=${period}&limit=${LEADERBOARD_PAGE_SIZE}&offset=${offset}`, { cache: 'no-store', signal: controller.signal });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok || !Array.isArray(data.items)) throw new Error('Diamond earnings are temporarily unavailable.');
        if (data.items.length === 0 && offset > 0) {
          retryingPreviousPage = true;
          setLoading(true);
          setOffset(current => Math.max(0, current - LEADERBOARD_PAGE_SIZE));
          return;
        }
        setLeaders(data.items);
        setHasNextPage(data.hasMore === true);
      }
      setUpdated(new Date()); setError('');
      const token = getAccessToken();
      if (token) { const response = await fetch('/api/leaderboard/me', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: controller.signal }); if (response.ok) { const data = await response.json(); if (!controller.signal.aborted) setMine(data); } }
      else setMine(null);
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load leaderboard.'); }
    finally { if (activeRequest.current === controller && !controller.signal.aborted && !retryingPreviousPage) { setLoading(false); setTotalsLoading(false); } }
  }, [period, offset, tab]);
  useEffect(() => {
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    refreshWhenVisible();
    const timer = window.setInterval(refreshWhenVisible, 30000);
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      activeRequest.current?.abort();
    };
  }, [refresh]);
  const mintedEstimate = diamondTotals && estimateDiamondUsdc(diamondTotals.totalDiamondsMinted, diamondsPerUsdc);
  const burnedEstimate = diamondTotals && estimateDiamondUsdc(diamondTotals.totalDiamondsBurned, diamondsPerUsdc);
  return <div className="account-page leaderboard-overview">
    <div className="account-row"><p>Top Diamond earners and verified USDC payouts.</p><Trophy className="account-accent" size={22} aria-hidden="true"/></div>
    <section className="card">
      <h2 className="section-title">Your ranking</h2>
      {mine ? <div className="leaderboard-personal-rank">
        <strong className="account-accent">{mine.rank ? `#${mine.rank}` : '—'}</strong>
        <div><b>@{mine.username}</b><p className="help">{mine.lifetimeDiamonds.toLocaleString()} lifetime Diamonds{!mine.rank && ' · Unranked'}</p></div>
      </div> : <p className="help">{loading ? 'Loading your rank…' : 'Your rank is temporarily unavailable.'}</p>}
    </section>
    <section className="card payout-totals" aria-labelledby="platform-statistics-heading">
      <h2 className="section-title" id="platform-statistics-heading">Platform statistics</h2>
      <div><small>Total verified USDC paid out</small><b>{totalsLoading && !payoutTotals ? 'Loading…' : payoutTotals ? formatUsdcBaseUnits(payoutTotals.totalPaidUsdcBaseUnits) : '—'}</b></div>
      <div><small>Verified payouts</small><b>{totalsLoading && !payoutTotals ? 'Loading…' : payoutTotals ? BigInt(payoutTotals.payoutCount).toLocaleString() : '—'}</b></div>
      <div><small>Total diamonds minted</small><b>{totalsLoading && !diamondTotals ? 'Loading…' : diamondTotals ? `${formatDiamonds(diamondTotals.totalDiamondsMinted)} ◆` : '—'}</b>{mintedEstimate && <small className="leaderboard-estimate">Estimate {mintedEstimate}</small>}</div>
      <div><small>Total diamonds burned</small><b>{totalsLoading && !diamondTotals ? 'Loading…' : diamondTotals ? `${formatDiamonds(diamondTotals.totalDiamondsBurned)} ◆` : '—'}</b>{burnedEstimate && <small className="leaderboard-estimate">Estimate {burnedEstimate}</small>}</div>
      {totalsError && <p className="help" role="status" style={{ gridColumn: '1 / -1', margin: 0 }}>{totalsError}</p>}
    </section>
    <div className="account-pair account-filters" role="group" aria-label="Leaderboard views"><button className="btn" aria-pressed={tab === 'earners'} onClick={() => { if (tab !== 'earners') { setLoading(true); setTab('earners'); } }}>Top Earners</button><button className="btn" aria-pressed={tab === 'payouts'} onClick={() => { if (tab !== 'payouts') { setLoading(true); setTab('payouts'); } }}>Live Payouts</button></div>
    <section className="card leaderboard-results">
      <div className="section-row"><h3 className="section-title">{tab === 'earners' ? 'Diamond earnings' : 'Verified payouts'}</h3><div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>{tab === 'earners' && <select aria-label="Leaderboard period" className="input" style={{ width: 140 }} value={period} onChange={e => { setLoading(true); setOffset(0); setPeriod(e.target.value as Period); }}><option value="all_time">All time</option><option value="daily">Today (UTC)</option><option value="weekly">This week (UTC)</option><option value="monthly">This month (UTC)</option></select>}<button className="iconbtn" onClick={() => { setLoading(true); void refresh(); }} aria-label="Refresh"><RefreshCw size={16}/></button></div></div>
      {error && <div className="notice" role="status">{error}</div>}
      {loading ? <p className="help">Loading {tab === 'earners' ? 'diamond earnings' : 'verified payouts'}…</p> : tab === 'earners' ? leaders.length ? <div className="tablewrap leaderboard-tablewrap"><table className="table leaderboard-table"><thead><tr><th scope="col">Rank</th><th scope="col">Username</th><th scope="col">{period === 'all_time' ? 'Lifetime diamonds' : 'Diamonds earned'}</th></tr></thead><tbody>{leaders.map(row => <tr key={row.rank}><td><span className="leaderboard-rank">{row.rank <= 3 && <Medal size={17} color="#dca900"/>}<b>#{row.rank}</b></span></td><td>{row.username || 'Anonymous'}</td><td className="leaderboard-diamonds">{formatDiamonds(row.diamonds)} ◆</td></tr>)}</tbody></table></div> : <div className="notice">No eligible earnings yet.</div> : payouts.length ? <div className="leaderboard-payouts">{payouts.map(row => <article className="leaderboard-payout" key={row.signature}><div><span className="status success">Verified payout</span><b>{row.username} received {row.amountUsdc} USDC</b><small>{new Date(row.completedAt).toLocaleString()}</small></div><a className="subtle-link" href={`https://explorer.solana.com/tx/${encodeURIComponent(row.signature)}`} target="_blank" rel="noreferrer">View transaction <ExternalLink size={13}/></a></article>)}</div> : <div className="notice">No public verified payouts yet.</div>}
      {tab === 'earners' && <div className="actions" style={{ justifyContent: 'space-between' }}><button type="button" className="btn" disabled={loading || offset === 0} onClick={() => { setLoading(true); setOffset(current => Math.max(0, current - LEADERBOARD_PAGE_SIZE)); }}>Previous</button><button type="button" className="btn" disabled={loading || !hasNextPage} onClick={() => { setLoading(true); setOffset(current => current + LEADERBOARD_PAGE_SIZE); }}>Next</button></div>}
      <p className="footer-note">{updated ? `Last updated ${updated.toLocaleTimeString()}` : 'Updates every 30 seconds.'} · Public usernames are masked. Payouts appear only with account holder consent.</p>
    </section>
  </div>;
}
