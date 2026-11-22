'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, BookOpen, Gem, Gift, RotateCcw } from 'lucide-react';
import { AccessibleDialog } from '@/components/AccessibleDialog';
import { DiamondLoader } from '@/components/DiamondLoader';
import { diamondFormat, flipApi, FlipApiError } from '@/components/diamond-flip/client';
import { getAuthSession } from '@/lib/supabase/auth';
import { diamondSpinResultCopy } from '@/lib/diamond-spin/result-display';
import styles from './DiamondSpin.module.css';

type Gold = { state: 'pending' | 'active'; expiresAt?: string };
type FractionalReceipt = { playerPendingTenths: number };
type SpinResult = { id: string; requestId: string; grid: number[]; matches: number[]; gross?: string; wager?: string; credit: string; fee: string; kind: string; gold?: Gold; fractional?: FractionalReceipt | null };
type Entitlement = { id: string; kind: 'free' | 'respin'; denomination: string };
type Promotion = { id: string; title: string; description: string; denomination: string; spins: number; remaining: number; claimed: boolean; endsAt: string };
type Snapshot = {
  state: 'active' | 'coming_soon' | 'paused'; enabled: boolean; launchAt?: string; termsAccepted: boolean;
  balance: string; liquidity: string; wagered: string; burned: string; freeSpins: number; respins: number;
  entitlements: Entitlement[]; promotions: Promotion[]; pendingGold: string[]; result: SpinResult | null;
};
type Pending = { action: 'play'; key: string; wager?: string; entitlement?: string };

const symbols = ['', 'Diamond', 'Moon', 'Crown', 'Boost', 'Gold'];
const idleGrid = [1, 2, 3, 4, 5, 3, 4, 5, 1, 2, 5, 1, 2, 3, 4];
const api = '/api/diamond-spin';
const post = <T,>(body: object) => flipApi<T>(api, { method: 'POST', body: JSON.stringify(body) });
const storageKey = () => `diamond-spin-pending:${getAuthSession()?.user.id ?? 'signed-out'}`;
const presets = ['10', '20', '50', '100', '200'];

function winningCells(result: SpinResult | null) {
  const winners = new Set<number>();
  if (!result) return winners;
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 5; col++) {
      const index = row * 5 + col;
      const symbol = result.grid[index];
      const length = result.matches[symbol - 1];
      if (length > 0 && col + length <= 5 &&
        result.grid.slice(index, index + length).every(cell => cell === symbol)) {
        for (let offset = 0; offset < length; offset++) winners.add(index + offset);
      }
    }
  }
  if (result.matches[0] === 3) {
    for (let col = 0; col < 5; col++) {
      if ([col, col + 5, col + 10].every(index => result.grid[index] === 1)) {
        [col, col + 5, col + 10].forEach(index => winners.add(index));
      }
    }
  }
  return winners;
}

function ResultText({ result }: { result: SpinResult }) {
  const outcome = diamondSpinResultCopy(result);
  return <>
    {!outcome.matched && <p className={styles.noMatch}>No match this spin.</p>}
    {outcome.loss && <p className={styles.lossResult}>{outcome.loss}</p>}
    {outcome.matched && <div className={styles.winResult}>
      <strong>{result.matches[0] === 5 ? 'Mega Hit!' : 'Winning Spin!'}</strong>
      {result.gross && <span>Gross reward · {diamondFormat(result.gross)} ◆</span>}
      {result.kind === 'free' || result.kind === 'respin'
        ? <b>Net credited · +{diamondFormat(result.credit)} ◆</b>
        : <b>Reward credited · +{diamondFormat(result.credit)} ◆</b>}
    </div>}
    {!!result.fractional?.playerPendingTenths && <p className="help">Fractional winnings are saved for a future wallet credit.</p>}
    {outcome.showFeeDisclosure && <p className="help">{diamondFormat(result.fee)} ◆ fee burned.</p>}
    {result.matches[1] === 5 && <p>Moon reward · 1 free spin saved.</p>}
    {result.matches[2] === 5 && <p>Crown reward · 5 extra eligible chats available today (UTC).</p>}
    {result.matches[3] === 5 && <p>Boost reward · 2 respins saved.</p>}
    {result.gold?.state === 'active' && <p>Gold reward · Starter active until {new Date(result.gold.expiresAt!).toLocaleString()}.</p>}
    {result.gold?.state === 'pending' && <p>Gold reward · Starter is saved for when a subscription slot opens.</p>}
  </>;
}

export function DiamondSpinPage() {
  const [data, setData] = useState<Snapshot>();
  const [result, setResult] = useState<SpinResult | null>(null);
  const [wager, setWager] = useState('10');
  const [showCustomWager, setShowCustomWager] = useState(false);
  const [busy, setBusy] = useState(false);
  const [motion, setMotion] = useState<'idle' | 'waiting' | 'reveal'>('idle');
  const [pending, setPending] = useState<Pending | null>(null);
  const [rules, setRules] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [liquidityError, setLiquidityError] = useState(false);
  const inFlight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const active = Boolean(data?.enabled && data.state === 'active');
  const blocked = busy || motion !== 'idle' || Boolean(pending);

  const refresh = useCallback(async () => {
    const snapshot = await flipApi<Snapshot>(api);
    setData(snapshot);
    return snapshot;
  }, []);

  useEffect(() => {
    let mounted = true;
    async function load() {
      let previous: Pending | null = null;
      try { previous = JSON.parse(localStorage.getItem(storageKey()) ?? 'null'); } catch { /* Read history on the server. */ }
      if (previous && mounted) setPending(previous);
      const snapshot = await refresh();
      if (!mounted) return;
      if (previous) {
        const known = await flipApi<Snapshot>(`${api}?requestId=${encodeURIComponent(previous.key)}`);
        if (!mounted) return;
        if (known.result) {
          setResult(known.result);
          setPending(null);
          try { localStorage.removeItem(storageKey()); } catch { /* The request ID remains safe to retry. */ }
          return;
        }
      }
      setResult(snapshot.result);
    }
    void load().catch(cause => { if (mounted) setError(cause.message); });
    return () => { mounted = false; clearTimeout(timer.current); };
  }, [refresh]);

  useEffect(() => {
    if (data?.state !== 'coming_soon' || !data.launchAt || !data.enabled) return;
    const delay = Date.parse(data.launchAt) - Date.now();
    const launch = setTimeout(() => void refresh().catch(cause => setError(cause.message)),
      Math.max(1000, Math.min(delay + 1000, 2147483647)));
    return () => clearTimeout(launch);
  }, [data?.state, data?.launchAt, data?.enabled, refresh]);

  async function play(request: Pending) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    setLiquidityError(false);
    setPending(request);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    try { localStorage.setItem(storageKey(), JSON.stringify(request)); } catch { /* Server history is available after refresh. */ }
    if (!reduce) setMotion('waiting');
    try {
      const settled = await post<SpinResult>(request);
      setResult(settled);
      setPending(null);
      try { localStorage.removeItem(storageKey()); } catch { /* Existing IDs remain idempotent. */ }
      if (reduce) setMotion('idle');
      else {
        setMotion('reveal');
        timer.current = setTimeout(() => setMotion('idle'), 950);
      }
      const entitlementsChanged = settled.gold?.state === 'active' || settled.matches[2] === 5;
      window.dispatchEvent(new Event(entitlementsChanged ? 'subscription-entitlements-changed' : 'diamond-wallet-changed'));
      void refresh().catch(cause => setError(cause.message));
    } catch (cause) {
      setMotion('idle');
      if (cause instanceof FlipApiError && cause.requestRejected) {
        setPending(null);
        try { localStorage.removeItem(storageKey()); } catch { /* Retry continues using the saved key. */ }
      }
      const message = cause instanceof Error ? cause.message : 'Spin unavailable';
      if (message === 'Not Enough Liquidity') {
        setLiquidityError(true);
        setError(request.entitlement
          ? 'There is not enough available game liquidity to process your free spin right now. Your free spin has been saved. Please try again later.'
          : 'There is not enough game liquidity for this wager. Try a smaller wager or try again later.');
      } else setError(message);
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  async function manage(action: 'terms' | 'promotion' | 'gold', id?: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    setLiquidityError(false);
    try {
      const response = await post<Gold>({ action, id });
      if (action === 'terms') { setRules(false); setAccepted(false); }
      if (action === 'promotion') setNotice('Free spin reward saved to your account.');
      if (action === 'gold') {
        setNotice(response.state === 'pending' ? 'Starter is saved until a plan slot is available.'
          : `Starter is active until ${new Date(response.expiresAt!).toLocaleString()}.`);
        window.dispatchEvent(new Event('subscription-entitlements-changed'));
      }
      const snapshot = await refresh();
      setResult(snapshot.result);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Request unavailable'); }
    finally { setBusy(false); inFlight.current = false; }
  }

  if (!data) return error ? <section className="card"><Link href="/earn-more">Earn More</Link><p role="alert">{error}</p>
    <button className="btn" onClick={() => void refresh().then(snapshot => { setResult(snapshot.result); setError(''); }).catch(cause => setError(cause.message))}>Retry</button>
  </section> : <DiamondLoader mode="content" message="Loading Diamond Spin"/>;
  const grid = result?.grid ?? idleGrid;
  const winners = winningCells(result);
  const validWager = /^[1-9]\d{0,12}$/.test(wager) && BigInt(wager) <= 1000000000000n && BigInt(wager) % 10n === 0n;
  const affordableWager = validWager && BigInt(wager) <= BigInt(data.balance);
  return <div className={styles.page}>
    <Link className="predict-back" href="/earn-more"><ArrowLeft size={16}/> Earn More</Link>
    <header className={styles.row}>
      <div><h2 className="section-title">Diamond Spin</h2><p>Spin. Match. Win.</p></div>
      <button className="btn" onClick={() => setRules(true)}><BookOpen/> Rewards &amp; Rules</button>
    </header>
    <section className={`card ${styles.stack}`} aria-label="Diamond Spin game">
      <div className={styles.spinLayout}>
        <div className={styles.boardColumn}>
          <div className={styles.balanceRow}>
            <div className={styles.availableBalance}><span>Available Diamonds</span><strong><Gem size={17} aria-hidden="true"/>{diamondFormat(data.balance)}</strong></div>
            <Link className="btn" href="/earn-more/stake">View Stake</Link>
          </div>
          {!active && <p className="notice" role="status">{data.launchAt && data.enabled
            ? `Opens ${new Date(data.launchAt).toLocaleString()}.` : 'Diamond Spin is paused.'}</p>}
          <div className={styles.board} role="group" aria-label={motion === 'idle' ? 'Five reels, read from left to right' : 'Reels spinning'}>
            {Array.from({ length: 5 }, (_, col) => <div className={styles.column} key={col} style={{ '--column': col } as CSSProperties}>
              <div className={`${styles.strip} ${motion === 'waiting' ? styles.waiting : motion === 'reveal' ? styles.reveal : ''}`}>
                {motion !== 'idle' && Array.from({ length: motion === 'waiting' ? 8 : 5 }, (_, row) => {
                  const symbol = 1 + (row + col) % 5;
                  return <div className={styles.tile} key={`decorative-${row}`} aria-hidden="true"><span className={`${styles.symbol} ${styles[symbols[symbol].toLowerCase()]}`}/></div>;
                })}
                {motion !== 'waiting' && [col, col + 5, col + 10].map(index => <div className={styles.tile} key={index}
                  data-winner={motion === 'idle' && winners.has(index) ? true : undefined}>
                  <span className={`${styles.symbol} ${styles[symbols[grid[index]].toLowerCase()]}`} role="img" aria-label={symbols[grid[index]]}/>
                </div>)}
              </div>
            </div>)}
          </div>
          <div className={styles.result} aria-live="polite" aria-atomic="true">
            {motion !== 'idle' ? 'Spinning…' : result ? <ResultText result={result}/> : <p className={styles.noMatch}>Choose a wager to get started.</p>}
          </div>
          {error && <div className="notice" role="alert">{liquidityError && <strong>Not Enough Liquidity</strong>}<p>{error}</p></div>}
          {notice && <p className="notice" role="status">{notice}</p>}
        </div>
        <form className={styles.controls} onSubmit={event => {
          event.preventDefault();
          if (affordableWager && !blocked && active && data.termsAccepted) void play({ action: 'play', key: crypto.randomUUID(), wager });
        }}>
          {pending && <button className="btn" disabled={busy} onClick={() => void play(pending)}><RotateCcw/> Recover previous spin</button>}
          <div className={styles.wagerHeading}><strong>Choose wager</strong><span>{validWager ? `${diamondFormat(wager)} ◆` : 'Custom amount'}</span></div>
          <div className={`${styles.actions} ${styles.wagers}`} aria-label="Suggested wagers">
            {presets.map(amount => <button key={amount} type="button" className="btn" aria-pressed={!showCustomWager && wager === amount}
              disabled={blocked} onClick={() => { setWager(amount); setShowCustomWager(false); }}>{amount} ◆</button>)}
          </div>
          <button className={styles.customToggle} type="button" aria-expanded={showCustomWager} disabled={blocked}
            onClick={() => { if (showCustomWager) { setShowCustomWager(false); if (!presets.includes(wager)) setWager('10'); } else setShowCustomWager(true); }}>
            {showCustomWager ? 'Use a preset wager' : 'Custom amount'}
          </button>
          {showCustomWager && <label className="field">Custom wager in Diamonds
            <input className="input" inputMode="numeric" pattern="[0-9]+" maxLength={13} value={wager} onChange={event => setWager(event.target.value)} disabled={blocked}/>
          </label>}
          {!data.termsAccepted && active
            ? <button className="btn btn-primary" type="button" onClick={() => setRules(true)}>Review rules to play</button>
            : <button className="btn btn-primary" disabled={!active || blocked || !affordableWager}>{affordableWager ? `Spin · ${diamondFormat(wager)} ◆` : 'Enter a valid wager'}</button>}
        </form>
      </div>
    </section>
    <dl className={styles.stats}>
      <div><dt>Game liquidity</dt><dd>{diamondFormat(data.liquidity)} ◆</dd></div>
      <div><dt>Diamonds wagered</dt><dd>{diamondFormat(data.wagered)} ◆</dd></div>
      <div><dt>Diamonds burned</dt><dd>{diamondFormat(data.burned)} ◆</dd></div>
      <div><dt>Free spins</dt><dd>{data.freeSpins}</dd></div>
      <div><dt>Respins</dt><dd>{data.respins}</dd></div>
    </dl>
    {(data.entitlements.length > 0 || data.pendingGold.length > 0) && <section className={`card ${styles.stack}`}>
      <h3 className="section-title">My Rewards</h3>
      {data.entitlements.map(token => <div key={token.id} className={styles.row}>
        <span>{token.kind === 'free' ? 'Free spin' : 'Respin'} · {diamondFormat(token.denomination)} ◆</span>
        <button className="btn btn-primary" disabled={!active || !data.termsAccepted || blocked}
          onClick={() => void play({ action: 'play', key: crypto.randomUUID(), entitlement: token.id })}>{token.kind === 'free' ? 'Use Free Spin' : 'Use Respin'} · {diamondFormat(token.denomination)} ◆</button>
      </div>)}
      {data.pendingGold.map(id => <div key={id} className={styles.row}><span>Starter · 30 days</span>
        <button className="btn" disabled={blocked} onClick={() => void manage('gold', id)}>Activate Starter</button>
      </div>)}
    </section>}
    {data.promotions.map(promo => <section className={`card ${styles.stack}`} key={promo.id}>
      <h3 className="section-title"><Gift size={16} aria-hidden="true"/> {promo.title}</h3>
      <p>{promo.description}</p>
      <p className="help">{promo.spins} free spin(s) worth {diamondFormat(promo.denomination)} ◆ each · {promo.remaining} places open until {new Date(promo.endsAt).toLocaleString()}</p>
      <button className="btn btn-primary" disabled={blocked || promo.claimed || !promo.remaining}
        onClick={() => void manage('promotion', promo.id)}>{promo.claimed ? 'Claimed' : 'Claim Free Spin'}</button>
    </section>)}
    {rules && <AccessibleDialog titleId="spin-rules-title" busy={busy} onClose={() => setRules(false)} className={styles.dialog}>
      <h3 id="spin-rules-title">Rewards &amp; Rules</h3>
      <dl>
        <dt>3 Diamonds</dt><dd>150% total payout</dd><dt>4 Diamonds</dt><dd>200% total payout</dd><dt>5 Diamonds</dt><dd>400% total payout · Mega Hit</dd>
        <dt>5 Moons</dt><dd>1 free spin</dd><dt>5 Crowns</dt><dd>5 additional eligible chats for the current UTC day</dd>
        <dt>5 Boosts</dt><dd>2 respins</dd><dt>5 Gold</dt><dd>30 days of Starter</dd>
      </dl>
      <p>Match adjacent symbols in a row. Three Diamonds can also match down a reel. Each symbol pays once, and Diamonds pay their highest qualifying tier.</p>
      <p>Each independent spin has a 50% chance of no reward, 40% of a regular Diamond result, 9% of a special bonus, and 1% of a rare result. A special or rare result can include another reward. Gold makes up a small part of the rare category.</p>
      <p>Paid spins burn 10% of the wager. Complimentary spins cost no entry fee and burn 10% of gross Diamond winnings. Fractional winnings and fees carry forward separately. Only whole Diamonds reach the wallet or count as burned. Complimentary spins retain their wager value and remain available if liquidity is insufficient.</p>
      <p>Wagers can be lost in full. The game admits spins only when the pools can cover potential losses.</p>
      {!data.termsAccepted && <label className="earn-checkbox"><input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)}/> I accept the Diamond Spin rules.</label>}
      {error && <p role="alert">{error}</p>}
      <div className={styles.actions}><button className="btn" disabled={busy} onClick={() => setRules(false)}>Close</button>
        {!data.termsAccepted && <button className="btn btn-primary" disabled={!accepted || busy} onClick={() => void manage('terms')}>Accept Rules</button>}</div>
    </AccessibleDialog>}
  </div>;
}
