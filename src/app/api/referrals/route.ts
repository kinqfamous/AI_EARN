import { profileRpc } from '@/lib/profile-api';
import { requireUser, supabasePublicApiConfig } from '@/lib/public-api';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store, max-age=0' };
  if (!supabasePublicApiConfig().configured) {
    return Response.json({ code: 'DATABASE_NOT_CONFIGURED', message: 'Referral data is temporarily unavailable. Contact support if this continues.' }, { status: 503, headers });
  }
  const userId = await requireUser(request).catch(() => null);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED', message: 'Sign in to view your referral dashboard.' }, { status: 401, headers });
  try {
    const result = await profileRpc<Record<string, unknown>>(request, 'get_referral_dashboard', {});
    if (!result) return Response.json({ code: 'AUTH_REQUIRED', message: 'Sign in to view your referral dashboard.' }, { status: 401, headers });
    return Response.json(result, { headers });
  } catch {
    return Response.json({ code: 'REFERRAL_DATA_UNAVAILABLE', message: 'Referral data could not be loaded. Confirm the referral database migration is installed.' }, { status: 503, headers });
  }
}
