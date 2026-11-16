'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { unavailableSupply, type SupplyResponse } from '@/lib/roadmap/supply';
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
  const request = useRef<AbortController | null>(null);
  const lastAttempt = useRef(0);
  const load = useCallback(async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    lastAttempt.current = Date.now();
    setLoading(true);
    setData(unavailableSupply());
    try {
      const next = await fetchPublicSupply(controller.signal);
      if (!controller.signal.aborted) setData(next);
    } catch {
      if (!controller.signal.aborted) {
        console.warn('[roadmap-supply-client]', { code: 'REQUEST_FAILED' });
        setData(unavailableSupply());
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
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
  return <section className={styles.supply} aria-labelledby="supply-title" aria-busy={loading}>
    <span className={styles.eyebrow}>PUBLIC SUPPLY REPORTING</span>
    <h2 id="supply-title">Diamond Supply Transparency</h2>
    <p>Track the current state of the AI EARN diamond economy.</p>
    <dl className={styles.stats}>{cards.map(([key, label, definition]) => {
      const value = verified && data[key] !== null ? BigInt(data[key]!).toLocaleString() : null;
      return <div className={styles.stat} key={key}><dt>{label}</dt><dd>
        <span aria-label={`${label}: ${value ?? (loading ? 'loading' : 'unavailable')}`}>{value ?? '—'}</span>
        <p>{definition}</p></dd></div>;
    })}</dl>
    <div className={styles.dataNote} role="status" aria-live="polite">{loading ? 'Loading supply statistics…'
      : data.status === 'unreconciled' ? 'Supply statistics are unavailable while accounting reconciliation is reviewed.'
      : data.status === 'unavailable' ? 'Live supply statistics are temporarily unavailable. Please retry.'
      : <>Reconciled snapshot · Last updated <time dateTime={data.dataTimestamp!}>{new Date(data.dataTimestamp!).toLocaleString()}</time>.</>}
    </div>
    <noscript><p className={styles.dataNote}>Enable JavaScript to load and refresh live supply statistics.</p></noscript>
    <p className={styles.dataNote}>Total Supply = Lifetime Minted.<br/>Circulating Supply = Total Supply − Total Burned − Staked / Locked.<br/>Snapshots refresh every five minutes while this page is active. Reserved diamonds remain outstanding until a burn is finalized.</p>
    <button className="btn" disabled={loading} onClick={() => void load()}>{loading ? 'Loading…' : verified ? 'Refresh statistics' : 'Retry'}</button>
  </section>;
}
