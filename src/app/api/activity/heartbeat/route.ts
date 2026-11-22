import { adminRpc, getVerifiedSession, noStoreHeaders } from '@/lib/admin/auth';

import { monitorAuthenticatedActivity } from '@/lib/fraud/automatic';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers: noStoreHeaders() });
  try {
    await Promise.all([
      adminRpc('record_authenticated_user_activity', { p_user_id: session.userId }),
      monitorAuthenticatedActivity(request, session.userId),
    ]);
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  } catch {
    return Response.json({ code: 'ACTIVITY_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() });
  }
}
