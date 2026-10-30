import { createHash } from 'node:crypto';
import { databaseRpc, supabasePublicApiConfig } from '@/lib/public-api';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!supabasePublicApiConfig().configured) return Response.json({ code: 'DATABASE_NOT_CONFIGURED' }, { status: 503, headers });
  const name = new URL(request.url).searchParams.get('username') ?? '';
  if (name.length > 64) return Response.json({ valid: false, available: false }, { status: 400, headers });
  const ip = request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const ipHash = createHash('sha256').update(ip).digest('hex');
  try {
    const allowed = await databaseRpc<boolean>('allow_username_availability_check', { p_ip_hash: ipHash });
    if (!allowed) return Response.json({ code: 'RATE_LIMITED' }, { status: 429, headers });
    return Response.json(await databaseRpc('check_username_availability', { p_username: name }), { headers });
  } catch { return Response.json({ code: 'USERNAME_CHECK_UNAVAILABLE' }, { status: 503, headers }); }
}
