import { gameDb, gameUser, headers } from '@/lib/earn-more/server';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const userId = await gameUser(request);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const page = Math.max(0, Math.min(10000, Number.parseInt(new URL(request.url).searchParams.get('page') ?? '0', 10) || 0));
  try {
    const entries = await gameDb<Array<Record<string, unknown>>>(`prediction_entries?select=id,round_id,number,stake,created_at,prediction_rounds(id,status,winning_number,number_min,number_max,number_options,closes_at,pool,fee_bps,seed_commitment,seed_reveal,draw_counter),prediction_allocations(id,amount,claimed_at),prediction_refunds(amount,reason)&user_id=eq.${userId}&order=created_at.desc&limit=20&offset=${page*20}`);
    return Response.json({ entries, page, hasMore: entries.length === 20 }, { headers });
  } catch { return Response.json({ code: 'HISTORY_UNAVAILABLE' }, { status: 503, headers }); }
}
