import { gameDb, gameUser, headers } from '@/lib/earn-more/server';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const userId = await gameUser(request);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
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
    const query = new URLSearchParams({
      select: 'id,round_id,number,stake,created_at,prediction_rounds(id,status,winning_number,number_min,number_max,number_options,opens_at,closes_at,pool,fee_bps,seed_commitment,seed_reveal,draw_counter),prediction_allocations(id,amount,claimed_at),prediction_refunds(amount,reason)',
      user_id: `eq.${userId}`, order: 'created_at.desc,id.desc', limit: '21',
    });
    if (cursorCreatedAt && cursorId) query.set('or', `(created_at.lt.${cursorCreatedAt},and(created_at.eq.${cursorCreatedAt},id.lt.${cursorId}))`);
    const rows = await gameDb<Array<Record<string, unknown> & { id: string; created_at: string }>>(`prediction_entries?${query.toString()}`);
    const entries = rows.slice(0, 20);
    const last = entries.at(-1);
    const nextCursor = rows.length > 20 && last ? Buffer.from(JSON.stringify({ createdAt: last.created_at, id: last.id })).toString('base64url') : null;
    return Response.json({ entries, nextCursor, hasMore: Boolean(nextCursor) }, { headers });
  } catch { return Response.json({ code: 'HISTORY_UNAVAILABLE' }, { status: 503, headers }); }
}
