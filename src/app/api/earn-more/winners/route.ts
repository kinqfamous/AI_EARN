import { maskPublicUsername } from '@/lib/leaderboard/privacy';
import { gameDb, gameUser, headers } from '@/lib/earn-more/server';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  if (!await gameUser(request)) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const page = Math.max(0, Math.min(10000, Number.parseInt(new URL(request.url).searchParams.get('page') ?? '0', 10) || 0));
  try {
    const rows = await gameDb<Array<{ id: string; amount: string; claimed_at: string | null; round_id: string; user_id: string; prediction_rounds: { status: string; completed_at: string } }>>(`prediction_allocations?select=id,amount,claimed_at,round_id,user_id,prediction_rounds!inner(status,completed_at)&prediction_rounds.status=eq.completed&order=created_at.desc&limit=20&offset=${page*20}`);
    const users = [...new Set(rows.map((r) => r.user_id))];
    const profiles = users.length ? await gameDb<Array<{ user_id: string; username: string }>>(`profiles?select=user_id,username&user_id=in.(${users.join(',')})`) : [];
    const names = new Map(profiles.map((p) => [p.user_id, p.username]));
    return Response.json({ winners: rows.map((r) => ({ username: maskPublicUsername(names.get(r.user_id) ?? 'user'), roundId: r.round_id, amount: r.amount, status: r.claimed_at ? 'Claimed' : 'Won / Unclaimed', completedAt: r.prediction_rounds.completed_at })), page, hasMore: rows.length === 20 }, { headers });
  } catch { return Response.json({ code: 'WINNERS_UNAVAILABLE' }, { status: 503, headers }); }
}
