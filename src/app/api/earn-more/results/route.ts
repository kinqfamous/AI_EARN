import { gameDb, gameUser, headers } from '@/lib/earn-more/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!await gameUser(request)) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const page = Math.max(0, Math.min(10000, Number.parseInt(new URL(request.url).searchParams.get('page') ?? '0', 10) || 0));
  try {
    const rows = await gameDb<Array<{ id: string; opens_at: string; completed_at: string; winning_number: number; number_min: number; number_max: number; seed_commitment: string; seed_reveal: string; draw_counter: number }>>(
      `prediction_rounds?select=id,opens_at,completed_at,winning_number,number_min,number_max,seed_commitment,seed_reveal,draw_counter&status=eq.completed&order=completed_at.desc,id.desc&limit=6&offset=${page * 5}`,
    );
    const rounds = rows.slice(0, 5);
    const settlements = rounds.length ? await gameDb<Array<{ round_id: string; winning_entries: number }>>(
      `prediction_settlements?select=round_id,winning_entries&round_id=in.(${rounds.map((round) => round.id).join(',')})`,
    ) : [];
    const winningEntries = new Map(settlements.map((item) => [item.round_id, item.winning_entries]));
    return Response.json({ results: rounds.map((round) => ({ ...round, winningEntries: winningEntries.get(round.id) ?? null })), page, hasNext: rows.length > 5 }, { headers });
  } catch { return Response.json({ code: 'RESULTS_UNAVAILABLE' }, { status: 503, headers }); }
}
