import { gameEnabled, gameRpc, gameUser, headers, fail } from '@/lib/earn-more/server';
export async function POST(request: Request) {
  const userId = await gameUser(request);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  if (!gameEnabled()) return Response.json({ code: 'PREDICTION_DISABLED' }, { status: 403, headers });
  const body = await request.json().catch(() => null) as { version?: unknown; accepted?: unknown } | null;
  if (body?.accepted !== true || typeof body.version !== 'string') return Response.json({ code: 'EXPLICIT_ACCEPTANCE_REQUIRED' }, { status: 400, headers });
  try { await gameRpc('prediction_accept_terms', { p_user_id: userId, p_version: body.version }); return Response.json({ accepted: true }, { headers }); }
  catch (error) { return fail(error); }
}
