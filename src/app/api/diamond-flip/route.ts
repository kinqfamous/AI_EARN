import { normalizeTimestamps } from '@/lib/diamond-flip/dates';
import { requireUser } from '@/lib/public-api';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';
import { flipArgs, flipEnabled, flipFailure, flipHeaders, flipRpc } from '@/lib/diamond-flip/server';
import { uuidPattern } from '@/lib/earn-more/server';
import { adminDb } from '@/lib/admin/auth';
export const dynamic = 'force-dynamic';
const resultColumns = 'id,status,choice,outcome,wager::text,fee::text,payout::text,fee_bps,protocol_version,accepted_receipt,commitment,seed_reveal,client_seed,created_at,last_error';
function publicFlip(row: Record<string, unknown>) {
  return normalizeTimestamps({ ...row, feeBps: row.fee_bps, protocol: row.protocol_version, receipt: row.accepted_receipt });
}
function safeFailure(error: unknown) {
  const value = error as { databaseCode?: unknown; status?: unknown };
  return {
    databaseCode: typeof value?.databaseCode === 'string' && /^[A-Z0-9]{5,10}$/.test(value.databaseCode) ? value.databaseCode : 'UNKNOWN',
    status: typeof value?.status === 'number' ? value.status : null,
  };
}
function logSettlementDiagnostic(event: Record<string, unknown>, slow = false) {
  try {
    const writer = slow ? console.warn : console.info;
    writer('[diamond-flip-settlement]', event);
  } catch {
    // Diagnostics must never alter settlement or the response.
  }
}
type RoundResponse = { status: string; flip?: { id: string } };

export async function GET(request: Request) {
  const user = await requireUser(request).catch(() => null);
  if (!user) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers: flipHeaders });
  const url = new URL(request.url);
  const flipId = url.searchParams.get('flipId');
  if (flipId !== null) {
    if (!uuidPattern.test(flipId)) return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers: flipHeaders });
    const diagnosticId = crypto.randomUUID();
    const requestStartedAt = performance.now();
    try {
      await flipRpc('diamond_flip_budget',{p_user:user,p_kind:'status'});
      const query = `diamond_flip_flips?select=${resultColumns}&id=eq.${flipId}&user_id=eq.${user}`;
      const statusReadStartedAt = performance.now();
      const rows = await adminDb<Array<Record<string, unknown>>>(query);
      const statusReadMs = Math.round(performance.now() - statusReadStartedAt);
      if (!rows.length) return Response.json({ status: 'not_found' }, { headers: flipHeaders });
      const row = rows[0];
      const payload = { status: row.status, flip: row.status === 'completed' ? publicFlip(row) : undefined };
      const responseStartedAt = performance.now();
      const response = Response.json(payload, { headers: flipHeaders });
      const responseBuildMs = Math.round(performance.now() - responseStartedAt);
      if (row.status === 'completed' || statusReadMs >= 2500) logSettlementDiagnostic({
        event: 'status_result', diagnosticId, wagerCorrelationId: flipId,
        resultStatus: row.status, statusReadMs, responseBuildMs,
        requestDurationMs: Math.round(performance.now() - requestStartedAt),
      }, statusReadMs >= 2500);
      return response;
    } catch (error) {
      logSettlementDiagnostic({ event: 'status_request_failed', diagnosticId, wagerCorrelationId: flipId, ...safeFailure(error), requestDurationMs: Math.round(performance.now() - requestStartedAt) }, true);
      return flipFailure(error);
    }
  }
  const page = Number(url.searchParams.get('page') || '0');
  if (!Number.isInteger(page) || page < 0 || page > 10000) return Response.json({ code: 'INVALID_PAGE' }, { status: 400, headers: flipHeaders });
  try {
    await flipRpc('diamond_flip_budget',{p_user:user,p_kind:'history'});
    const result = await flipRpc<Record<string, unknown>>('diamond_flip_snapshot', { p_user: user, p_testing: false, p_page: page });
    if (!Number.isInteger(result.traderFeeBps) || !Number.isInteger(result.claimFeeBps)) throw new Error('Diamond Flip fee migration unavailable');
    return Response.json(normalizeTimestamps({ ...result, participationEnabled: flipEnabled(), stakeEnabled: process.env.STAKE_ENABLED === 'true' }), { headers: flipHeaders });
  } catch (error) { return flipFailure(error); }
}
export async function POST(request: Request) {
  const requestStartedAt = performance.now();
  if (!isAllowedMutationOrigin(request)) {
    const diagnosticId = crypto.randomUUID();
    console.warn('[diamond-flip-origin]', { diagnosticId, hasOrigin: Boolean(request.headers.get('origin')), hasHost: Boolean(request.headers.get('host')) });
    return Response.json({ code: 'INVALID_ORIGIN', message: 'Unable to verify this request. Please refresh the page and try again.', diagnosticId, requestProcessed: false }, { status: 403, headers: flipHeaders });
  }
  const user = await requireUser(request).catch(() => null);
  if (!user) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers: flipHeaders });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body.action !== 'string') return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers: flipHeaders });
  try {
    const budgetKind:Record<string,string>={prepare:'prepare',abandon:'abandon','claim-preview':'preview',mode:'preference',terms:'terms',view:'view',recover:'status'};
    if(budgetKind[body.action])await flipRpc('diamond_flip_budget',{p_user:user,p_kind:budgetKind[body.action]});
    if (body.action === 'terms' && typeof body.version === 'string' && body.version.length <= 50) {
      await flipRpc('diamond_flip_accept_terms', { p_user: user, p_version: body.version });
    } else if (body.action === 'claim-preview') {
      return Response.json(await flipRpc('diamond_flip_claim_preview', { p_user: user }), { headers: flipHeaders });
    } else if (body.action === 'claim' && typeof body.id === 'string' && uuidPattern.test(body.id)) {
      return Response.json(await flipRpc('diamond_flip_claim', { p_user: user, p_id: body.id }), { headers: flipHeaders });
    } else if (body.action === 'prepare') {
      return Response.json(await flipRpc('diamond_flip_prepare', { p_user: user, ...flipArgs() }), { headers: flipHeaders });
    } else if (body.action === 'abandon' && typeof body.id === 'string' && uuidPattern.test(body.id)) {
      return Response.json({ status: await flipRpc('diamond_flip_abandon', { p_user: user, p_id: body.id }) }, { headers: flipHeaders });
    } else if (body.action === 'recover' && typeof body.id === 'string' && uuidPattern.test(body.id)) {
      const diagnosticId = crypto.randomUUID();
      try {
        const result = await flipRpc<RoundResponse>('diamond_flip_recover_round', { p_user: user, p_id: body.id });
        logSettlementDiagnostic({
          event: 'round_recovery', diagnosticId, wagerCorrelationId: body.id,
          resultStatus: result.status, requestDurationMs: Math.round(performance.now() - requestStartedAt),
        });
        return Response.json(normalizeTimestamps(result), { headers: flipHeaders });
      } catch (error) {
        logSettlementDiagnostic({ event: 'round_recovery_failed', diagnosticId, wagerCorrelationId: body.id, ...safeFailure(error), requestDurationMs: Math.round(performance.now() - requestStartedAt) }, true);
        return flipFailure(error);
      }
    } else if (body.action === 'flip') {
      if (typeof body.id !== 'string' || !uuidPattern.test(body.id) || !['heads', 'tails'].includes(String(body.choice)) || typeof body.clientSeed !== 'string' || !/^[a-f0-9]{64}$/.test(body.clientSeed) || !Number.isInteger(body.feeBps) || Number(body.feeBps) < 0 || Number(body.feeBps) > 9900 || typeof body.wager !== 'string' || !/^\d{1,13}$/.test(body.wager)) return Response.json({ code: 'INVALID_WAGER' }, { status: 400, headers: flipHeaders });
      const diagnosticId = crypto.randomUUID();
      const startedAt = requestStartedAt;
      const acceptStartedAt = performance.now();
      const id = await flipRpc<string>('diamond_flip_accept', { p_user: user, p_id: body.id, p_wager: body.wager, p_choice: body.choice, p_client_seed: body.clientSeed, p_expected_fee_bps: body.feeBps, ...flipArgs() });
      const acceptMs = Math.round(performance.now() - acceptStartedAt);
      // Acceptance is already durable. A settlement failure must not masquerade as rejection.
      let finalizeFailure: ReturnType<typeof safeFailure> | null = null;
      let result: RoundResponse = { status: 'accepted' };
      const finalizeStartedAt = performance.now();
      try {
        const settled = await flipRpc<RoundResponse>('diamond_flip_recover_round', { p_user: user, p_id: id });
        if (settled.status !== 'completed' || settled.flip?.id !== id) throw new Error('Missing settled round');
        result = settled;
      } catch (error) { finalizeFailure = safeFailure(error); }
      const finalizeMs = Math.round(performance.now() - finalizeStartedAt);
      const pending = Boolean(finalizeFailure);
      const payload = normalizeTimestamps({ id, pending, ...result, ...(pending ? { diagnosticId } : {}) });
      const responseStartedAt = performance.now();
      const response = Response.json(payload, { status: pending ? 202 : 200, headers: flipHeaders });
      const responseBuildMs = Math.round(performance.now() - responseStartedAt);
      const event = {
        event: 'wager_post', diagnosticId, wagerCorrelationId: id,
        acceptMs, finalizeMs, responseBuildMs,
        requestDurationMs: Math.round(performance.now() - startedAt),
        finalizeOutcome: finalizeFailure ? 'failed' : 'completed',
        finalizeError: finalizeFailure,
      };
      logSettlementDiagnostic(event, Boolean(finalizeFailure || pending || event.requestDurationMs >= 2500));
      return response;
    } else if (body.action === 'mode') {
      if(typeof body.key!=='string'||!uuidPattern.test(body.key)||typeof body.auto!=='boolean'||typeof body.preferenceRevision!=='string'||!/^\d{1,18}$/.test(body.preferenceRevision))return Response.json({code:'INVALID_PREFERENCE_REQUEST'},{status:400,headers:flipHeaders});
      await flipRpc('diamond_flip_set_preference',{p_user:user,p_key:body.key,p_auto:body.auto,p_expected_revision:body.preferenceRevision});
    } else if (['deposit', 'withdraw'].includes(body.action)) {
      if (typeof body.key !== 'string' || !uuidPattern.test(body.key) || typeof body.amount !== 'string' || !/^\d{1,13}$/.test(body.amount) || typeof body.auto !== 'boolean') return Response.json({ code: 'INVALID_LIQUIDITY_REQUEST' }, { status: 400, headers: flipHeaders });
      await flipRpc('diamond_flip_liquidity', { p_user: user, p_key: body.key, p_action: body.action, p_amount: body.amount, p_auto: body.auto, ...flipArgs() });
    } else if (body.action === 'view' && typeof body.version === 'string' && uuidPattern.test(body.version)) {
      await flipRpc('diamond_flip_availability', { p_user: user, p_view: body.version, p_testing: false });
    } else return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers: flipHeaders });
    return Response.json({ ok: true }, { headers: flipHeaders });
  } catch (error) { return flipFailure(error); }
}
