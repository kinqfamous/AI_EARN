import { profileRpc } from '@/lib/profile-api';
import { getVerifiedSession } from '@/lib/admin/auth';
export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  let body: { referralCode?: unknown };
  try { body = await request.json(); } catch { return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers }); }
  if (typeof body.referralCode !== 'string' || body.referralCode.length > 32) return Response.json({ code: 'INVALID_CODE' }, { status: 400, headers });
  try { const result = await profileRpc<{ attributed: boolean; reason: string }>(request, 'commit_referral_attribution', { p_referral_code: body.referralCode }); if (result === null) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers }); return Response.json(result, { headers }); }
  catch { return Response.json({ code: 'ATTRIBUTION_UNAVAILABLE' }, { status: 503, headers }); }
}
