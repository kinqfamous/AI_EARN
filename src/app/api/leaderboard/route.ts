import { databaseRpc, supabasePublicApiConfig } from '@/lib/public-api';
export const dynamic = 'force-dynamic';
// Public and user-independent data: let the edge collapse bursts for the same
// URL. The published ranking may be at most 90 seconds stale; this never
// affects wallets, settlement, or any financial write.
const headers = { 'Cache-Control': 'public, s-maxage=20, stale-while-revalidate=70' };
export async function GET(request: Request) {
  if (!supabasePublicApiConfig().configured) return Response.json({ code: 'DATABASE_NOT_CONFIGURED', items: [] }, { status: 503, headers });
  const url = new URL(request.url); const period = url.searchParams.get('period') ?? 'all_time';
  const limit = Math.min(99, Math.max(1, Number(url.searchParams.get('limit') ?? 25)));
  const offset = Number(url.searchParams.get('offset') ?? 0);
  if (!['all_time','daily','weekly','monthly'].includes(period) || !Number.isInteger(limit) || !Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647) return Response.json({ code: 'INVALID_QUERY' }, { status: 400, headers });
  try {
    const rows = await databaseRpc<Array<Record<string, unknown>>>('get_public_leaderboard', { p_period: period, p_limit: limit + 1, p_offset: offset });
    return Response.json({ items: rows.slice(0, limit), hasMore: rows.length > limit, updatedAt: new Date().toISOString() }, { headers });
  }
  catch { return Response.json({ code: 'LEADERBOARD_UNAVAILABLE' }, { status: 503, headers }); }
}
