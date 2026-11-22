import Link from 'next/link';
import type { EcosystemStats } from '@/lib/roadmap/ecosystem-stats';
import styles from '@/app/home.module.css';

function formatUsdc(baseUnits: string | null): string {
  if (baseUnits === null) return '—';
  const units = BigInt(baseUnits);
  const whole = units / 1_000_000n;
  const fractional = (units % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return `$${whole.toLocaleString('en-US')}${fractional ? `.${fractional}` : ''}`;
}

function formatCount(value: string | null): string {
  return value === null ? '—' : BigInt(value).toLocaleString('en-US');
}

export function HomeTransparency({ stats, latestPayoutSignature }: { stats: EcosystemStats; latestPayoutSignature: string | null }) {
  const available = stats.status === 'verified';
  const explorerUrl = latestPayoutSignature ? `https://solscan.io/tx/${encodeURIComponent(latestPayoutSignature)}` : null;
  return <section className={styles.transparency} aria-labelledby="transparency-title">
    <div className={styles.transparencyIntro}>
      <span className={styles.eyebrow}>PUBLIC PLATFORM DATA</span>
      <h2 id="transparency-title">AI EARN in Numbers</h2>
      <p>AI EARN is an AI chat rewards platform where eligible conversations earn diamonds that can be redeemed for Solana USDC, subject to platform withdrawal requirements. Explore registered user statistics and verified on-chain payout activity.</p>
    </div>
    <dl className={styles.transparencyStats} aria-live="polite">
      <div><dt>Total Registered Users</dt><dd>{formatCount(stats.registeredUsers)}</dd></div>
      <div><dt>Total USDC Paid</dt><dd>{formatUsdc(stats.totalPaidUsdcBaseUnits)}</dd></div>
      <div><dt>Verified Payouts</dt><dd>{formatCount(stats.payoutCount)}</dd>{explorerUrl && <Link href={explorerUrl} target="_blank" rel="noopener noreferrer" className={styles.payoutLink}>View on Solscan<span className={styles.srOnly}> (latest publicly authorized verified payout; opens in a new tab)</span></Link>}</div>
    </dl>
    {!available && <p className={styles.transparencyStatus} role="status">Live figures are temporarily unavailable.</p>}
  </section>;
}
