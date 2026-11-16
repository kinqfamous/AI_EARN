'use client';

import { useCallback, useEffect, useState } from 'react';
import { DiamondLoader } from '@/components/DiamondLoader';
import { ArrowRight, LockKeyhole, X } from 'lucide-react';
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

  if (!authResolved || withdrawalLoading) return <>
    <div className="pagehead"><h2>Withdraw diamonds</h2><p>Redeem eligible, settled diamonds for native USDC on Solana.</p></div>
    <DiamondLoader mode="content" size="small" message="Loading wallet"/>
  </>;

  const review = () => {
    setError('');
    if (!enabled || !terms || !dashboard) { setError('Withdrawals are unavailable.'); return; }
    if (!parsedAmount || !breakdown) { setError('Enter a valid whole-diamond amount.'); return; }
    if (parsedAmount < terms.minWithdrawalDiamonds) { setError('The amount is below the minimum withdrawal.'); return; }
    if (remaining !== null && parsedAmount > remaining) { setError('The amount exceeds your remaining UTC daily allowance.'); return; }
    if (parsedAmount > BigInt(dashboard.balance.availableDiamonds)) { setError('Insufficient available diamonds.'); return; }
    if (!destination.trim()) { setError('Enter a Solana wallet address.'); return; }
    setReviewing(true);
  };

  const submit = async () => {
    if (!accessToken || !parsedAmount || !breakdown) return;
    setBusy(true); setError(''); setNotice('');
    const key = requestKey ?? crypto.randomUUID();
    setRequestKey(key);
    sessionStorage.setItem('aiearn-withdrawal-pending', JSON.stringify({ key, amount: parsedAmount.toString(), destination: destination.trim() }));
    try {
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
    finally { setBusy(false); window.dispatchEvent(new Event('diamond-wallet-changed')); }
  };

  return <>
    <div className="pagehead"><h2>Withdraw diamonds</h2><p>Click <b>Redeem diamonds</b> to start a withdrawal request. Only eligible, settled diamonds that are available to redeem can be withdrawn for native USDC on Solana.</p><button className="btn btn-primary" type="button" disabled={!enabled} onClick={() => document.getElementById('withdrawal-request-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Redeem diamonds <ArrowRight size={16}/></button></div>
    {!enabled && <div className="notice" role="status" style={{ marginBottom: 18 }}><b>Withdrawals are unavailable.</b> {settings?.withdrawalsUnavailableReason || error || (accessToken ? 'Withdrawal settings are loading or the server is not configured yet.' : 'Sign in to load your withdrawal account.')}</div>}
    <div className="three">
      <div className="mini-card"><small>Available diamonds</small><b>{dashboard ? `${displayDiamonds(dashboard.balance.availableDiamonds)} ◆` : 'Unavailable'}</b></div>
      <div className="mini-card"><small>Reserved diamonds</small><b>{dashboard ? `${displayDiamonds(dashboard.balance.reservedDiamonds)} ◆` : 'Unavailable'}</b></div>
      <div className="mini-card"><small>Total unburned balance</small><b>{dashboard ? `${displayDiamonds(dashboard.balance.totalUnburnedDiamonds)} ◆` : 'Unavailable'}</b></div>
    </div>
    <div className="grid2" style={{ marginTop: 18 }}>
      <section id="withdrawal-request-form" className="card form-card" style={{ maxWidth: 'none' }}>
        <h3 className="section-title">Request a withdrawal</h3>
        <p className="help">Enter a Solana wallet that can already receive native USDC. Exchange deposit addresses may not support this transfer.</p>
        <div className="form" style={{ marginTop: 18 }}>
          <div className="field"><label htmlFor="withdrawal-amount">Diamonds to withdraw</label><input id="withdrawal-amount" className="input" inputMode="numeric" value={amount} onChange={(event) => { setAmount(event.target.value); setRequestKey(null); sessionStorage.removeItem('aiearn-withdrawal-pending'); }} placeholder="Whole diamonds" disabled={!enabled}/></div>
          <div className="field"><label htmlFor="withdrawal-wallet">Destination Solana wallet</label><input id="withdrawal-wallet" className="input" value={destination} onChange={(event) => { setDestination(event.target.value); setRequestKey(null); sessionStorage.removeItem('aiearn-withdrawal-pending'); }} placeholder="Solana USDC wallet address" autoComplete="off" disabled={!enabled}/></div>
          <div className="plan-stat"><span>Conversion rate</span><b>{terms ? `${terms.diamondsPerUsdc.toString()} ◆ = 1 USDC` : 'Unavailable'}</b></div>
          <div className="plan-stat"><span>Minimum withdrawal</span><b>{terms ? `${terms.minWithdrawalDiamonds.toLocaleString()} ◆` : 'Unavailable'}</b></div>
          <div className="plan-stat"><span>Remaining today (UTC)</span><b>{remaining !== null ? `${remaining.toLocaleString()} ◆` : 'Unavailable'}</b></div>
          <div className="plan-stat"><span>Withdrawal fee</span><b>{terms ? `${(terms.feeBps / 100).toFixed(2)}%` : 'Unavailable'}</b></div>
          <div className="plan-stat"><span>Gross USDC</span><b>{breakdown ? formatUsdcBaseUnits(breakdown.grossUsdcBaseUnits) : '—'}</b></div>
          <div className="plan-stat"><span>Fee in USDC</span><b>{breakdown ? formatUsdcBaseUnits(breakdown.feeUsdcBaseUnits) : '—'}</b></div>
          <div className="plan-stat"><span>Net USDC sent</span><b>{breakdown ? formatUsdcBaseUnits(breakdown.netUsdcBaseUnits) : '—'}</b></div>
          {error && <div className="error" role="alert">{error}</div>}
          {notice && <div className="notice" role="status">{notice}</div>}
          <button className="btn btn-primary btn-wide" disabled={!enabled || busy} onClick={review}>Review withdrawal <ArrowRight size={16}/></button>
        </div>
      </section>
      <section className="card">
        <h3 className="section-title">How processing works</h3>
        <p className="help" style={{ lineHeight: 1.8 }}>The full diamond amount is reserved when your request is accepted. An administrator reviews the request before a payout is sent. Diamonds are burned only after the USDC transfer is verified as finalized.</p>
        <div className="notice" style={{ marginTop: 16 }}>{settings ? `Withdrawal requests are normally processed within ${settings.processingNoticeHours} hours of submission. Verification, security reviews, or network issues may cause delays.` : 'Processing times will be shown when the withdrawal service is available.'}</div>
        <div className="notice" style={{ marginTop: 12 }}>{settings ? `A ${(settings.feeBps / 100).toFixed(2)}% withdrawal fee applies. Make sure your Solana wallet address can receive native USDC. Completed blockchain transfers cannot be reversed.` : 'Fee terms will be shown when the withdrawal service is available.'}</div>
        <p className="help" style={{ lineHeight: 1.8, marginTop: 16 }}>If a payout fails or its status is uncertain, the request requires review and your diamonds remain reserved until it is resolved.</p>
        <div className="mini-card" style={{ marginTop: 16 }}><small>Network</small><b style={{ fontSize: 16 }}>Solana mainnet · native USDC</b></div>
      </section>
    </div>
    <div className="section-row"><h3 className="section-title">Withdrawal history</h3></div>
    <div className="tablewrap"><table className="table"><thead><tr><th>Request</th><th>Submitted</th><th>Diamonds</th><th>Gross</th><th>Fee</th><th>Net USDC</th><th>Destination</th><th>Status</th></tr></thead><tbody>
      {dashboard?.history.length ? dashboard.history.map((item) => <tr key={item.id}><td title={item.id}>{item.id.slice(0, 8)}…</td><td>{new Date(item.submittedAt).toLocaleString()}</td><td>{displayDiamonds(item.requestedDiamonds)} ◆</td><td>{formatUsdcBaseUnits(BigInt(item.grossUsdcBaseUnits))}</td><td>{formatUsdcBaseUnits(BigInt(item.feeUsdcBaseUnits))}</td><td>{formatUsdcBaseUnits(BigInt(item.netUsdcBaseUnits))}</td><td title={item.destinationWallet}>{shortAddress(item.destinationWallet)}</td><td><span className="status">{WITHDRAWAL_STATUS_LABEL[item.status] ?? item.status}</span>{item.status === 'completed' && item.verifiedPayoutSignature && <div><a className="subtle-link" href={`https://explorer.solana.com/tx/${encodeURIComponent(item.verifiedPayoutSignature)}`} target="_blank" rel="noopener noreferrer">View transfer</a></div>}</td></tr>) : <tr><td colSpan={8}>No authenticated withdrawal history is available.</td></tr>}
    </tbody></table></div>
    {reviewing && breakdown && parsedAmount && settings && <div className="overlay" role="dialog" aria-modal="true" aria-label="Confirm withdrawal"><div className="dialog">
      <button className="close" onClick={() => setReviewing(false)} aria-label="Close"><X size={18}/></button><h3>Confirm withdrawal</h3>
      <div className="plan-stat"><span>Destination</span><b style={{ overflowWrap: 'anywhere' }}>{destination.trim()}</b></div>
      <div className="plan-stat"><span>Diamonds reserved</span><b>{parsedAmount.toLocaleString()} ◆</b></div>
      <div className="plan-stat"><span>Gross USDC</span><b>{formatUsdcBaseUnits(breakdown.grossUsdcBaseUnits)}</b></div>
      <div className="plan-stat"><span>Fee ({(settings.feeBps / 100).toFixed(2)}%)</span><b>{formatUsdcBaseUnits(breakdown.feeUsdcBaseUnits)}</b></div>
      <div className="plan-stat"><span>Net USDC sent</span><b>{formatUsdcBaseUnits(breakdown.netUsdcBaseUnits)}</b></div>
      <p className="help">Check the full address. Completed USDC transfers cannot be reversed. A failed or rejected request keeps diamonds reserved until an administrator reviews a refund.</p>
      <div className="actions"><button className="btn" onClick={() => setReviewing(false)}>Back</button><button className="btn btn-primary" disabled={busy} onClick={() => void submit()}><LockKeyhole size={16}/> {busy ? 'Submitting…' : 'Confirm and reserve'}</button></div>
    </div></div>}
  </>;
}
