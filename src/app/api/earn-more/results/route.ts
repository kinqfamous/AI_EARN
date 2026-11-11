import { gameDb, gameUser, headers, uuidPattern } from '@/lib/earn-more/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!await gameUser(request)) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const query = new URL(request.url).searchParams;
  const roundId = query.get('roundId');
  if (roundId && !uuidPattern.test(roundId)) return Response.json({ code: 'INVALID_ROUND' }, { status: 400, headers });
  const page = Math.max(0, Math.min(10000, Number.parseInt(query.get('page') ?? '0', 10) || 0));
  try {
    if (roundId) {
      const round = await gameDb<Array<{ id: string; opens_at: string; completed_at: string; winning_number: number; number_min: number; number_max: number; seed_commitment: string; seed_reveal: string; draw_counter: number }>>(
        `prediction_rounds?select=id,opens_at,completed_at,winning_number,number_min,number_max,seed_commitment,seed_reveal,draw_counter&id=eq.${roundId}&status=eq.completed&limit=1`,
      );
      if (!round[0]) return Response.json({ code: 'RESULT_NOT_FOUND' }, { status: 404, headers });
      const settlement = await gameDb<Array<{ winning_entries: number }>>(
        `prediction_settlements?select=winning_entries&round_id=eq.${roundId}&limit=1`,
      );
      return Response.json({ results: [{ ...round[0], winningEntries: settlement[0]?.winning_entries ?? null }], page: 0, hasNext: false }, { headers });
    }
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
