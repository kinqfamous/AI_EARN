import { profileRpc } from '@/lib/profile-api';
export async function PATCH(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  let body: { username?: unknown };
  try { body = await request.json(); } catch { return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers }); }
  if (typeof body.username !== 'string' || body.username.length > 64) return Response.json({ code: 'INVALID_USERNAME' }, { status: 400, headers });
  try { const username = await profileRpc<string>(request, 'set_profile_username', { p_username: body.username }); if (username === null) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers }); return Response.json({ username }, { headers }); }
  catch { return Response.json({ code: 'USERNAME_TAKEN_OR_INVALID' }, { status: 409, headers }); }
}
