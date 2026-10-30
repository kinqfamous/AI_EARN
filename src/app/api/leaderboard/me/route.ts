import { profileRpc } from '@/lib/profile-api';
import { requireUser, supabasePublicApiConfig } from '@/lib/public-api';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!supabasePublicApiConfig().configured) return Response.json({ code: 'DATABASE_NOT_CONFIGURED' }, { status: 503, headers });
  const userId = await requireUser(request).catch(() => null);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  try { const result = await profileRpc(request, 'get_my_leaderboard', {}); return Response.json(result, { headers }); }
  catch { return Response.json({ code: 'PROFILE_UNAVAILABLE' }, { status: 503, headers }); }
}
