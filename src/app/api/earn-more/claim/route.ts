import { gameRpc, gameUser, headers, fail, uuidPattern } from '@/lib/earn-more/server';
export async function POST(request: Request) {
  const userId = await gameUser(request);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const body = await request.json().catch(() => null) as { allocationId?: unknown; claimAll?: unknown } | null;
  if (body?.claimAll === true) {
    try { return Response.json(await gameRpc('prediction_claim_all', { p_user_id: userId }), { headers }); }
    catch (error) { return fail(error); }
  }
  if (!uuidPattern.test(String(body?.allocationId))) return Response.json({ code: 'INVALID_ALLOCATION' }, { status: 400, headers });
  try { return Response.json(await gameRpc('prediction_claim', { p_user_id: userId, p_allocation_id: body?.allocationId }), { headers }); }
  catch (error) { return fail(error); }
}
