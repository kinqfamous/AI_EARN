'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { DiamondLoader } from '@/components/DiamondLoader';
import Link from 'next/link';
import { AccessibleDialog } from '@/components/AccessibleDialog';
import { ArrowRight, Clock3, Gem, Info, LockKeyhole, X } from 'lucide-react';
import { formatUsdcBaseUnits, parseDiamondAmount } from '@/lib/redemption/pricing';
import { getAccessToken } from '@/lib/supabase/auth';
import {
  calculateWithdrawalBreakdown, remainingDailyAllowance, WITHDRAWAL_STATUS_LABEL,
  type WithdrawalStatus,
} from '@/lib/withdrawals/math';

type Dashboard = {
  settings: {
    withdrawalsEnabled: boolean;
    minWithdrawalDiamonds: string;
    maxDailyWithdrawalDiamonds: string;
    feeBps: number;
    diamondsPerUsdc: string;
    processingNoticeHours: number;
    network: string;
    usdcMint: string;
    withdrawalsUnavailableReason?: string | null;
  };
  balance: { availableDiamonds: string; reservedDiamonds: string; totalUnburnedDiamonds: string };
  submittedTodayDiamonds: string;
  history: Array<{
    id: string; destinationWallet: string; requestedDiamonds: string;
    grossUsdcBaseUnits: string; feeUsdcBaseUnits: string; netUsdcBaseUnits: string;
    status: WithdrawalStatus; submittedAt: string; completedAt: string | null;
    verifiedPayoutSignature: string | null;
  }>;
};

const shortAddress = (value: string) => value.length > 16 ? `${value.slice(0, 7)}…${value.slice(-7)}` : value;
const displayDiamonds = (value: string) => BigInt(value).toLocaleString('en-US');

/** Load browser-stored auth only after mount, so SSR and hydration render identically. */
export function WithdrawalPage() {
  const [accessToken, setAccessToken] = useState<string>();
  const [authResolved, setAuthResolved] = useState(false);
  const [withdrawalLoading, setWithdrawalLoading] = useState(true);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [amount, setAmount] = useState('');
  const [destination, setDestination] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [requestKey, setRequestKey] = useState<string | null>(null);

  useEffect(() => {
    setAccessToken(getAccessToken() ?? undefined);
    setAuthResolved(true);
  }, []);

  useEffect(() => {
    try {
      const pending = sessionStorage.getItem('aiearn-withdrawal-pending');
      if (!pending) return;
      const saved = JSON.parse(pending) as { key?: string; amount?: string; destination?: string };
      if (saved.key && /^[0-9a-f-]{36}$/i.test(saved.key) && typeof saved.amount === 'string' && typeof saved.destination === 'string') {
        setRequestKey(saved.key); setAmount(saved.amount); setDestination(saved.destination);
      }
    } catch { sessionStorage.removeItem('aiearn-withdrawal-pending'); }
  }, []);

  const load = useCallback(async () => {
    if (!accessToken) return;
    const response = await fetch('/api/withdrawals', { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' });
    const result = await response.json().catch(() => ({})) as Dashboard & { code?: string; message?: string };
    if (!response.ok) throw new Error(result.message || (result.code === 'WITHDRAWALS_DATABASE_NOT_CONFIGURED'
      ? 'The server is missing the private Supabase URL or service key.'
      : 'Unable to load your authoritative withdrawal balance.'));
    setDashboard(result);
  }, [accessToken]);
  useEffect(() => {
    let active = true;
    if (!authResolved) return () => { active = false; };
    if (!accessToken) {
      setWithdrawalLoading(false);
      return () => { active = false; };
    }
    setWithdrawalLoading(true);
    setError('');
    void load()
      .catch(() => { if (active) setError('Withdrawal data is temporarily unavailable.'); })
      .finally(() => { if (active) setWithdrawalLoading(false); });
    return () => { active = false; };
  }, [accessToken, authResolved, load]);

  useEffect(() => {
    if (authResolved && !withdrawalLoading && window.location.hash === '#withdrawal-history') {
      document.getElementById('withdrawal-history')?.scrollIntoView();
    }
  }, [authResolved, withdrawalLoading]);

  const settings = dashboard?.settings;
  const parsedAmount = parseDiamondAmount(amount);
  const terms = settings && {
    minWithdrawalDiamonds: BigInt(settings.minWithdrawalDiamonds),
    maxDailyWithdrawalDiamonds: BigInt(settings.maxDailyWithdrawalDiamonds),
    feeBps: settings.feeBps,
    diamondsPerUsdc: BigInt(settings.diamondsPerUsdc),
    processingNoticeHours: settings.processingNoticeHours,
  };
  let breakdown: ReturnType<typeof calculateWithdrawalBreakdown> | null = null;
  if (parsedAmount !== null && terms) {
    try { breakdown = calculateWithdrawalBreakdown(parsedAmount, terms); }
    catch { /* The server gives the final validation error. */ }
  }
  const remaining = dashboard && terms ? remainingDailyAllowance(terms.maxDailyWithdrawalDiamonds, BigInt(dashboard.submittedTodayDiamonds)) : null;
  const enabled = Boolean(accessToken && settings?.withdrawalsEnabled && dashboard);
  const available = dashboard ? BigInt(dashboard.balance.availableDiamonds) : null;
  const maximum = available !== null && remaining !== null ? (available < remaining ? available : remaining) : null;
  const balanceBelowMinimum = available !== null && terms !== undefined && available < terms.minWithdrawalDiamonds;
  const allowanceBelowMinimum = remaining !== null && terms !== undefined && remaining < terms.minWithdrawalDiamonds;
  const belowMinimum = balanceBelowMinimum || allowanceBelowMinimum;
  const feePercent = terms ? `${Number((terms.feeBps / 100).toFixed(2))}%` : '—';
  const processingNotice = settings ? `Requests are normally processed within ${settings.processingNoticeHours} hours. Verification may cause delays.` : '';
  const updateAmount = (value: string) => {
    setAmount(value);
    setError('');
    if (value.trim() !== amount.trim()) {
      setRequestKey(null);
      sessionStorage.removeItem('aiearn-withdrawal-pending');
    }
  };

  if (!authResolved || withdrawalLoading) return <>
    <p className="help">Redeem your available Diamonds for Solana USDC.</p>
    <DiamondLoader mode="content" size="small" message="Loading wallet"/>
  </>;

  const review = () => {
    setError('');
    if (!enabled || !terms || !dashboard) { setError('Withdrawals are unavailable.'); return; }
    if (!parsedAmount || !breakdown) { setError('Enter a valid whole-diamond amount.'); return; }
    if (parsedAmount < terms.minWithdrawalDiamonds) { setError('The amount is below the minimum withdrawal.'); return; }
    if (remaining !== null && parsedAmount > remaining) { setError('The amount exceeds your remaining UTC daily allowance.'); return; }
    if (parsedAmount > BigInt(dashboard.balance.availableDiamonds)) { setError('Insufficient available diamonds.'); return; }
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(destination.trim())) { setError('Enter a valid Solana wallet address.'); return; }
    setReviewing(true);
  };

  const submit = async () => {
    if (submitting.current || !accessToken || !parsedAmount || !breakdown) return;
    submitting.current = true;
    setBusy(true); setError(''); setNotice('');
    const key = requestKey ?? crypto.randomUUID();
    setRequestKey(key);
    try {
      sessionStorage.setItem('aiearn-withdrawal-pending', JSON.stringify({ key, amount: parsedAmount.toString(), destination: destination.trim() }));
      const response = await fetch('/api/withdrawals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ amount: parsedAmount.toString(), destinationWallet: destination.trim(), idempotencyKey: key }),
      });
      const result = await response.json() as { id?: string; code?: string; message?: string };
      if (!response.ok) throw new Error(result.message || ({
        DAILY_LIMIT: 'Your UTC daily withdrawal allowance is exhausted.',
        INSUFFICIENT_BALANCE: 'Insufficient available diamonds.',
        BELOW_MINIMUM: 'The amount is below the minimum withdrawal.',
        INVALID_DESTINATION: 'This Solana destination cannot receive native USDC.',
      } as Record<string, string>)[result.code ?? ''] || 'Withdrawal request could not be accepted.');
      setReviewing(false); setAmount(''); setDestination(''); setRequestKey(null);
      sessionStorage.removeItem('aiearn-withdrawal-pending');
      setNotice(`Withdrawal ${result.id ?? ''} is pending review. Your diamonds are reserved.`);
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Withdrawal request failed.'); }
    finally { submitting.current = false; setBusy(false); window.dispatchEvent(new Event('diamond-wallet-changed')); }
  };

  const summary = (confirming = false) => <section className={confirming ? 'withdrawal-summary' : 'card withdrawal-summary'} aria-label="Withdrawal summary">
    {!confirming && <h3 className="section-title">Withdrawal summary</h3>}
    <dl>
      <div><dt>Diamonds to burn</dt><dd>{parsedAmount && breakdown ? `${parsedAmount.toLocaleString()} ◆` : '—'}</dd></div>
      <div><dt>Withdrawal fee ({feePercent})</dt><dd>{breakdown ? `−$${formatUsdcBaseUnits(breakdown.feeUsdcBaseUnits)}` : '—'}</dd></div>
      <div className="withdrawal-net"><dt>You will receive<small>Solana USDC</small></dt><dd className="account-accent">{breakdown ? `${formatUsdcBaseUnits(breakdown.netUsdcBaseUnits)} USDC` : '—'}</dd></div>
    </dl>
  </section>;

  return <div className="account-page withdrawal-page">
    <div className="account-row"><p>Redeem your available Diamonds for Solana USDC.</p><Gem className="account-accent" size={21} aria-hidden="true"/></div>
    {!enabled && <div className="notice" role="status"><b>Withdrawals are unavailable.</b> {settings?.withdrawalsUnavailableReason || error || (accessToken ? 'Withdrawal settings are loading or the server is not configured yet.' : 'Sign in to load your withdrawal account.')}</div>}
    <dl className="card withdrawal-balance">
      <div><dt>Available Diamonds</dt><dd className="account-value">{available !== null ? `${available.toLocaleString()} ◆` : '—'}</dd></div>
      <div className="account-stat-divider account-row"><dt>Reserved Diamonds</dt><dd>{dashboard ? `${displayDiamonds(dashboard.balance.reservedDiamonds)} ◆` : '—'}</dd></div>
    </dl>
    <form className="withdrawal-form form" aria-labelledby="withdrawal-form-title" onSubmit={event => { event.preventDefault(); review(); }}>
      <h2 id="withdrawal-form-title" className="section-title">Request withdrawal</h2>
      <div className="field">
        <label htmlFor="withdrawal-amount">Diamonds to withdraw</label>
        <div className="withdrawal-amount">
          <input id="withdrawal-amount" className="input" inputMode="numeric" value={amount} onChange={event => updateAmount(event.target.value)} placeholder="Whole Diamonds" disabled={!enabled || busy} aria-describedby="withdrawal-limits"/>
          <button className="btn" type="button" onClick={() => { if (maximum !== null) updateAmount(maximum.toString()); }} disabled={!enabled || busy || maximum === null || belowMinimum}>MAX</button>
        </div>
        <small id="withdrawal-limits" className="help">Minimum {terms ? `${terms.minWithdrawalDiamonds.toLocaleString()} ◆` : '—'} · Daily remaining (UTC) {remaining !== null ? `${remaining.toLocaleString()} ◆` : '—'}</small>
        {enabled && belowMinimum && <small className="help" role="status">{balanceBelowMinimum ? 'Your available balance is below the minimum withdrawal.' : 'Your remaining daily allowance is below the minimum withdrawal.'}</small>}
      </div>
      <div className="field">
        <label htmlFor="withdrawal-wallet">Destination Solana wallet</label>
        <input id="withdrawal-wallet" className="input" value={destination} onChange={event => { setDestination(event.target.value); setError(''); setRequestKey(null); sessionStorage.removeItem('aiearn-withdrawal-pending'); }} placeholder="Enter Solana wallet address" autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={!enabled || busy} aria-describedby="withdrawal-wallet-help"/>
        <small id="withdrawal-wallet-help" className="help">Use a wallet that can receive native USDC on Solana.</small>
      </div>
      {summary()}
      <p className="account-inline help withdrawal-processing"><Info size={15} className="account-accent" aria-hidden="true"/><span>The full amount is reserved on acceptance and burned after the payout is finalized and verified. {processingNotice}</span></p>
      {error && enabled && !reviewing && <div className="error" role="alert">{error}</div>}
      {notice && <div className="notice" role="status">{notice}</div>}
      <button className="btn btn-primary btn-wide" type="submit" disabled={!enabled || busy || belowMinimum}>Review withdrawal <ArrowRight size={16} aria-hidden="true"/></button>
    </form>
    <Link href="#withdrawal-history" className="subtle-link withdrawal-history-link"><Clock3 size={15} aria-hidden="true"/> View withdrawal history</Link>
    <h2 id="withdrawal-history" className="section-title">Withdrawal history</h2>
    <div className="tablewrap"><table className="table"><thead><tr><th>Request</th><th>Submitted</th><th>Diamonds</th><th>Gross</th><th>Fee</th><th>Net USDC</th><th>Destination</th><th>Status</th></tr></thead><tbody>
      {dashboard?.history.length ? dashboard.history.map((item) => <tr key={item.id}><td title={item.id}>{item.id.slice(0, 8)}…</td><td>{new Date(item.submittedAt).toLocaleString()}</td><td>{displayDiamonds(item.requestedDiamonds)} ◆</td><td>{formatUsdcBaseUnits(BigInt(item.grossUsdcBaseUnits))}</td><td>{formatUsdcBaseUnits(BigInt(item.feeUsdcBaseUnits))}</td><td>{formatUsdcBaseUnits(BigInt(item.netUsdcBaseUnits))}</td><td title={item.destinationWallet}>{shortAddress(item.destinationWallet)}</td><td><span className="status">{item.status === 'completed' && !(item.completedAt && item.verifiedPayoutSignature) ? 'Verification unavailable' : WITHDRAWAL_STATUS_LABEL[item.status] ?? item.status}</span>{item.status === 'completed' && item.completedAt && item.verifiedPayoutSignature && <div><a className="subtle-link" href={`https://explorer.solana.com/tx/${encodeURIComponent(item.verifiedPayoutSignature)}`} target="_blank" rel="noopener noreferrer">View transfer</a></div>}</td></tr>) : <tr><td colSpan={8}>No authenticated withdrawal history is available.</td></tr>}
    </tbody></table></div>
    {reviewing && breakdown && parsedAmount && settings && <AccessibleDialog busy={busy} titleId="withdrawal-review-title" descriptionId="withdrawal-review-description" onClose={() => setReviewing(false)} className="withdrawal-dialog">
      <button className="close" disabled={busy} onClick={() => setReviewing(false)} aria-label="Close"><X size={18}/></button>
      <h3 id="withdrawal-review-title">Confirm withdrawal</h3>
      <p className="withdrawal-destination"><strong>Destination Solana wallet</strong><span>{destination.trim()}</span></p>
      {summary(true)}
      <p id="withdrawal-review-description" className="help">Check the full address. Completed USDC transfers cannot be reversed. {processingNotice} Failed or rejected requests keep Diamonds reserved until an administrator reviews a refund.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions"><button className="btn" disabled={busy} onClick={() => setReviewing(false)}>Back</button><button className="btn btn-primary" disabled={busy} onClick={() => void submit()}><LockKeyhole size={16}/> {busy ? 'Submitting…' : 'Confirm and reserve'}</button></div>
    </AccessibleDialog>}
  </div>;
}
