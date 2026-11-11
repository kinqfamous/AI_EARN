import { gameRpc, gameUser, headers, fail, uuidPattern } from '@/lib/earn-more/server';

async function retryWinnerNotifications() {
  try { await gameRpc('prediction_notify_claimed_winners', {}); }
  catch { console.error(JSON.stringify({ job: 'prediction-winner-notification', outcome: 'retry_pending' })); }
}

export async function POST(request: Request) {
  const userId = await gameUser(request);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const body = await request.json().catch(() => null) as { allocationId?: unknown; claimAll?: unknown } | null;
  if (body?.claimAll === true) {
    try {
      const result = await gameRpc('prediction_claim_all', { p_user_id: userId });
      await retryWinnerNotifications();
      return Response.json(result, { headers });
    }
    catch (error) { return fail(error); }
  }
  if (!uuidPattern.test(String(body?.allocationId))) return Response.json({ code: 'INVALID_ALLOCATION' }, { status: 400, headers });
  try {
    const result = await gameRpc('prediction_claim', { p_user_id: userId, p_allocation_id: body?.allocationId });
    await retryWinnerNotifications();
    return Response.json(result, { headers });
  }
  catch (error) { return fail(error); }
}
