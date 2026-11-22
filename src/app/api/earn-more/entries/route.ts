import { monitorFraudAttempt } from '@/lib/fraud/automatic';
import { getFinancialOperationBlockResponse } from '@/lib/admin/auth';
import { gameEnabled, gameRpc, gameUser, headers, fail, uuidPattern } from '@/lib/earn-more/server';
export async function POST(request: Request) {
  const userId = await gameUser(request);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  if (!gameEnabled()) return Response.json({ code: 'PREDICTION_DISABLED' }, { status: 403, headers });
  const block = await getFinancialOperationBlockResponse(userId);
  if (block) return block;
  const body = await request.json().catch(() => null) as { roundId?: unknown; entries?: unknown } | null;
  const entries = body?.entries;
  if (!uuidPattern.test(String(body?.roundId)) || !Array.isArray(entries) || entries.length < 1 || entries.length > 100 || !entries.every((e) => e && Number.isSafeInteger(e.number) && uuidPattern.test(e.key))) return Response.json({ code: 'INVALID_ENTRIES' }, { status: 400, headers });
  try {
    const result = await gameRpc('prediction_enter', { p_user_id: userId, p_round_id: body?.roundId, p_numbers: entries.map((e) => e.number), p_keys: entries.map((e) => e.key) });
    return Response.json(result, { headers });
  } catch (error) {
    if (error instanceof Error && error.message === 'Idempotency key conflict') {
      await monitorFraudAttempt(userId, {
        type: 'prediction_wager', ref: String(body?.roundId), entries: entries.map(({ key, number }) => ({ key, number })),
      });
    }
    return fail(error);
  }
}
