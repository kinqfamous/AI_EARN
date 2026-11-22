import 'server-only';
import { noStoreHeaders } from '@/lib/admin/auth';

export const spinEnabled = () => process.env.DIAMOND_SPIN_ENABLED === 'true';
export const stakeEnabled = () => process.env.STAKE_ENABLED === 'true';
export const spinHeaders = noStoreHeaders();

export function spinError(code: string, status: number, message?: string) {
  return Response.json({ code, message }, { status, headers: spinHeaders });
}

const rejected = new Set([
  'Account restricted', 'Maintenance enabled', 'Diamond Spin is paused', 'Diamond Spin terms required', 'Activate the chat reward policy before launching Diamond Spin', 'Diamond wallet limit reached',
  'Please wait before your next spin', 'Invalid Diamond Spin wager', 'Invalid Diamond Spin request',
  'Spin entitlement unavailable', 'Insufficient available diamonds', 'Gold reward unavailable',
  'Idempotency key conflict', 'Stake deposits are paused', 'Invalid stake amount', 'No Stake position',
  'Outstanding games must settle before this change', 'Stake preference changed', 'Unstake exceeds position value',
  'Unstake request unavailable', '24-hour withdrawal cooldown active', '24-hour unstake cooldown active', 'Stake claim changed', 'Promotion unavailable',
  'Spin settings changed', 'Invalid Spin settings', 'Invalid Stake funding settings', 'Invalid Stake game',
  'Invalid free spin grant', 'Duplicate grant recipients', 'Invalid grant recipients', 'Verified grant recipients required',
  'Promotion end must be in the future', 'Invalid Spin admin request', 'Super administrator required',
]);

export function spinFailure(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (message === 'Not Enough Liquidity') return spinError('INSUFFICIENT_LIQUIDITY', 409, message);
  if (rejected.has(message)) return spinError('REQUEST_REJECTED', 409, message);
  const databaseCode = (error as { databaseCode?: string } | null)?.databaseCode;
  if (databaseCode && ['23514', '23502', '22007', '22P02', '22003', '23503'].includes(databaseCode)) {
    return spinError('INVALID_DATA', 400, 'Check the submitted values and try again.');
  }
  const diagnosticId = crypto.randomUUID();
  console.error('[stake-and-spin]', { diagnosticId, databaseCode });
  return Response.json({
    code: 'TEMPORARILY_UNAVAILABLE',
    message: 'The request could not be confirmed. Recover the existing request before submitting a new one.',
    diagnosticId,
  }, { status: 503, headers: spinHeaders });
}
