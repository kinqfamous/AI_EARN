'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatUsdcBaseUnits } from '@/lib/redemption/pricing';
import { WITHDRAWAL_STATUS_LABEL, type WithdrawalStatus } from '@/lib/withdrawals/math';
import { challengeMfaFactor, getAccessToken, listMfaFactors, type SupabaseMfaFactor, verifyMfaFactor } from '@/lib/supabase/auth';

type AdminData = {
  grants: { can_review: boolean; can_refund: boolean; can_configure: boolean; can_pay_manually?: boolean };
  settings: {
    withdrawalsEnabled: boolean; payoutExecutionEnabled: boolean;
    minWithdrawalDiamonds: string; maxDailyWithdrawalDiamonds: string;
    feeBps: number; diamondsPerUsdc: string; processingNoticeHours: number;
    supportEmail?: string | null;
  };
  withdrawals: Array<{
    id: string; userId: string; destinationWallet: string;
    requestedDiamonds: string; grossUsdcBaseUnits: string; feeUsdcBaseUnits: string;
    netUsdcBaseUnits: string; status: WithdrawalStatus; submittedAt: string;
  }>;
  audit: Array<{ action: string; withdrawalId: string | null; reason: string; createdAt: string }>;
  attempts: Array<{ attemptId: string; withdrawalId: string; attemptNumber: number; signature: string | null; status: string; submittedAt: string | null }>;
  totalReservedDiamonds: string;
  pendingNetUsdcBaseUnits: string;
  completedFeeUsdcBaseUnits: string;
  submittedTodayDiamonds: string;
  overdueRequests: string | null;
  dashboardOutdated: boolean;
  liquidity: { usdcBaseUnits: string; solLamports: string } | null;
  liquidityStatus: 'available' | 'wallet_missing' | 'wallet_invalid' | 'rpc_unavailable';
  submissionConfigured: boolean;
};

function parseAdminData(value: unknown): AdminData {
  if (!value || typeof value !== 'object') throw new Error('Withdrawal dashboard returned an invalid response.');
  const data = value as Record<string, unknown>;
  const settings = data.settings as Record<string, unknown> | undefined;
  const numericFields = ['totalReservedDiamonds', 'pendingNetUsdcBaseUnits', 'completedFeeUsdcBaseUnits', 'submittedTodayDiamonds'];
  const validWithdrawals = Array.isArray(data.withdrawals) && data.withdrawals.every((item: unknown) => {
    if (!item || typeof item !== 'object') return false;
    const row = item as Record<string, unknown>;
    return ['requestedDiamonds', 'grossUsdcBaseUnits', 'feeUsdcBaseUnits', 'netUsdcBaseUnits'].every((key) =>
      typeof row[key] === 'string' && /^\d+$/.test(row[key] as string));
  });
  const liquidity = data.liquidity as Record<string, unknown> | null | undefined;
  const validLiquidity = liquidity == null ||
    (typeof liquidity === 'object' && ['usdcBaseUnits', 'solLamports'].every((key) =>
      typeof liquidity[key] === 'string' && /^\d+$/.test(liquidity[key] as string)));
  if (!settings || typeof settings !== 'object' ||
      typeof settings.withdrawalsEnabled !== 'boolean' || typeof settings.payoutExecutionEnabled !== 'boolean' ||
      typeof settings.feeBps !== 'number' ||
      !['minWithdrawalDiamonds', 'maxDailyWithdrawalDiamonds', 'diamondsPerUsdc'].every((key) => typeof settings[key] === 'string' && /^\d+$/.test(settings[key] as string)) ||
      !numericFields.every((key) => typeof data[key] === 'string' && /^\d+$/.test(data[key] as string)) ||
      !validWithdrawals || !validLiquidity || !Array.isArray(data.audit) ||
      !data.grants || typeof data.grants !== 'object') {
    throw new Error('Withdrawal dashboard data is incomplete. Check that the latest withdrawal database migrations are applied.');
  }
  const overdueRequests = typeof data.overdueRequests === 'string' && /^\d+$/.test(data.overdueRequests) ? data.overdueRequests : null;
  const attempts = Array.isArray(data.attempts) ? data.attempts : [];
  const liquidityStatus = ['available', 'wallet_missing', 'wallet_invalid', 'rpc_unavailable'].includes(String(data.liquidityStatus))
    ? data.liquidityStatus as AdminData['liquidityStatus'] : data.liquidity ? 'available' : 'rpc_unavailable';
  return { ...data, overdueRequests, attempts, liquidityStatus, dashboardOutdated: overdueRequests === null || !Array.isArray(data.attempts) } as AdminData;
}

/** Mount only after server-side auth has supplied the verified admin session. */
export function WithdrawalAdminPanel({ accessToken }: { accessToken?: string }) {
  const [data, setData] = useState<AdminData | null>(null);
  const [reason, setReason] = useState('');
  const [evidenceReference, setEvidenceReference] = useState('');
  const [payoutSignature, setPayoutSignature] = useState('');
  const [confirmNoPayout, setConfirmNoPayout] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState<Record<string, string | boolean>>({});
  const [mfaOpen, setMfaOpen] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaError, setMfaError] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaFactors, setMfaFactors] = useState<SupabaseMfaFactor[]>([]);
  const [mfaFactorId, setMfaFactorId] = useState('');
  const [pendingAction, setPendingAction] = useState<Record<string, unknown> | null>(null);
  const load = useCallback(async () => {
    if (!accessToken) return;
    const token = getAccessToken() ?? accessToken;
    const response = await fetch('/api/admin/withdrawals', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    const body = await response.json().catch(() => null) as { code?: string } | null;
    if (!response.ok) throw new Error(`Withdrawal dashboard request failed: ${body?.code || `HTTP ${response.status}`}.`);
    const next = parseAdminData(body);
    setSettingsDraft({
      withdrawals_enabled: next.settings.withdrawalsEnabled,
      payout_execution_enabled: next.settings.payoutExecutionEnabled,
      min_withdrawal_diamonds: next.settings.minWithdrawalDiamonds,
      max_daily_withdrawal_diamonds: next.settings.maxDailyWithdrawalDiamonds,
      withdrawal_fee_bps: String(next.settings.feeBps),
      diamonds_per_usdc: next.settings.diamondsPerUsdc,
      processing_notice_hours: String(next.settings.processingNoticeHours),
      ...(Object.hasOwn(next.settings, 'supportEmail') ? { support_email: next.settings.supportEmail ?? '' } : {}),
    });
    setData(next);
  }, [accessToken]);
  useEffect(() => { if (accessToken) void load().catch((cause) => setError(cause.message)); }, [accessToken, load]);

  const action = async (body: Record<string, unknown>) => {
    const token = getAccessToken() ?? accessToken;
    if (!token) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/admin/withdrawals', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ...body, reason }),
      });
      const result = await response.json().catch(() => ({})) as { code?: string; message?: string };
      if (response.status === 403 && result.code === 'MFA_REQUIRED') {
        setPendingAction(body); setMfaOpen(true); setMfaCode(''); setMfaError('');
        try {
          const freshToken = getAccessToken() ?? token;
          const factors = (await listMfaFactors(freshToken)).filter((factor) => factor.factor_type === 'totp' && factor.status === 'verified');
          setMfaFactors(factors); setMfaFactorId(factors[0]?.id ?? '');
          if (!factors.length) setMfaError('No verified authenticator is enrolled. Open Manual rewards → Set up or verify admin authenticator, then return here.');
        } catch (cause) { setMfaError(cause instanceof Error ? cause.message : 'Could not load your authenticator.'); }
        return;
      }
      if (!response.ok) throw new Error(result.message || result.code || `Action rejected (HTTP ${response.status}).`);
      setReason(''); setEvidenceReference(''); setPayoutSignature(''); setConfirmNoPayout(false); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Action failed.'); }
    finally { setBusy(false); }
  };

  const verifyMfaAndRetry = async () => {
    const code = mfaCode.trim();
    const token = getAccessToken() ?? accessToken;
    if (!pendingAction || !token || !mfaFactorId || !/^\d{6,8}$/.test(code)) {
      setMfaError('Enter the current 6 to 8 digit authenticator code.'); return;
    }
    setMfaBusy(true); setMfaError('');
    try {
      const challengeId = await challengeMfaFactor(mfaFactorId, token);
      await verifyMfaFactor(mfaFactorId, challengeId, code, token);
      const retry = pendingAction;
      setPendingAction(null); setMfaOpen(false); setMfaCode('');
      await action(retry);
    } catch (cause) { setMfaError(cause instanceof Error ? cause.message : 'Authenticator verification failed.'); }
    finally { setMfaBusy(false); }
  };

  if (!accessToken) return <div className="notice">Withdrawal administration requires a verified administrator session.</div>;
  if (!data) return <div className="notice">{error || 'Loading withdrawal administration…'}</div>;
  return <>
    <div className="pagehead"><h2>Withdrawal administration</h2><p>Review requests, reconcile payouts, and manage the withdrawal controls.</p></div>
    {data.dashboardOutdated && <div className="notice" role="status">Withdrawal settings are available. Payout attempt history and the overdue count need the latest withdrawal dashboard migration.</div>}
    {data.liquidityStatus !== 'available' && <div className="notice" role="status">{data.liquidityStatus === 'wallet_missing'
      ? 'Payout liquidity is unavailable. Add the public treasury address as SOLANA_PAYOUT_WALLET_ADDRESS in the server environment, then redeploy.'
      : data.liquidityStatus === 'wallet_invalid'
        ? 'Payout liquidity is unavailable. SOLANA_PAYOUT_WALLET_ADDRESS must be a valid Solana public address.'
        : 'Payout liquidity is unavailable. Check the server SOLANA_RPC_URL or HELIUS_API_KEY and confirm the treasury wallet can be read on Solana mainnet.'}</div>}
    <div className="three">
      <div className="mini-card"><small>Reserved diamonds</small><b>{BigInt(data.totalReservedDiamonds).toLocaleString()} ◆</b></div>
      <div className="mini-card"><small>Pending USDC obligation</small><b>{formatUsdcBaseUnits(BigInt(data.pendingNetUsdcBaseUnits))}</b></div>
      <div className="mini-card"><small>Payout wallet USDC</small><b>{data.liquidity ? formatUsdcBaseUnits(BigInt(data.liquidity.usdcBaseUnits)) : 'Unavailable'}</b></div>
    </div>
    <div className="three">
      <div className="mini-card"><small>Today’s diamond volume (UTC)</small><b>{BigInt(data.submittedTodayDiamonds).toLocaleString()}</b></div>
      <div className="mini-card"><small>Completed withdrawal fees</small><b>{formatUsdcBaseUnits(BigInt(data.completedFeeUsdcBaseUnits))}</b></div>
      <div className="mini-card"><small>Payout wallet SOL</small><b>{data.liquidity ? `${(Number(data.liquidity.solLamports) / 1_000_000_000).toFixed(5)} SOL` : 'Unavailable'}</b></div>
      <div className="mini-card"><small>Beyond processing notice</small><b>{data.overdueRequests === null ? '—' : BigInt(data.overdueRequests).toLocaleString()}</b></div>
    </div>
    <div className="grid2" style={{ marginTop: 18 }}>
      <section className="card"><h3 className="section-title">Admin action reason</h3><p className="help">Optional for approval, rejection, and transaction verification. Required for settings changes, refunds, and payout recovery; those reasons are written to the audit trail.</p><textarea className="input" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Optional for approval, rejection, or payment verification" disabled={busy}/>{reason.trim().length > 0 && reason.trim().length < 8 && <small className="error" role="status">Enter at least 8 characters for actions that require a reason ({reason.trim().length}/8).</small>}{error && <p className="error" role="alert">{error}</p>}</section>
      <section className="card"><h3 className="section-title">Controls</h3><p className="help">Admin withdrawal setting: {data.settings.withdrawalsEnabled ? 'Enabled' : 'Disabled'} · Solana submission configuration: {data.submissionConfigured ? 'Ready' : 'Incomplete'} · Automatic payout worker: {data.settings.payoutExecutionEnabled ? 'Enabled' : 'Disabled'}.</p>{data.settings.withdrawalsEnabled && !data.submissionConfigured && <p className="notice" role="status">The admin setting is saved, but the Solana submission configuration is incomplete. Check the server RPC, mainnet, USDC mint, and Supabase settings.</p>}<p className="help">After approval, use the order details below to manually send the listed net USDC amount to the user’s destination wallet. Keep the request ID and transaction signature with your payment records. A completed payout cannot be refunded.</p>{settingsDraft.payout_execution_enabled === true && <p className="notice" role="status">For manual payouts, leave “payout execution enabled” unchecked. Only enable it after the automated signer and worker are configured and reviewed.</p>}</section>
    </div>
    <div className="section-row"><h3 className="section-title">Recent withdrawal requests</h3></div>
    <div className="tablewrap"><table className="table"><thead><tr><th>Order ID</th><th>User ID</th><th>Diamonds</th><th>Gross USDC</th><th>Fee ({(data.settings.feeBps / 100).toFixed(2)}%)</th><th>Pay user</th><th>Destination wallet</th><th>Status</th><th>Action</th></tr></thead><tbody>
      {data.withdrawals.length ? data.withdrawals.map((item) => <tr key={item.id}><td title={item.id}>{item.id}<button className="subtle-link" type="button" onClick={() => void navigator.clipboard?.writeText(item.id)}>Copy order ID</button></td><td title={item.userId}>{item.userId}</td><td>{BigInt(item.requestedDiamonds).toLocaleString()} ◆</td><td>{formatUsdcBaseUnits(BigInt(item.grossUsdcBaseUnits))}</td><td>{formatUsdcBaseUnits(BigInt(item.feeUsdcBaseUnits))}</td><td><b>{formatUsdcBaseUnits(BigInt(item.netUsdcBaseUnits))} USDC</b></td><td title={item.destinationWallet} style={{ minWidth: 220, overflowWrap: 'anywhere' }}>{item.destinationWallet}<button className="subtle-link" type="button" onClick={() => void navigator.clipboard?.writeText(item.destinationWallet)}>Copy wallet</button></td><td>{WITHDRAWAL_STATUS_LABEL[item.status]}</td><td>
        {item.status === 'pending_review' && data.grants.can_review && <><button className="btn" disabled={busy} onClick={() => void action({ action: 'review', withdrawalId: item.id, approve: true })}>Approve</button> <button className="btn" disabled={busy} onClick={() => void action({ action: 'review', withdrawalId: item.id, approve: false })}>Reject</button></>}
        {item.status === 'approved' && data.grants.can_pay_manually && <div style={{ minWidth: 240, marginTop: 8 }}><small>Send exactly {formatUsdcBaseUnits(BigInt(item.netUsdcBaseUnits))} USDC to the destination above, then verify the finalized transaction signature here.</small><input className="input" value={payoutSignature} onChange={(event) => setPayoutSignature(event.target.value.trim())} placeholder="Solana transaction signature" autoComplete="off"/><button className="btn btn-primary" disabled={busy || payoutSignature.length < 80} onClick={() => void action({ action: 'manual_paid', withdrawalId: item.id, signature: payoutSignature })}>Verify and record payment</button></div>}
        {(item.status === 'rejected_refund_pending' || item.status === 'failed_review_required') && data.grants.can_refund && <button className="btn" disabled={busy || reason.trim().length < 12} onClick={() => void action({ action: 'refund', withdrawalId: item.id })}>Approve refund</button>}
        {item.status === 'failed_review_required' && data.grants.can_review && data.attempts.some((attempt) => attempt.withdrawalId === item.id) && data.attempts.filter((attempt) => attempt.withdrawalId === item.id).every((attempt) => attempt.status === 'failed_final') && <button className="btn" disabled={busy || reason.trim().length < 12} onClick={() => void action({ action: 'retry', withdrawalId: item.id })}>Authorize safe retry</button>}
        {data.grants.can_refund && data.attempts.filter((attempt) => attempt.withdrawalId === item.id && ['submitted', 'confirming', 'uncertain'].includes(attempt.status)).map((attempt) => <div key={attempt.attemptId} style={{ minWidth: 220, marginTop: 8 }}><small>Attempt {attempt.attemptNumber} · {attempt.status}{attempt.signature && <> · <a href={`https://explorer.solana.com/tx/${encodeURIComponent(attempt.signature)}`} target="_blank" rel="noopener noreferrer">Inspect signature</a></>}</small><label className="checkrow"><input type="checkbox" checked={confirmNoPayout} onChange={(event) => setConfirmNoPayout(event.target.checked)}/> I verified no successful payout occurred and no pending transfer can still finalize.</label><input className="input" value={evidenceReference} onChange={(event) => setEvidenceReference(event.target.value)} placeholder="RPC evidence reference"/><button className="btn" disabled={busy || !confirmNoPayout || reason.trim().length < 12 || evidenceReference.trim().length < 8} onClick={() => void action({ action: 'resolve_absent', attemptId: attempt.attemptId, confirmNoPayout, evidenceReference })}>Record no payout</button></div>)}
      </td></tr>) : <tr><td colSpan={9}>No requests to show.</td></tr>}
    </tbody></table></div>
    {data.grants.can_configure && <section className="card" style={{ marginTop: 20 }}><h3 className="section-title">Withdrawal settings</h3><div className="grid2" style={{ marginTop: 15 }}>
      {(['min_withdrawal_diamonds', 'max_daily_withdrawal_diamonds', 'withdrawal_fee_bps', 'diamonds_per_usdc', 'processing_notice_hours'] as const).map((key) => <label className="field" key={key}>{key.replaceAll('_', ' ')}<input className="input" type="number" min="0" value={String(settingsDraft[key] ?? '')} onChange={(event) => setSettingsDraft((current) => ({ ...current, [key]: event.target.value }))}/></label>)}
      {Object.hasOwn(data.settings, 'supportEmail') && <label className="field">Public support email<input className="input" type="email" maxLength={254} value={String(settingsDraft.support_email ?? '')} onChange={(event) => setSettingsDraft((current) => ({ ...current, support_email: event.target.value }))}/><small className="help">Leave blank to remove the public email. Changes are validated and included in the admin audit.</small></label>}
      {(['withdrawals_enabled', 'payout_execution_enabled'] as const).map((key) => <label className="checkrow" key={key}><input type="checkbox" checked={settingsDraft[key] === true} onChange={(event) => setSettingsDraft((current) => ({ ...current, [key]: event.target.checked }))}/>{key.replaceAll('_', ' ')}</label>)}
    </div><button className="btn btn-primary" style={{ marginTop: 15 }} disabled={busy || reason.trim().length < 8} onClick={() => void action({ action: 'settings', settings: settingsDraft })}>{busy ? 'Saving…' : reason.trim().length < 8 ? 'Enter audit reason to save' : 'Save audited settings'}</button></section>}
    <div className="section-row"><h3 className="section-title">Administrative audit</h3></div>
    <div className="tablewrap"><table className="table"><thead><tr><th>Date</th><th>Action</th><th>Request</th><th>Reason</th></tr></thead><tbody>{data.audit.length ? data.audit.map((entry, index) => <tr key={`${entry.createdAt}-${index}`}><td>{new Date(entry.createdAt).toLocaleString()}</td><td>{entry.action}</td><td>{entry.withdrawalId?.slice(0, 8) ?? 'Settings'}</td><td>{entry.reason}</td></tr>) : <tr><td colSpan={4}>No audit entries.</td></tr>}</tbody></table></div>
    {mfaOpen && <div className="overlay mfa-overlay"><section className="dialog reward-mfa-dialog" role="dialog" aria-modal="true" aria-labelledby="withdrawal-mfa-title"><button className="close" type="button" aria-label="Close MFA verification" disabled={mfaBusy} onClick={() => { setMfaOpen(false); setPendingAction(null); }}>×</button><h3 id="withdrawal-mfa-title">Verify admin MFA</h3><p className="help">Enter your current authenticator code to save the audited withdrawal settings.</p>{mfaError && <div className="notice" role="alert">{mfaError}</div>}{mfaFactors.length > 0 && <form className="form" onSubmit={(event) => { event.preventDefault(); void verifyMfaAndRetry(); }}>{mfaFactors.length > 1 && <label className="field">Authenticator<select className="input" value={mfaFactorId} onChange={(event) => setMfaFactorId(event.target.value)}>{mfaFactors.map((factor) => <option value={factor.id} key={factor.id}>{factor.friendly_name || 'Authenticator app'}</option>)}</select></label>}<label className="field">Authenticator code<input className="input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,8}" maxLength={8} value={mfaCode} onChange={(event) => setMfaCode(event.target.value.replace(/\D/g, ''))} placeholder="6-digit code"/></label><div className="actions reward-confirm-actions"><button className="btn" type="button" disabled={mfaBusy} onClick={() => { setMfaOpen(false); setPendingAction(null); }}>Cancel</button><button className="btn btn-primary" type="submit" disabled={mfaBusy || !/^\d{6,8}$/.test(mfaCode)}>{mfaBusy ? 'Verifying…' : 'Verify and save'}</button></div></form>}</section></div>}
  </>;
}
