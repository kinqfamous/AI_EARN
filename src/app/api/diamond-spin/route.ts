import { adminRpc } from '@/lib/admin/auth';
import { gameUser, uuidPattern } from '@/lib/earn-more/server';
import { spinEnabled, spinError, spinFailure, spinHeaders } from '@/lib/diamond-spin/server';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const user = await gameUser(request);
  if (!user) return spinError('AUTH_REQUIRED', 401);
  const id = new URL(request.url).searchParams.get('requestId');
  if (id !== null && !uuidPattern.test(id)) return spinError('INVALID_REQUEST', 400);
  try {
    const enabled = spinEnabled();
    const [snapshot, promotions] = await Promise.all([
      adminRpc<{ result: unknown; freeSpins: number; respins: number; pendingGold: string[] }>('diamond_spin_snapshot', { p_user: user, p_request: id }),
      enabled && id === null ? adminRpc('diamond_spin_promotions', { p_user: user }) : [],
    ]);
    if (!enabled && !snapshot.result && !snapshot.freeSpins && !snapshot.respins && !snapshot.pendingGold.length) {
      return spinError('GAME_UNAVAILABLE', 404, 'Diamond Spin is currently unavailable.');
    }
    return Response.json({ ...snapshot, enabled, promotions }, { headers: spinHeaders });
  } catch (error) { return spinFailure(error); }
}

export async function POST(request: Request) {
  if (!isAllowedMutationOrigin(request)) return spinError('INVALID_ORIGIN', 403);
  const user = await gameUser(request);
  if (!user) return spinError('AUTH_REQUIRED', 401);
  const body = await request.json().catch(() => null);
  if (!body || typeof body.action !== 'string') return spinError('INVALID_REQUEST', 400);
  const args = { p_user: user };
  try {
    let result: unknown;
    if (body.action === 'terms') {
      await adminRpc('diamond_spin_accept_terms', args);
      result = { ok: true };
    } else if (body.action === 'play') {
      const hasWager = typeof body.wager === 'string' && /^[1-9][0-9]{0,12}$/.test(body.wager)
        && BigInt(body.wager) <= 1000000000000n && BigInt(body.wager) % 10n === 0n;
      const hasEntitlement = typeof body.entitlement === 'string' && uuidPattern.test(body.entitlement);
      if (typeof body.key !== 'string' || !uuidPattern.test(body.key) || hasWager === hasEntitlement
        || (hasWager ? body.entitlement !== undefined : body.wager !== undefined)) {
        return spinError('INVALID_WAGER', 400, 'Enter a positive multiple of 10 Diamonds or choose a complimentary spin.');
      }
      result = await adminRpc('diamond_spin_play', {
        ...args, p_request: body.key, p_wager: hasWager ? body.wager : null,
        p_entitlement: hasEntitlement ? body.entitlement : null, p_enabled: spinEnabled(),
      });
    } else if ((body.action === 'promotion' || body.action === 'gold') && typeof body.id === 'string' && uuidPattern.test(body.id)) {
      if (body.action === 'gold') result = await adminRpc('diamond_spin_redeem_gold', { ...args, p_id: body.id });
      else {
        const claim = await adminRpc<{ ok: boolean; message?: string }>('diamond_spin_claim_promotion', {
          ...args, p_id: body.id, p_enabled: spinEnabled(),
        });
        if (!claim.ok) return spinError('PROMOTION_UNAVAILABLE', 409, claim.message);
        result = claim;
      }
    } else return spinError('INVALID_REQUEST', 400);
    return Response.json(result, { headers: spinHeaders });
  } catch (error) { return spinFailure(error); }
}
