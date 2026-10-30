import { databaseRpc, supabasePublicApiConfig } from '@/lib/public-api';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };
export async function GET(request: Request) {
  if (!supabasePublicApiConfig().configured) return Response.json({ code: 'DATABASE_NOT_CONFIGURED', items: [] }, { status: 503, headers });
  const url = new URL(request.url); const period = url.searchParams.get('period') ?? 'all_time';
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 25)));
  const offset = Math.min(10000, Math.max(0, Number(url.searchParams.get('offset') ?? 0)));
  if (!['all_time','daily','weekly','monthly'].includes(period) || !Number.isInteger(limit) || !Number.isInteger(offset)) return Response.json({ code: 'INVALID_QUERY' }, { status: 400, headers });
  try { return Response.json({ items: await databaseRpc('get_public_leaderboard', { p_period: period, p_limit: limit, p_offset: offset }), updatedAt: new Date().toISOString() }, { headers }); }
  catch { return Response.json({ code: 'LEADERBOARD_UNAVAILABLE' }, { status: 503, headers }); }
}
