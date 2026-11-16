import { adminDb, adminRpc, getManagementContext, getVerifiedSession, noStoreHeaders } from '@/lib/admin/auth';
import { primaryAdminEmailMatches } from '@/lib/admin/permissions';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    const context = await getManagementContext(request);
    if (context) return Response.json({ role: context.role, aal2: context.aal2 }, { headers: noStoreHeaders() });
    const session = await getVerifiedSession(request);
    if (!session) return Response.json({ role: null, bootstrapAvailable: false }, { status: 401, headers: noStoreHeaders() });
    const configuredEmail = (process.env.AI_EARN_ADMIN_EMAIL || '').trim().toLowerCase();
    const matches = Boolean(session && primaryAdminEmailMatches(session.email, configuredEmail));
    if (!matches) return Response.json({ role: null, bootstrapAvailable: false }, { headers: noStoreHeaders() });
    const existing = await adminDb<Array<{ user_id: string }>>('admin_staff_roles?select=user_id&role=eq.super_admin').catch(() => null);
    return Response.json({ role: null, bootstrapAvailable: Boolean(matches && existing && existing.length === 0) }, { status: session ? 200 : 401, headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'MANAGEMENT_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}

export async function POST(request: Request) {
  const session = await getVerifiedSession(request);
  const configuredEmail = (process.env.AI_EARN_ADMIN_EMAIL || '').trim().toLowerCase();
  if (!session || !primaryAdminEmailMatches(session.email, configuredEmail)) return Response.json({ code: 'PRIMARY_ADMIN_EMAIL_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  try {
    await adminRpc('admin_bootstrap_primary', { p_user_id: session.userId, p_email: session.email });
    return Response.json({ role: 'super_admin' }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'BOOTSTRAP_UNAVAILABLE_OR_ALREADY_USED' }, { status: 409, headers: noStoreHeaders() }); }
}
