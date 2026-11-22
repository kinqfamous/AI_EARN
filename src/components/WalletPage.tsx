'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, ChevronRight, Clock3, Gem } from 'lucide-react';
import { DiamondLoader } from '@/components/DiamondLoader';
import { estimateDiamondUsdc } from '@/lib/redemption/estimate';
import { formatUsdcBaseUnits } from '@/lib/redemption/pricing';
import { getAccessToken } from '@/lib/supabase/auth';
import { WITHDRAWAL_STATUS_LABEL, type WithdrawalStatus } from '@/lib/withdrawals/math';

export type AccountActivity = {
  id: string; when: string; type: string; diamonds: number; status: string; date: string; createdAt: string;
};
type WalletBalance = { available: string; reserved: string; total: string };
type Withdrawal = {
  id: string; status: WithdrawalStatus; requestedDiamonds: string; netUsdcBaseUnits: string;
  submittedAt: string; completedAt: string | null; verifiedPayoutSignature: string | null;
};
const formatWalletDiamonds = (value: string) => BigInt(value).toLocaleString();

export function WalletPage({ balance, unavailable, rate, activity }: {
  balance: WalletBalance | null; unavailable: boolean; rate: number | null; activity: AccountActivity[];
}) {
  const [history, setHistory] = useState<Withdrawal[] | null>(null);
  const [historyError, setHistoryError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const token = getAccessToken();
    if (!token) { setHistoryError(true); return; }
    fetch('/api/withdrawals', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Withdrawal history unavailable');
        const data = await response.json() as { history: Withdrawal[] };
        if (!Array.isArray(data.history)) throw new Error('Invalid withdrawal history');
        if (!controller.signal.aborted) setHistory(data.history);
      })
      .catch(() => { if (!controller.signal.aborted) setHistoryError(true); });
    return () => controller.abort();
  }, []);

  const estimate = balance && estimateDiamondUsdc(balance.total, rate);
  const rewards = activity.filter(item => item.when !== 'Just now').slice(0, 5).map(item => ({
    id: item.id, name: item.type, date: item.createdAt, status: item.status, amount: `+${item.diamonds.toLocaleString()} ◆`, detail: undefined, reward: true,
  }));
  const withdrawals = (history ?? []).map(item => {
    const finalized = item.status === 'completed' && Boolean(item.completedAt && item.verifiedPayoutSignature);
    return {
      id: item.id, name: finalized ? 'USDC withdrawal' : 'Withdrawal request', date: item.completedAt ?? item.submittedAt,
      status: item.status === 'completed' && !finalized ? 'Verification unavailable' : WITHDRAWAL_STATUS_LABEL[item.status] ?? item.status,
      amount: finalized ? `−${formatWalletDiamonds(item.requestedDiamonds)} ◆` : `${formatWalletDiamonds(item.requestedDiamonds)} ◆ requested`,
      detail: finalized ? `${formatUsdcBaseUnits(BigInt(item.netUsdcBaseUnits))} USDC` : undefined, reward: false,
    };
  });
  const recent = [...rewards, ...withdrawals].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 5);

  return <div className="account-page wallet-page">
    <section className="card wallet-balance" aria-labelledby="wallet-balance-heading">
      <div className="account-row"><h2 id="wallet-balance-heading">Total Diamond balance</h2><Gem size={22} aria-hidden="true"/></div>
      <strong className="account-value">{balance ? formatWalletDiamonds(balance.total) : '—'}</strong>
      {estimate && <p>Estimated value {estimate}</p>}
      {unavailable && <p role="status">Balance refresh failed.</p>}
    </section>
    <dl className="account-pair account-balance-breakdown">
      <div className="card"><dt>Available Diamonds</dt><dd>{balance ? formatWalletDiamonds(balance.available) : '—'}</dd></div>
      <div className="card"><dt>Reserved Diamonds</dt><dd>{balance ? formatWalletDiamonds(balance.reserved) : '—'}</dd></div>
    </dl>
    <div className="account-pair wallet-actions">
      <Link className="btn btn-primary" href="/withdraw"><ArrowUpRight aria-hidden="true"/> Withdraw</Link>
      <Link className="btn" href="/deposit"><ArrowDownLeft aria-hidden="true"/> Deposit</Link>
    </div>
    <section className="card wallet-activity" aria-labelledby="wallet-activity-heading">
      <div className="account-row"><h2 id="wallet-activity-heading" className="section-title">Recent activity</h2></div>
      {recent.length > 0 && <ul className="wallet-activity-list">{recent.map(item => <li key={item.id}>
        {item.reward ? <Gem size={18} aria-hidden="true"/> : <Clock3 size={18} aria-hidden="true"/>}
        <div><strong>{item.name}</strong><small>{item.status} · <time dateTime={item.date}>{new Date(item.date).toLocaleString()}</time></small></div>
        <div><strong>{item.amount}</strong>{item.detail && <small>{item.detail}</small>}</div>
      </li>)}</ul>}
      {!history && !historyError && <DiamondLoader mode="content" size="small" message="Loading withdrawals"/>}
      {historyError && <p className="help" role="status">Withdrawal history is temporarily unavailable.</p>}
      {history && balance && recent.length === 0 && <p className="help">No recent rewards or withdrawals.</p>}
      <div className="account-history-links">
        <Link className="subtle-link" href="/withdraw#withdrawal-history">Withdrawal history <ChevronRight size={14}/></Link>
        <Link className="subtle-link" href="/rewards">Reward history <ChevronRight size={14}/></Link>
      </div>
    </section>
  </div>;
}
