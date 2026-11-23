import { adminRpc } from '@/lib/admin/auth';
import { spinEnabled, spinError, spinFailure, spinHeaders, stakeEnabled } from '@/lib/diamond-spin/server';
import { gameUser, uuidPattern } from '@/lib/earn-more/server';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const user = await gameUser(request);
  if (!user) return spinError('AUTH_REQUIRED', 401);
  try {
    const snapshot = await adminRpc<Record<string, unknown>>('stake_snapshot', { p_user: user });
    return Response.json({ ...snapshot, history: [], poolHistory: [], depositsEnabled: stakeEnabled(), spinEnabled: spinEnabled() }, { headers: spinHeaders });
  } catch (error) { return spinFailure(error); }
}

export async function POST(request: Request) {
  if (!isAllowedMutationOrigin(request)) return spinError('INVALID_ORIGIN', 403);
  const user = await gameUser(request);
  if (!user) return spinError('AUTH_REQUIRED', 401);
  const body = await request.json().catch(() => null);
  if (!body || typeof body.key !== 'string' || !uuidPattern.test(body.key)
    || typeof body.pool !== 'string' || !/^[a-z_]{1,40}$/.test(body.pool)
    || !['deposit', 'withdraw', 'finalize', 'claim', 'mode'].includes(body.action)
    || (['deposit', 'withdraw', 'claim'].includes(body.action)
      && (typeof body.amount !== 'string' || !/^[1-9][0-9]{0,18}$/.test(body.amount)))
    || (['claim', 'mode'].includes(body.action)
      && (typeof body.revision !== 'string' || !/^[0-9]{1,18}$/.test(body.revision)))
    || (body.action === 'mode' && typeof body.auto !== 'boolean')
    || (body.action === 'finalize' && (typeof body.unstake !== 'string' || !uuidPattern.test(body.unstake)))) {
    return spinError('INVALID_REQUEST', 400, 'Check the Stake request and try again.');
  }
  try {
    if (body.pool === 'diamond_flip' && body.action === 'finalize') {
      await adminRpc('stake_finalize_flip', { p_user: user, p_id: body.unstake });
      return Response.json({ ok: true }, { headers: spinHeaders });
    }
    const result = await adminRpc('stake_manage', {
      p_user: user, p_key: body.key, p_pool: body.pool, p_action: body.action,
      p_allow_deposit: stakeEnabled() && (body.pool !== 'diamond_spin' || spinEnabled()),
      p_amount: body.amount ?? '0', p_auto: body.auto ?? true,
      p_revision: body.revision ?? null, p_unstake: body.unstake ?? null,
    });
    return Response.json(result, { headers: spinHeaders });
  } catch (error) { return spinFailure(error); }
}
