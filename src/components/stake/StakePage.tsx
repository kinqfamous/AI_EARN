'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Coins } from 'lucide-react';
import { AccessibleDialog } from '@/components/AccessibleDialog';
import { DiamondLoader } from '@/components/DiamondLoader';
import { diamondFormat as fmt, flipApi, FlipApiError } from '@/components/diamond-flip/client';
import { WithdrawalTiming } from '@/components/diamond-flip/WithdrawalTiming';
import { getAuthSession } from '@/lib/supabase/auth';
import styles from '@/components/diamond-spin/DiamondSpin.module.css';

type Pool = {
  id: string; title: string; liquidity: string; exposure: string; availableRisk?: string; value: string; principal: string;
  realized: string; unrealized: string; protected: string; feeRemainder: number; autoReinvest: boolean; revision: string | null;
};
type Unstake = { id: string; pool_id: string; amount: string; requested_at: string; eligible_at: string; completed_at: string | null };
type History = { id: number | string; pool_id: string; created_at: string; equity_delta: string; event?: string; game_id?: string; wallet_delta?: string };
type Snapshot = {
  balance: string; depositsEnabled: boolean; pools: Pool[]; unstakes: Unstake[]; history: History[];
  poolHistory: History[]; serverTime: string; games: { id: string; poolId: string | null; general: boolean }[];
  totals: { realized: string; unrealized: string; pending: string };
};
type Action = { key: string; pool: string; action: string; amount?: string; revision?: string; auto?: boolean; unstake?: string };
type GameResult = { id:string; username:string; game:string; completedAt:string; playerDelta:string; amount:string };
type HistoryPage = { records: History[]; nextCursor: string | null; hasMore: boolean };
type GamePage = { records: GameResult[]; nextCursor: string | null; hasMore: boolean };
const api = '/api/stake';
const storageKey = () => `stake-pending:${getAuthSession()?.user.id ?? 'signed-out'}`;
const validAmount = (amount: string) => /^[1-9]\d{0,12}$/.test(amount) && BigInt(amount) <= 1000000000000n;

export function StakePage() {
  const [data, setData] = useState<Snapshot>();
  const [deposit, setDeposit] = useState('');
  const [withdraw, setWithdraw] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState<Action | null>(null);
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [now, setNow] = useState(0);
  const [offset, setOffset] = useState(0);
  const [gamePages, setGamePages] = useState<GamePage[]>([]);
  const [gamePageIndex, setGamePageIndex] = useState(0);
  const [gameLoading, setGameLoading] = useState(false);
  const [gameError, setGameError] = useState('');
  const gameRequest = useRef(false);
  const [stakePages, setStakePages] = useState<HistoryPage[]>([]);
  const [stakePageIndex, setStakePageIndex] = useState(0);
  const [stakeLoading, setStakeLoading] = useState(false);
  const [stakeError, setStakeError] = useState('');
  const stakeRequest = useRef(false);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    const snapshot = await flipApi<Snapshot>(api);
    const local = Date.now();
    setData(snapshot);
    setOffset(Date.parse(snapshot.serverTime) - local);
    setNow(local);
  }, []);
  const loadGamePage = useCallback(async (index: number, force = false) => {
    if (index < 0 || gameRequest.current) return;
    if (!force && gamePages[index]) { setGamePageIndex(index); return; }
    const cursor = gamePages[index - 1]?.nextCursor ?? null;
    if (index > 0 && !cursor) return;
    gameRequest.current = true; setGameLoading(true); setGameError('');
    try {
      const response = await flipApi<{results:GameResult[];nextCursor:string|null;hasMore:boolean}>(`/api/stake/results${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
      setGamePages(current => [...current.slice(0,index), { records: response.results, nextCursor: response.nextCursor, hasMore: response.hasMore }]);
      setGamePageIndex(index);
    } catch (cause) { setGameError(cause instanceof Error ? cause.message : 'Game history unavailable'); }
    finally { gameRequest.current = false; setGameLoading(false); }
  }, [gamePages]);
  const loadStakePage = useCallback(async (index: number, force = false) => {
    if (index < 0 || stakeRequest.current) return;
    if (!force && stakePages[index]) { setStakePageIndex(index); return; }
    const cursor = stakePages[index - 1]?.nextCursor ?? null;
    if (index > 0 && !cursor) return;
    stakeRequest.current = true; setStakeLoading(true); setStakeError('');
    try {
      const response = await flipApi<{records:History[];nextCursor:string|null;hasMore:boolean}>(`/api/stake/history${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
      setStakePages(current => [...current.slice(0,index), response]);
      setStakePageIndex(index);
    } catch (cause) { setStakeError(cause instanceof Error ? cause.message : 'Stake history unavailable'); }
    finally { stakeRequest.current = false; setStakeLoading(false); }
  }, [stakePages]);
  const loadGamePageRef = useRef(loadGamePage);
  const loadStakePageRef = useRef(loadStakePage);
  loadGamePageRef.current = loadGamePage;
  loadStakePageRef.current = loadStakePage;
  // Load the initial page once. Navigation updates the callback without resetting the current page.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void loadGamePageRef.current(0); }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void loadStakePageRef.current(0); }, []);

  useEffect(() => {
    void refresh().catch(cause => setError(cause.message));
    try { setPending(JSON.parse(localStorage.getItem(storageKey()) ?? 'null')); } catch { /* Account history remains available. */ }
    const clock = setInterval(() => setNow(Date.now()), 1000);
    const update = () => {
      void refresh().catch(cause => setError(cause.message));
      setGamePages([]); setGamePageIndex(0); setStakePages([]); setStakePageIndex(0);
      void loadGamePageRef.current(0, true); void loadStakePageRef.current(0, true);
    };
    window.addEventListener('diamond-wallet-changed', update);
    return () => {
      clearInterval(clock);
      window.removeEventListener('diamond-wallet-changed', update);
    };
  }, [refresh]);

  async function send(request: Action) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    setPending(request);
    try { localStorage.setItem(storageKey(), JSON.stringify(request)); } catch { /* Account history remains available. */ }
    try {
      await flipApi(api, { method: 'POST', body: JSON.stringify(request) });
      setPending(null);
      setConfirm(null);
      try { localStorage.removeItem(storageKey()); } catch { /* The old key remains idempotent. */ }
      if (request.action === 'deposit') setDeposit('');
      if (request.action === 'withdraw') setWithdraw('');
      setNotice(request.action === 'withdraw' ? 'Unstake reserved. The 24-hour cooldown has started.' : 'Stake updated.');
      window.dispatchEvent(new Event('diamond-wallet-changed'));
    } catch (cause) {
      if (cause instanceof FlipApiError && cause.requestRejected) {
        setPending(null);
        setConfirm(null);
        try { localStorage.removeItem(storageKey()); } catch { /* Account history remains available. */ }
      }
      setError(cause instanceof Error ? cause.message : 'Stake request unavailable');
    } finally { inFlight.current = false; setBusy(false); }
  }

  if (!data) return error ? <section className="card"><Link href="/earn-more">Earn More</Link><p role="alert">{error}</p>
    <button className="btn" onClick={() => void refresh().then(() => setError('')).catch(cause => setError(cause.message))}>Retry</button>
  </section> : <DiamondLoader mode="content" message="Loading Stake"/>;

  const pool = data.pools.find(item => item.id === 'general');
  const blocked = busy || Boolean(pending);
  const prepare = (action: string, fields: Partial<Action> = {}) => {
    const request = { key: crypto.randomUUID(), pool: 'general', action, ...fields };
    if (action === 'mode' || action === 'finalize') void send(request);
    else setConfirm(request);
  };
  const claimFee = pool ? (BigInt(pool.protected) * 1000n + BigInt(pool.feeRemainder)) / 10000n : 0n;

  return <div className={styles.page}>
    <Link className="predict-back" href="/earn-more"><ArrowLeft size={16}/> Earn More</Link>
    <header className={styles.row}><div><h2 className="section-title">Stake</h2>
      <p>Support game liquidity and share in pool gains and losses.</p></div><strong>{fmt(data.balance)} ◆ available</strong></header>
    <h3 className="section-title">Stake Overview</h3><dl className={styles.stats}>
      <div><dt>Total Stake Liquidity</dt><dd>{pool ? fmt(pool.liquidity) : '0'} ◆</dd></div>
      <div><dt>My Staked Position</dt><dd>{pool ? fmt(pool.principal) : '0'} ◆</dd></div>
      <div><dt>My Current Position Value</dt><dd>{pool ? fmt(pool.value) : '0'} ◆</dd></div>
      <div><dt>Realized PNL</dt><dd>{data.totals.realized} ◆</dd></div>
      <div><dt>Unrealized PNL</dt><dd>{data.totals.unrealized} ◆</dd></div>
    </dl>
    <p className="help">Realized and unrealized PNL are shown separately because the available figures do not establish a verified combined total.</p>
    {error && <p className="notice" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {pending && <button className="btn" disabled={busy} onClick={() => void send(pending)}>Recover previous Stake operation</button>}
    {pool && <>
      <section className={`card ${styles.stack}`}>
        <h3 className="section-title">Manage Stake</h3>
        <p className="help">One shared pool supports Diamond Flip and Diamond Spin. Unstaking has a mandatory 24-hour cooldown.</p>
        <div className="earn-form-grid">
          <form className={styles.stack} onSubmit={event => { event.preventDefault(); if (validAmount(deposit)) prepare('deposit', { amount: deposit, auto: pool.autoReinvest }); }}>
            <label>Stake amount<input className="input" inputMode="numeric" value={deposit} onChange={event => setDeposit(event.target.value)}/></label>
            <button type="button" className="btn" onClick={() => setDeposit(data.balance)}>MAX</button>
            <button className="btn btn-primary" disabled={blocked || !data.depositsEnabled || !validAmount(deposit) || BigInt(deposit) > BigInt(data.balance)}>Stake Diamonds</button>
          </form>
          <form className={styles.stack} onSubmit={event => { event.preventDefault(); if (validAmount(withdraw)) prepare('withdraw', { amount: withdraw }); }}>
            <label>Unstake amount<input className="input" inputMode="numeric" value={withdraw} onChange={event => setWithdraw(event.target.value)}/></label>
            <button type="button" className="btn" onClick={() => setWithdraw(pool.value)}>MAX</button>
            <button className="btn" disabled={blocked || !validAmount(withdraw) || BigInt(withdraw) > BigInt(pool.value)}>Request Unstake</button>
          </form>
        </div>
        {pool.exposure !== '0' && <p className="help">This pool has unsettled game exposure. Deposits, unstake requests, and preference changes may need to be retried after settlement.</p>}
        <label className="earn-checkbox"><input type="checkbox" checked={pool.autoReinvest} disabled={blocked || pool.revision === null}
          onChange={event => prepare('mode', { auto: event.target.checked, revision: pool.revision! })}/> Auto Reinvest</label>
        <button className="btn" disabled={blocked || pool.protected === '0'}
          onClick={() => prepare('claim', { amount: pool.protected, revision: String(pool.feeRemainder) })}>Claim Protected Profits</button>
        <details className={`card ${styles.stack}`}><summary className="section-title">Pool Details</summary><dl className={styles.stats}>
          <div><dt>Pool liquidity</dt><dd>{fmt(pool.liquidity)} ◆</dd></div>
          <div><dt>Remaining principal</dt><dd>{fmt(pool.principal)} ◆</dd></div>
          <div><dt>Protected claimable profits</dt><dd>{fmt(pool.protected)} ◆</dd></div>
          <div><dt>Pending unstakes</dt><dd>{fmt(data.totals.pending)} ◆</dd></div>
          <div><dt>Combined game exposure</dt><dd>{fmt(pool.exposure)} ◆</dd></div>
          <div><dt>Available risk capacity</dt><dd>{fmt(pool.availableRisk ?? '0')} ◆</dd></div>
        </dl></details>
      </section>
      <section className={`card ${styles.stack}`}><h3 className="section-title">Unstakes</h3>
        {!data.unstakes.some(request => request.pool_id === pool.id) && <p className="help">No unstake requests.</p>}
        {data.unstakes.filter(request => request.pool_id === pool.id).map(request => <div className={styles.row} key={request.id}>
          <div><strong>{fmt(request.amount)} ◆</strong>
            <WithdrawalTiming requestedAt={request.requested_at} eligibleAt={request.eligible_at} completed={Boolean(request.completed_at)} now={now + offset}/>
          </div>
          {!request.completed_at && <button className="btn" disabled={blocked || now + offset < Date.parse(request.eligible_at)}
            onClick={() => prepare('finalize', { unstake: request.id })}>Finalize Unstake</button>}
        </div>)}
      </section>
      <section className={`card ${styles.stack}`}><h3 className="section-title">Recent Game Results</h3>
        {!gamePages[gamePageIndex]?.records.length && !gameLoading && !gameError && <p className="help">No completed games have affected this Stake pool.</p>}
        {gamePages[gamePageIndex]?.records.map(result => <div className={styles.row} key={`${result.game}-${result.id}`}><span>{result.username} · {result.game} · {new Date(result.completedAt).toLocaleString()}</span><strong>{BigInt(result.playerDelta) > 0n ? '+' : ''}{fmt(result.playerDelta)} ◆</strong></div>)}
        {gameError && <p className="notice" role="alert">{gameError}</p>}
        <div className={styles.actions} aria-label="Recent Game Results pagination"><button className="btn" disabled={gameLoading || gamePageIndex === 0} onClick={() => void loadGamePage(gamePageIndex - 1)}>Previous</button><span aria-live="polite">Page {gamePageIndex + 1}</span><button className="btn" disabled={gameLoading || !gamePages[gamePageIndex]?.hasMore} onClick={() => void loadGamePage(gamePageIndex + 1)}>Next</button></div>
      </section>
      <section className={`card ${styles.stack}`}><h3 className="section-title">My Stake History</h3>
        {!stakePages[stakePageIndex]?.records.length && !stakeLoading && !stakeError && <p className="help">No personal stake transactions yet.</p>}
        {stakePages[stakePageIndex]?.records.map(entry => <div key={`${entry.pool_id}-${entry.id}-${entry.created_at}`} className={styles.row}>
            <span>{entry.event?.replaceAll('_', ' ') ?? `${entry.game_id?.replaceAll('_', ' ') ?? 'Game'} PNL`} · {new Date(entry.created_at).toLocaleString()}</span>
            <strong>{fmt(entry.event === 'claim' || entry.event === 'finalize_unstake' ? entry.wallet_delta : entry.equity_delta)} ◆</strong>
          </div>)}
        {stakeError && <p className="notice" role="alert">{stakeError}</p>}
        <div className={styles.actions} aria-label="My Stake History pagination"><button className="btn" disabled={stakeLoading || stakePageIndex === 0} onClick={() => void loadStakePage(stakePageIndex - 1)}>Previous</button><span aria-live="polite">Page {stakePageIndex + 1}</span><button className="btn" disabled={stakeLoading || !stakePages[stakePageIndex]?.hasMore} onClick={() => void loadStakePage(stakePageIndex + 1)}>Next</button></div>
      </section>
    </>}
    {confirm && pool && <AccessibleDialog titleId="stake-confirm-title" busy={busy} onClose={() => setConfirm(null)} className={styles.dialog}>
      <h3 id="stake-confirm-title">Confirm {confirm.action === 'deposit' ? 'stake' : confirm.action === 'withdraw' ? 'unstake' : 'profit claim'}</h3>
      <p>{fmt(confirm.amount)} ◆ · {pool.title}</p>
      {confirm.action === 'claim' ? <p>{claimFee.toLocaleString()} ◆ will be burned. You receive {(BigInt(confirm.amount!) - claimFee).toLocaleString()} ◆.</p>
        : <p>Fee 0 ◆. {confirm.action === 'withdraw' ? 'Reserved Diamonds can be finalized after the 24-hour cooldown.' : 'These Diamonds will be exposed to game gains and losses.'}</p>}
      <div className={styles.actions}><button className="btn" disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
        <button className="btn btn-primary" disabled={busy} onClick={() => void send(confirm)}>Confirm</button></div>
    </AccessibleDialog>}
  </div>;
}
