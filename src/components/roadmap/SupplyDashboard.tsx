'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { unavailableSupply, type SupplyResponse } from '@/lib/roadmap/supply';
import { unavailableEcosystemStats, type EcosystemStats } from '@/lib/roadmap/ecosystem-stats';
import { fetchPublicSupply, SUPPLY_REFRESH_MS } from '@/lib/roadmap/supply-client';
import styles from '@/app/roadmap/roadmap.module.css';

const cards = [
  ['totalSupply', 'Total Supply', 'All diamonds minted since inception, including permanently burned diamonds.'],
  ['circulatingSupply', 'Circulating Supply', 'Diamonds immediately available for ecosystem use or transfer.'],
  ['totalBurned', 'Total Burned', 'Lifetime diamonds permanently removed through completed, recorded burns.'],
  ['stakedLocked', 'Staked / Locked', 'Diamonds currently reserved or committed and unavailable for immediate spending.'],
] as const;

export function SupplyDashboard() {
  const [data, setData] = useState<SupplyResponse>(unavailableSupply);
  const [loading, setLoading] = useState(true);
  const [ecosystemStats, setEcosystemStats] = useState<EcosystemStats>(unavailableEcosystemStats);
  const [ecosystemLoading, setEcosystemLoading] = useState(true);
  const request = useRef<AbortController | null>(null);
  const lastAttempt = useRef(0);
  const load = useCallback(async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    lastAttempt.current = Date.now();
    setLoading(true);
    setData(unavailableSupply());
    setEcosystemLoading(true);
    try {
      const next = await fetchPublicSupply(controller.signal);
      if (!controller.signal.aborted) setData(next);
      try {
        const response = await fetch('/api/public/roadmap/ecosystem-stats', { cache: 'no-store', signal: controller.signal });
        const stats = await response.json() as EcosystemStats;
        if (!controller.signal.aborted && response.ok && stats.status === 'verified') setEcosystemStats(stats);
        else if (!controller.signal.aborted) setEcosystemStats(unavailableEcosystemStats());
      } catch {
        if (!controller.signal.aborted) setEcosystemStats(unavailableEcosystemStats());
      }
    } catch {
      if (!controller.signal.aborted) {
        console.warn('[roadmap-supply-client]', { code: 'REQUEST_FAILED' });
        setData(unavailableSupply());
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
      if (!controller.signal.aborted) setEcosystemLoading(false);
      if (request.current === controller) request.current = null;
    }
  }, []);

  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout>;
    const refreshIfDue = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastAttempt.current >= SUPPLY_REFRESH_MS) void load();
    };
    const schedule = () => { timer = setTimeout(() => { refreshIfDue(); schedule(); }, SUPPLY_REFRESH_MS); };
    schedule();
    document.addEventListener('visibilitychange', refreshIfDue);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshIfDue);
      request.current?.abort();
      request.current = null;
    };
  }, [load]);

  const verified = !loading && data.status === 'verified';
  const ecosystemVerified = !ecosystemLoading && ecosystemStats.status === 'verified';
  const registeredUsers = ecosystemVerified && ecosystemStats.registeredUsers !== null ? BigInt(ecosystemStats.registeredUsers).toLocaleString() : null;
  const payoutBaseUnits = ecosystemVerified && ecosystemStats.totalPaidUsdcBaseUnits !== null ? BigInt(ecosystemStats.totalPaidUsdcBaseUnits) : null;
  const paidUsdc = payoutBaseUnits === null ? null : `${(payoutBaseUnits / 1_000_000n).toLocaleString()}.${String(payoutBaseUnits % 1_000_000n).padStart(6, '0').replace(/0+$/, '') || '0'}`;
  return <section className={styles.supply} aria-labelledby="supply-title" aria-busy={loading}>
    <span className={styles.eyebrow}>PUBLIC SUPPLY REPORTING</span>
    <h2 id="supply-title">Diamond Supply Transparency</h2>
    <p>Track the current state of the AI EARN diamond economy.</p>
    <dl className={styles.stats}>{cards.map(([key, label, definition]) => {
      const value = verified && data[key] !== null ? BigInt(data[key]!).toLocaleString() : null;
      return <div className={styles.stat} key={key}><dt>{label}</dt><dd>
        <span aria-label={`${label}: ${value ?? (loading ? 'loading' : 'unavailable')}`}>{value ?? '—'}</span>
        <p>{definition}</p></dd></div>;
    })}
      <div className={styles.stat}><dt>Total Registered Users</dt><dd><span aria-label={`Total Registered Users: ${registeredUsers ?? (ecosystemLoading ? 'loading' : 'unavailable')}`}>{registeredUsers ?? '—'}</span></dd><p>Registered AI EARN accounts.</p></div>
      <div className={styles.stat}><dt>Total Verified USDC Paid Out</dt><dd><span aria-label={`Total Verified USDC Paid Out: ${paidUsdc === null ? ecosystemLoading ? 'loading' : 'unavailable' : `${paidUsdc} USDC`}`}>{paidUsdc === null ? '—' : `${paidUsdc} USDC`}</span></dd><p>Cumulative finalized, verified Solana payouts.</p></div>
    </dl>
    <div className={styles.dataNote} role="status" aria-live="polite">{loading ? 'Loading supply statistics…'
      : data.status === 'unreconciled' ? 'Supply statistics are unavailable while accounting reconciliation is reviewed.'
      : data.status === 'unavailable' ? 'Live supply statistics are temporarily unavailable. Please retry.'
      : <>Reconciled snapshot · Last updated <time dateTime={data.dataTimestamp!}>{new Date(data.dataTimestamp!).toLocaleString()}</time>.</>}
    </div>
    <p className={styles.dataNote} role="status" aria-live="polite">{ecosystemLoading ? 'Loading user and payout statistics…'
      : !ecosystemVerified ? 'User and payout statistics are temporarily unavailable.'
      : <>User and payout statistics · Last updated <time dateTime={ecosystemStats.dataTimestamp!}>{new Date(ecosystemStats.dataTimestamp!).toLocaleString()}</time>.</>}</p>
    <noscript><p className={styles.dataNote}>Enable JavaScript to load and refresh live supply statistics.</p></noscript>
    <p className={styles.dataNote}>Total Supply = Lifetime Minted.<br/>Circulating Supply = Total Supply − Total Burned − Staked / Locked.<br/>Snapshots refresh every five minutes while this page is active. Reserved diamonds remain outstanding until a burn is finalized.</p>
    <button className="btn" disabled={loading} onClick={() => void load()}>{loading ? 'Loading…' : verified ? 'Refresh statistics' : 'Retry'}</button>
    <a className="btn" href="/leaderboard?tab=payouts">View Verified Payouts</a>
  </section>;
}
