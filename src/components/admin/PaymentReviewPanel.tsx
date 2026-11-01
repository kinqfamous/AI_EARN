'use client';

import { useCallback, useEffect, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';

type Payment = { signature: string; intent_id: string | null; user_id: string | null; amount_usdc_base_units: string; slot: number; block_time: string | null; status: string; detected_at: string };
type ManualSubmission = { id: string; payment_intent_id: string; user_id: string; user_email: string; username: string | null; sender_details: string; status: string; submitted_at: string };
const amount = (raw: string) => { const n = BigInt(raw); return `${n / 1_000_000n}.${String(n % 1_000_000n).padStart(6, '0')} USDC`; };

export function PaymentReviewPanel() {
  const [payments, setPayments] = useState<Payment[]>([]); const [manualSubmissions, setManualSubmissions] = useState<ManualSubmission[]>([]); const [reason, setReason] = useState(''); const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const token = getAccessToken(); const response = await fetch('/api/admin/payments', { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store' });
    const data = await response.json(); if (!response.ok) throw new Error(data.code || 'Could not load deposits'); setPayments(data.payments || []); setManualSubmissions(data.manualSubmissions || []);
  }, []);
  useEffect(() => { void load().catch((error) => setMessage(error.message)); }, [load]);
  const review = async (payment: Payment, approve: boolean) => {
    if (reason.trim().length < 8) { setMessage('Enter a review reason of at least 8 characters.'); return; }
    setBusy(true); setMessage('');
    try {
      const token = getAccessToken(); const response = await fetch('/api/admin/payments', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ signature: payment.signature, approve, reason }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.code || 'Review failed');
      setReason(''); setMessage(`Payment ${data.status}.`); await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Review failed'); } finally { setBusy(false); }
  };
  return <section className="card"><div className="section-row"><h3 className="section-title">Incoming USDC receipts</h3><button className="btn" disabled={busy} onClick={() => void load().catch((e) => setMessage(e.message))}>Refresh</button></div>
    <p className="help">Exact verified amounts activate automatically. This queue is for mismatched or unmatched finalized transfers. Review and award eligible plans within 24 hours; MFA and an audit reason are required.</p>
    <h3 className="section-title">Sender reports for manual review</h3>
    <p className="help">These reports include account details resolved by the server. Sender information is not payment proof and never activates a subscription by itself.</p>
    <div className="tablewrap"><table className="table"><thead><tr><th>Submitted</th><th>Sender account</th><th>Payment request</th><th>Sender information</th><th>Status</th></tr></thead><tbody>{manualSubmissions.map((submission) => <tr key={submission.id}><td>{new Date(submission.submitted_at).toLocaleString()}</td><td><strong>{submission.username ? `@${submission.username}` : 'No username'}</strong><br/>{submission.user_email}<br/><small>{submission.user_id}</small></td><td>{submission.payment_intent_id}</td><td style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{submission.sender_details}</td><td>{submission.status}</td></tr>)}{manualSubmissions.length === 0 && <tr><td colSpan={5}>No sender reports submitted.</td></tr>}</tbody></table></div>
    <label className="field">Review reason<input className="input" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Evidence checked and decision reason"/></label>
    {message && <p className="help" role="status">{message}</p>}
    <div className="tablewrap"><table className="table"><thead><tr><th>Detected</th><th>User</th><th>Amount</th><th>Status</th><th>Signature</th><th>Actions</th></tr></thead><tbody>{payments.map((payment) => <tr key={payment.signature}><td>{new Date(payment.detected_at).toLocaleString()}</td><td>{payment.user_id || 'Unmatched'}</td><td>{amount(payment.amount_usdc_base_units)}</td><td>{payment.status.replaceAll('_',' ')}</td><td><a href={`https://explorer.solana.com/tx/${encodeURIComponent(payment.signature)}`} target="_blank" rel="noreferrer">{payment.signature.slice(0,12)}…</a></td><td>{['verified_awaiting_approval','manual_review'].includes(payment.status) && <><button className="btn btn-primary" disabled={busy || !payment.intent_id} title={!payment.intent_id ? 'No matching intent: cannot activate a plan' : undefined} onClick={() => void review(payment,true)}>Approve</button> <button className="btn" disabled={busy} onClick={() => void review(payment,false)}>Reject</button></>}</td></tr>)}{payments.length === 0 && <tr><td colSpan={6}>No verified deposits received yet.</td></tr>}</tbody></table></div>
  </section>;
}
