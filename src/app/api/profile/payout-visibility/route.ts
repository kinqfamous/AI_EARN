import { profileRpc } from '@/lib/profile-api';
export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  try { const enabled = await profileRpc<boolean>(request, 'get_my_payout_visibility', {}); if (enabled === null) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers }); return Response.json({ enabled }, { headers }); }
  catch { return Response.json({ code: 'PROFILE_UNAVAILABLE' }, { status: 503, headers }); }
}
export async function PATCH(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  let body: { enabled?: unknown };
  try { body = await request.json(); } catch { return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers }); }
  if (typeof body.enabled !== 'boolean') return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers });
  try { const enabled = await profileRpc<boolean>(request, 'set_public_payout_visibility', { p_enabled: body.enabled }); if (enabled === null) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers }); return Response.json({ enabled }, { headers }); }
  catch { return Response.json({ code: 'PROFILE_UPDATE_REJECTED' }, { status: 503, headers }); }
}
