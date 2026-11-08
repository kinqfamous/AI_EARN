import { gameDb, gameRpc, gameUser, headers, uuidPattern } from '@/lib/earn-more/server';
import { maskPublicUsername } from '@/lib/leaderboard/privacy';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: { roundId: string } }) {
  if (!await gameUser(request)) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const roundId = params.roundId;
  if (!uuidPattern.test(roundId)) return Response.json({ code: 'INVALID_ROUND' }, { status: 400, headers });
  const rawPage = new URL(request.url).searchParams.get('page') ?? '0';
  const rawCursor = new URL(request.url).searchParams.get('cursor');
  if (!/^(0|[1-9]\d{0,6})$/.test(rawPage) || Number(rawPage) > 0 && !rawCursor) return Response.json({ code: 'INVALID_PAGE' }, { status: 400, headers });
  const page = Number(rawPage);
  const pageSize = 20;
  let afterAmount: string | null = null;
  let afterUserId: string | null = null;
  if (rawCursor) {
    try {
      const parsed = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8')) as { amount?: unknown; userId?: unknown };
      if (typeof parsed.amount !== 'string' || !/^[1-9]\d*$/.test(parsed.amount) || !Number.isSafeInteger(Number(parsed.amount)) || typeof parsed.userId !== 'string' || !uuidPattern.test(parsed.userId)) throw new Error();
      afterAmount = parsed.amount;
      afterUserId = parsed.userId;
    } catch { return Response.json({ code: 'INVALID_CURSOR' }, { status: 400, headers }); }
  }
  try {
    const rows = await gameRpc<Array<{ user_id: string; amount: string; all_claimed: boolean }>>(
      'prediction_round_winners_page', { p_round_id: roundId, p_limit: pageSize + 1, p_after_amount: afterAmount, p_after_user_id: afterUserId },
    );
    const pageRows = rows.slice(0, pageSize);
    const profiles = pageRows.length ? await gameDb<Array<{ user_id: string; username: string }>>(
      `profiles?select=user_id,username&user_id=in.(${pageRows.map((row) => row.user_id).join(',')})`,
    ) : [];
    const usernames = new Map(profiles.map((profile) => [profile.user_id, profile.username]));
    const last = pageRows.at(-1);
    const nextCursor = rows.length > pageSize && last
      ? Buffer.from(JSON.stringify({ amount: last.amount, userId: last.user_id })).toString('base64url')
      : null;
    return Response.json({
      winners: pageRows.map((row) => ({ username: maskPublicUsername(usernames.get(row.user_id) ?? 'user'), amount: row.amount, status: row.all_claimed ? 'Claimed' : 'Won' })),
      page, pageSize, hasMore: Boolean(nextCursor), nextCursor,
    }, { headers });
  } catch { return Response.json({ code: 'WINNERS_UNAVAILABLE' }, { status: 503, headers }); }
}
