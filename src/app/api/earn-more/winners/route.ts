import { maskPublicUsername } from '@/lib/leaderboard/privacy';
import { gameDb, gameUser, headers } from '@/lib/earn-more/server';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  if (!await gameUser(request)) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const params = new URL(request.url).searchParams;
  const page = params.get('page');
  const cursor = params.get('cursor');
  if (page !== null && (!/^(0|[1-9]\d{0,5})$/.test(page) || Number(page) > 0 && !cursor)) return Response.json({ code: 'INVALID_CURSOR' }, { status: 400, headers });
  let cursorCreatedAt: string | null = null;
  let cursorId: string | null = null;
  if (cursor) {
    try {
      const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { createdAt?: unknown; id?: unknown };
      if (typeof parsed.createdAt !== 'string' || !Number.isFinite(Date.parse(parsed.createdAt)) || typeof parsed.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.id)) throw new Error();
      cursorCreatedAt = parsed.createdAt; cursorId = parsed.id;
    } catch { return Response.json({ code: 'INVALID_CURSOR' }, { status: 400, headers }); }
  }
  try {
    const query = new URLSearchParams({ select: 'id,amount,claimed_at,round_id,user_id,created_at,prediction_rounds!inner(status,completed_at)', 'prediction_rounds.status': 'eq.completed', order: 'created_at.desc,id.desc', limit: '21' });
    if (cursorCreatedAt && cursorId) query.set('or', `(created_at.lt.${cursorCreatedAt},and(created_at.eq.${cursorCreatedAt},id.lt.${cursorId}))`);
    const rows = await gameDb<Array<{ id: string; amount: string; claimed_at: string | null; round_id: string; user_id: string; created_at: string; prediction_rounds: { status: string; completed_at: string } }>>(`prediction_allocations?${query.toString()}`);
    const pageRows = rows.slice(0, 20);
    const users = [...new Set(pageRows.map((r) => r.user_id))];
    const profiles = users.length ? await gameDb<Array<{ user_id: string; username: string }>>(`profiles?select=user_id,username&user_id=in.(${users.join(',')})`) : [];
    const names = new Map(profiles.map((p) => [p.user_id, p.username]));
    const last = pageRows.at(-1);
    const nextCursor = rows.length > 20 && last ? Buffer.from(JSON.stringify({ createdAt: last.created_at, id: last.id })).toString('base64url') : null;
    return Response.json({ winners: pageRows.map((r) => ({ username: maskPublicUsername(names.get(r.user_id) ?? 'user'), roundId: r.round_id, amount: r.amount, status: r.claimed_at ? 'Claimed' : 'Won / Unclaimed', completedAt: r.prediction_rounds.completed_at })), nextCursor, hasMore: Boolean(nextCursor) }, { headers });
  } catch { return Response.json({ code: 'WINNERS_UNAVAILABLE' }, { status: 503, headers }); }
}
