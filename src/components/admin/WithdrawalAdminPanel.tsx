'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatUsdcBaseUnits } from '@/lib/redemption/pricing';
import { WITHDRAWAL_STATUS_LABEL, type WithdrawalStatus } from '@/lib/withdrawals/math';

type AdminData = {
  grants: { can_review: boolean; can_refund: boolean; can_configure: boolean };
  settings: {
    withdrawalsEnabled: boolean; payoutExecutionEnabled: boolean;
    minWithdrawalDiamonds: string; maxDailyWithdrawalDiamonds: string;
    feeBps: number; diamondsPerUsdc: string; processingNoticeHours: number;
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
  overdueRequests: string;
  liquidity: { usdcBaseUnits: string; solLamports: string } | null;
};

/** Mount only after server-side auth has supplied the verified admin session. */
export function WithdrawalAdminPanel({ accessToken }: { accessToken?: string }) {
  const [data, setData] = useState<AdminData | null>(null);
  const [reason, setReason] = useState('');
  const [evidenceReference, setEvidenceReference] = useState('');
  const [confirmNoPayout, setConfirmNoPayout] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState<Record<string, string | boolean>>({});
  const load = useCallback(async () => {
    if (!accessToken) return;
    const response = await fetch('/api/admin/withdrawals', { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' });
    if (!response.ok) throw new Error('Administrator authorization failed.');
    const next = await response.json() as AdminData;
    setData(next);
    setSettingsDraft({
      withdrawals_enabled: next.settings.withdrawalsEnabled,
      payout_execution_enabled: next.settings.payoutExecutionEnabled,
      min_withdrawal_diamonds: next.settings.minWithdrawalDiamonds,
      max_daily_withdrawal_diamonds: next.settings.maxDailyWithdrawalDiamonds,
      withdrawal_fee_bps: String(next.settings.feeBps),
      diamonds_per_usdc: next.settings.diamondsPerUsdc,
      processing_notice_hours: String(next.settings.processingNoticeHours),
    });
  }, [accessToken]);
  useEffect(() => { if (accessToken) void load().catch((cause) => setError(cause.message)); }, [accessToken, load]);

  const action = async (body: Record<string, unknown>) => {
    if (!accessToken) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/admin/withdrawals', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ ...body, reason }),
      });
      if (!response.ok) throw new Error('Action rejected. Check permissions, status, payout attempts, and the reason.');
      setReason(''); setEvidenceReference(''); setConfirmNoPayout(false); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Action failed.'); }
    finally { setBusy(false); }
  };

  if (!accessToken) return <div className="notice">Withdrawal administration requires a verified administrator session.</div>;
  if (!data) return <div className="notice">{error || 'Loading withdrawal administration…'}</div>;
  return <>
    <div className="pagehead"><h2>Withdrawal administration</h2><p>Review requests, reconcile payouts, and manage the withdrawal controls.</p></div>
    <div className="three">
      <div className="mini-card"><small>Reserved diamonds</small><b>{BigInt(data.totalReservedDiamonds).toLocaleString()} ◆</b></div>
      <div className="mini-card"><small>Pending USDC obligation</small><b>{formatUsdcBaseUnits(BigInt(data.pendingNetUsdcBaseUnits))}</b></div>
      <div className="mini-card"><small>Payout wallet USDC</small><b>{data.liquidity ? formatUsdcBaseUnits(BigInt(data.liquidity.usdcBaseUnits)) : 'Unavailable'}</b></div>
    </div>
    <div className="three">
      <div className="mini-card"><small>Today’s diamond volume (UTC)</small><b>{BigInt(data.submittedTodayDiamonds).toLocaleString()}</b></div>
      <div className="mini-card"><small>Completed withdrawal fees</small><b>{formatUsdcBaseUnits(BigInt(data.completedFeeUsdcBaseUnits))}</b></div>
      <div className="mini-card"><small>Payout wallet SOL</small><b>{data.liquidity ? `${(Number(data.liquidity.solLamports) / 1_000_000_000).toFixed(5)} SOL` : 'Unavailable'}</b></div>
      <div className="mini-card"><small>Beyond processing notice</small><b>{BigInt(data.overdueRequests).toLocaleString()}</b></div>
    </div>
    <div className="grid2" style={{ marginTop: 18 }}>
      <section className="card"><h3 className="section-title">Admin action reason</h3><p className="help">A clear reason is required and recorded in the audit trail. Refund only after every payout attempt is conclusively resolved.</p><textarea className="input" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Reason and verification evidence" disabled={busy}/>{error && <p className="error" role="alert">{error}</p>}</section>
      <section className="card"><h3 className="section-title">Controls</h3><p className="help">Submissions: {data.settings.withdrawalsEnabled ? 'Enabled' : 'Disabled'} · Payouts: {data.settings.payoutExecutionEnabled ? 'Enabled' : 'Disabled'}. Railway emergency switches must also be enabled before either operation runs.</p><p className="help">A completed payout cannot be refunded. Failed requests keep their diamonds reserved until an authorized refund.</p></section>
    </div>
    <div className="section-row"><h3 className="section-title">Recent withdrawal requests</h3></div>
    <div className="tablewrap"><table className="table"><thead><tr><th>Request</th><th>User</th><th>Amount</th><th>Net USDC</th><th>Destination</th><th>Status</th><th>Action</th></tr></thead><tbody>
      {data.withdrawals.length ? data.withdrawals.map((item) => <tr key={item.id}><td title={item.id}>{item.id.slice(0, 8)}…</td><td title={item.userId}>{item.userId.slice(0, 8)}…</td><td>{BigInt(item.requestedDiamonds).toLocaleString()} ◆</td><td>{formatUsdcBaseUnits(BigInt(item.netUsdcBaseUnits))}</td><td title={item.destinationWallet}>{item.destinationWallet.slice(0, 7)}…{item.destinationWallet.slice(-7)}</td><td>{WITHDRAWAL_STATUS_LABEL[item.status]}</td><td>
        {item.status === 'pending_review' && data.grants.can_review && <><button className="btn" disabled={busy || reason.trim().length < 8} onClick={() => void action({ action: 'review', withdrawalId: item.id, approve: true })}>Approve</button> <button className="btn" disabled={busy || reason.trim().length < 8} onClick={() => void action({ action: 'review', withdrawalId: item.id, approve: false })}>Reject</button></>}
        {(item.status === 'rejected_refund_pending' || item.status === 'failed_review_required') && data.grants.can_refund && <button className="btn" disabled={busy || reason.trim().length < 12} onClick={() => void action({ action: 'refund', withdrawalId: item.id })}>Approve refund</button>}
        {item.status === 'failed_review_required' && data.grants.can_review && data.attempts.some((attempt) => attempt.withdrawalId === item.id) && data.attempts.filter((attempt) => attempt.withdrawalId === item.id).every((attempt) => attempt.status === 'failed_final') && <button className="btn" disabled={busy || reason.trim().length < 12} onClick={() => void action({ action: 'retry', withdrawalId: item.id })}>Authorize safe retry</button>}
        {data.grants.can_refund && data.attempts.filter((attempt) => attempt.withdrawalId === item.id && ['submitted', 'confirming', 'uncertain'].includes(attempt.status)).map((attempt) => <div key={attempt.attemptId} style={{ minWidth: 220, marginTop: 8 }}><small>Attempt {attempt.attemptNumber} · {attempt.status}{attempt.signature && <> · <a href={`https://explorer.solana.com/tx/${encodeURIComponent(attempt.signature)}`} target="_blank" rel="noopener noreferrer">Inspect signature</a></>}</small><label className="checkrow"><input type="checkbox" checked={confirmNoPayout} onChange={(event) => setConfirmNoPayout(event.target.checked)}/> I verified no successful payout occurred and no pending transfer can still finalize.</label><input className="input" value={evidenceReference} onChange={(event) => setEvidenceReference(event.target.value)} placeholder="RPC evidence reference"/><button className="btn" disabled={busy || !confirmNoPayout || reason.trim().length < 12 || evidenceReference.trim().length < 8} onClick={() => void action({ action: 'resolve_absent', attemptId: attempt.attemptId, confirmNoPayout, evidenceReference })}>Record no payout</button></div>)}
      </td></tr>) : <tr><td colSpan={7}>No requests to show.</td></tr>}
    </tbody></table></div>
    {data.grants.can_configure && <section className="card" style={{ marginTop: 20 }}><h3 className="section-title">Withdrawal settings</h3><div className="grid2" style={{ marginTop: 15 }}>
      {(['min_withdrawal_diamonds', 'max_daily_withdrawal_diamonds', 'withdrawal_fee_bps', 'diamonds_per_usdc', 'processing_notice_hours'] as const).map((key) => <label className="field" key={key}>{key.replaceAll('_', ' ')}<input className="input" type="number" min="0" value={String(settingsDraft[key] ?? '')} onChange={(event) => setSettingsDraft((current) => ({ ...current, [key]: event.target.value }))}/></label>)}
      {(['withdrawals_enabled', 'payout_execution_enabled'] as const).map((key) => <label className="checkrow" key={key}><input type="checkbox" checked={settingsDraft[key] === true} onChange={(event) => setSettingsDraft((current) => ({ ...current, [key]: event.target.checked }))}/>{key.replaceAll('_', ' ')}</label>)}
    </div><button className="btn btn-primary" style={{ marginTop: 15 }} disabled={busy || reason.trim().length < 8} onClick={() => void action({ action: 'settings', settings: settingsDraft })}>Save audited settings</button></section>}
    <div className="section-row"><h3 className="section-title">Administrative audit</h3></div>
    <div className="tablewrap"><table className="table"><thead><tr><th>Date</th><th>Action</th><th>Request</th><th>Reason</th></tr></thead><tbody>{data.audit.length ? data.audit.map((entry, index) => <tr key={`${entry.createdAt}-${index}`}><td>{new Date(entry.createdAt).toLocaleString()}</td><td>{entry.action}</td><td>{entry.withdrawalId?.slice(0, 8) ?? 'Settings'}</td><td>{entry.reason}</td></tr>) : <tr><td colSpan={4}>No audit entries.</td></tr>}</tbody></table></div>
  </>;
}
