import { adminRpc, getVerifiedSession, noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers: noStoreHeaders() });
  try {
    await adminRpc('record_authenticated_user_activity', { p_user_id: session.userId });
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  } catch {
    return Response.json({ code: 'ACTIVITY_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() });
  }
}
