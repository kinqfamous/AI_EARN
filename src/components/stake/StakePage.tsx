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
  id: string; title: string; liquidity: string; exposure: string; value: string; principal: string;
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
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    const snapshot = await flipApi<Snapshot>(api);
    const local = Date.now();
    setData(snapshot);
    setOffset(Date.parse(snapshot.serverTime) - local);
    setNow(local);
  }, []);
  useEffect(() => {
    void refresh().catch(cause => setError(cause.message));
    try { setPending(JSON.parse(localStorage.getItem(storageKey()) ?? 'null')); } catch { /* Account history remains available. */ }
    const clock = setInterval(() => setNow(Date.now()), 1000);
    const update = () => { void refresh().catch(cause => setError(cause.message)); };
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
    <dl className={styles.stats}>
      <div><dt>Total Stake liquidity</dt><dd>{pool ? fmt(pool.liquidity) : '0'} ◆</dd></div>
      <div><dt>My staked position</dt><dd>{pool ? fmt(pool.value) : '0'} ◆</dd></div>
      <div><dt>My current position value</dt><dd>{pool ? fmt(pool.value) : '0'} ◆</dd></div>
      <div><dt>Realized PNL</dt><dd>{data.totals.realized} ◆</dd></div>
      <div><dt>Unrealized PNL</dt><dd>{data.totals.unrealized} ◆</dd></div>
      <div><dt>Protected claimable profits</dt><dd>{pool ? fmt(pool.protected) : '0'} ◆</dd></div>
      <div><dt>Pending unstakes</dt><dd>{data.totals.pending} ◆</dd></div>
      <div><dt>Combined game exposure</dt><dd>{pool ? fmt(pool.exposure) : '0'} ◆</dd></div>
      <div><dt>Available risk capacity</dt><dd>{pool ? fmt(String(Math.max(0, Math.floor(Number(pool.liquidity) / 2 - Number(pool.exposure))))) : '0'} ◆</dd></div>
    </dl>
    <div className={styles.actions} role="group" aria-label="Universal Stake pool"><span className="btn btn-primary"><Coins/> Stake</span></div>
    <p className="help">Pool value can decline when players win. Unstaking has a 24-hour cooldown. Stake, unstake, and auto-reinvestment have no fees. Claiming protected profits burns 10%, with fractions carried forward.</p>
    {error && <p className="notice" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {pending && <button className="btn" disabled={busy} onClick={() => void send(pending)}>Recover previous Stake operation</button>}
    {pool && <>
      <section className={`card ${styles.stack}`}>
        <h3 className="section-title">{pool.title}</h3>
        <p className="help">One shared pool supports Diamond Flip and Diamond Spin. Predict Number remains independent of Stake.</p>
        <dl className={styles.stats}>
          <div><dt>Pool liquidity</dt><dd>{fmt(pool.liquidity)} ◆</dd></div>
          <div><dt>Current position</dt><dd>{fmt(pool.value)} ◆</dd></div>
          <div><dt>Remaining principal</dt><dd>{pool.principal} ◆</dd></div>
          <div><dt>Realized PNL</dt><dd>{pool.realized} ◆</dd></div>
          <div><dt>Unrealized PNL</dt><dd>{pool.unrealized} ◆</dd></div>
          <div><dt>Claimable profits</dt><dd>{fmt(pool.protected)} ◆</dd></div>
        </dl>
        <div className="earn-form-grid">
          <form className={styles.stack} onSubmit={event => { event.preventDefault(); if (validAmount(deposit)) prepare('deposit', { amount: deposit, auto: pool.autoReinvest }); }}>
            <label>Stake amount<input className="input" inputMode="numeric" value={deposit} onChange={event => setDeposit(event.target.value)}/></label>
            <button className="btn btn-primary" disabled={blocked || !data.depositsEnabled || !validAmount(deposit) || BigInt(deposit) > BigInt(data.balance)}>Stake Diamonds</button>
          </form>
          <form className={styles.stack} onSubmit={event => { event.preventDefault(); if (validAmount(withdraw)) prepare('withdraw', { amount: withdraw }); }}>
            <label>Unstake amount<input className="input" inputMode="numeric" value={withdraw} onChange={event => setWithdraw(event.target.value)}/></label>
            <button className="btn" disabled={blocked || !validAmount(withdraw) || BigInt(withdraw) > BigInt(pool.value)}>Request Unstake</button>
          </form>
        </div>
        {pool.exposure !== '0' && <p className="help">This pool has unsettled game exposure. Deposits, unstake requests, and preference changes may need to be retried after settlement.</p>}
        <label className="earn-checkbox"><input type="checkbox" checked={pool.autoReinvest} disabled={blocked || pool.revision === null}
          onChange={event => prepare('mode', { auto: event.target.checked, revision: pool.revision! })}/> Auto Reinvest</label>
        <button className="btn" disabled={blocked || pool.protected === '0'}
          onClick={() => prepare('claim', { amount: pool.protected, revision: String(pool.feeRemainder) })}>Claim Protected Profits</button>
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
      <section className={`card ${styles.stack}`}><h3 className="section-title">Stake history</h3>
        {[...data.history, ...data.poolHistory].length === 0 && <p className="help">No activity yet.</p>}
        {[...data.history, ...data.poolHistory]
          .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).map(entry => <div key={`${entry.pool_id}-${entry.id}-${entry.created_at}`} className={styles.row}>
            <span>{entry.event?.replaceAll('_', ' ') ?? `${entry.game_id?.replaceAll('_', ' ') ?? 'Game'} PNL`} · {new Date(entry.created_at).toLocaleString()}</span>
            <strong>{fmt(entry.event === 'claim' || entry.event === 'finalize_unstake' ? entry.wallet_delta : entry.equity_delta)} ◆</strong>
          </div>)}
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
