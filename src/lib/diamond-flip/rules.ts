import { timestampMillis } from './dates.ts';
/** Whole-diamond quotes only. No wallet mutation or settlement authority. */
export const TRADER_FEE_BPS = 1000n;
export const WAGER_INCREMENT = 10n;
export const WITHDRAWAL_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** Integer basis points; fractional-diamond fees round down per transaction. */
export function diamondFee(amount: bigint, feeBps: bigint): bigint {
  if (typeof amount !== 'bigint' || amount < 0n || typeof feeBps !== 'bigint' || feeBps < 0n || feeBps > 10000n) {
    throw new RangeError('Invalid fee amount or rate');
  }
  return amount * feeBps / 10000n;
}

export function feePercent(feeBps: number): string {
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10000) throw new RangeError('Invalid fee rate');
  return `${Math.floor(feeBps / 100)}.${String(feeBps % 100).padStart(2, '0')}%`;
}

/** Parse percent input without floating-point multiplication. */
export function percentToBps(value: string, maximum = 10000): number {
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(value)) throw new RangeError('Use a percentage with up to two decimal places');
  const [whole, fraction = ''] = value.split('.');
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (bps > maximum) throw new RangeError('Fee percentage out of range');
  return bps;
}

export type CoinFace = 'heads' | 'tails';
export type LaunchState = 'active' | 'coming_soon' | 'paused';

export function quoteWager(wager: bigint, feeBps = TRADER_FEE_BPS) {
  if (typeof wager !== 'bigint' || wager < WAGER_INCREMENT || wager % WAGER_INCREMENT !== 0n) {
    throw new RangeError('Wagers must be positive multiples of 10 whole diamonds.');
  }
  if (typeof feeBps !== 'bigint' || feeBps < 0n || feeBps > 9900n) throw new RangeError('Trader fee must be between 0 and 99%');
  const fee = diamondFee(wager, feeBps);
  const netWager = wager - fee;
  return { wager, fee, netWager, grossPayout: 2n * netWager,
    winningFee: fee, winningPayout: 2n * netWager,
    losingFee: fee, losingPoolGain: netWager, potentialPoolLoss: netWager };
}

/** The server must persist this timestamp; clients must never authorize release. */
export function withdrawalEligibleAt(requestedAt: string): string {
  const timestamp = utcTimestamp(requestedAt);
  const result = new Date(timestamp + WITHDRAWAL_COOLDOWN_MS);
  if (!Number.isFinite(result.getTime())) throw new RangeError('Invalid release timestamp');
  return result.toISOString();
}

function utcTimestamp(value: string): number {
  const parsed = timestampMillis(value);
  if (parsed === null) throw new RangeError('An explicit valid timezone-qualified timestamp is required');
  return parsed;
}

/** Presentation only; zero means processing until the server reports completion. */
export function countdownSeconds(eligibleAt: string, serverNowMs: number): number {
  if (!Number.isFinite(serverNowMs)) throw new RangeError('Invalid server time');
  return Math.max(0, Math.ceil((utcTimestamp(eligibleAt) - serverNowMs) / 1000));
}

export type LaunchConfig = { state: LaunchState; launchAt: string | null };

/** Schedule evaluation uses server time; this function is presentation/test logic only. */
export function effectiveLaunchState(config: LaunchConfig, readiness: boolean, serverNowMs: number): LaunchState {
  if (!Number.isFinite(serverNowMs)) return 'paused';
  if (config.state === 'paused') return 'paused';
  if (config.state === 'active') return readiness ? 'active' : 'paused';
  if (!config.launchAt) return 'paused';
  try { return serverNowMs >= utcTimestamp(config.launchAt) ? (readiness ? 'active' : 'paused') : 'coming_soon'; }
  catch { return 'paused'; }
}
