import { databaseRpc, supabasePublicApiConfig } from '@/lib/public-api';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!supabasePublicApiConfig().configured) return Response.json({ code: 'DATABASE_NOT_CONFIGURED', items: [] }, { status: 503, headers });
  const limit = Math.min(100, Math.max(1, Number(new URL(request.url).searchParams.get('limit') ?? 20)));
  if (!Number.isInteger(limit)) return Response.json({ code: 'INVALID_QUERY' }, { status: 400, headers });
  try {
    const [items, totals, diamondTotals] = await Promise.all([
      databaseRpc('get_public_payout_feed', { p_limit: limit }),
      databaseRpc<{ totalPaidUsdcBaseUnits: string; payoutCount: string }>('get_public_payout_totals', {}).catch(() => null),
      databaseRpc<{ totalDiamondsMinted: string; totalDiamondsBurned: string }>('get_public_diamond_totals', {}).catch(() => null),
    ]);
    return Response.json({ items, totals, diamondTotals }, { headers });
  }
  catch { return Response.json({ code: 'PAYOUTS_UNAVAILABLE' }, { status: 503, headers }); }
}
