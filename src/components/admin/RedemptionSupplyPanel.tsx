import type { AdminSupplyStats } from '@/lib/redemption/service';
import { formatUsdcBaseUnits } from '@/lib/redemption/pricing';

/** Render only after a server-verified administrator authorization check. */
export function RedemptionSupplyPanel({ stats }: { stats: AdminSupplyStats }) {
  const rows = [
    ['Total diamonds issued', stats.totalIssued.toLocaleString()],
    ['Total diamonds burned', stats.totalBurned.toLocaleString()],
    ['Outstanding diamonds', stats.totalOutstanding.toLocaleString()],
    ['Reserved diamonds', stats.totalReserved.toLocaleString()],
    ['Total USDC paid', `${formatUsdcBaseUnits(stats.totalUsdcPaidBaseUnits)} USDC`],
    ['Pending redemption liability', `${formatUsdcBaseUnits(stats.pendingLiabilityBaseUnits)} USDC`],
    ['Available reward reserve', `${formatUsdcBaseUnits(stats.availableReserveBaseUnits)} USDC`],
    ['Current redemption rate', `${stats.currentRate.diamondsPerUsdc.toLocaleString()} diamonds / USDC`],
  ] as const;
  return <section className="card"><h2 className="section-title">Diamond supply and redemption</h2><div className="three">{rows.map(([label, value]) => <div className="mini-card" key={label}><small>{label}</small><b style={{ fontSize: 18 }}>{value}</b></div>)}</div><div className="section-row"><h3 className="section-title">Recent redemption activity</h3></div><div className="tablewrap"><table className="table"><thead><tr><th>Request</th><th>Diamonds</th><th>USDC</th><th>Status</th></tr></thead><tbody>{stats.recentRedemptions.length ? stats.recentRedemptions.map((request) => <tr key={request.id}><td>{request.id}</td><td>{request.diamondAmount.toLocaleString()}</td><td>{formatUsdcBaseUnits(request.payoutBaseUnits)}</td><td>{request.status}</td></tr>) : <tr><td colSpan={4}>No redemption activity</td></tr>}</tbody></table></div></section>;
}
