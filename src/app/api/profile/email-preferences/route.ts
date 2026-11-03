import { adminDb, adminRpc, getVerifiedSession, noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers: noStoreHeaders() });
  try {
    const rows = await adminDb<Array<{ marketing_opt_in: boolean; consent_at: string | null; consent_source: string | null; unsubscribed_at: string | null }>>(`email_preferences?select=marketing_opt_in,consent_at,consent_source,unsubscribed_at&user_id=eq.${session.userId}&limit=1`);
    return Response.json({ marketingOptIn: rows[0]?.marketing_opt_in ?? false, consentAt: rows[0]?.consent_at ?? null, consentSource: rows[0]?.consent_source ?? null, unsubscribedAt: rows[0]?.unsubscribed_at ?? null, verifiedEmail: true }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'EMAIL_PREFERENCES_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}

export async function PUT(request: Request) {
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { marketingOptIn?: unknown } | null;
  if (!body || typeof body.marketingOptIn !== 'boolean') return Response.json({ code: 'INVALID_PREFERENCE' }, { status: 400, headers: noStoreHeaders() });
  try {
    const result = await adminRpc<{ marketingOptIn: boolean; consentAt: string | null; unsubscribedAt: string | null; consentSource: string | null }>('set_marketing_email_preference', { p_user_id: session.userId, p_enabled: body.marketingOptIn });
    return Response.json({ ...result, verifiedEmail: true }, { headers: noStoreHeaders() });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('MARKETING_SUPPRESSED')) return Response.json({ code: 'MARKETING_SUPPRESSED' }, { status: 409, headers: noStoreHeaders() });
    if (message.includes('VERIFIED_EMAIL_REQUIRED')) return Response.json({ code: 'VERIFIED_EMAIL_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
    return Response.json({ code: 'EMAIL_PREFERENCES_SAVE_FAILED' }, { status: 503, headers: noStoreHeaders() });
  }
}
