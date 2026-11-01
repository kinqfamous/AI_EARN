import { requireUser, supabasePublicApiConfig } from '@/lib/public-api';
import { getFinancialOperationBlockResponse } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'no-store, max-age=0' };
  const config = supabasePublicApiConfig();
  if (!config.configured) return Response.json({ code: 'DATABASE_NOT_CONFIGURED', message: 'Referral claims are temporarily unavailable.' }, { status: 503, headers });
  const userId = await requireUser(request).catch(() => null);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED', message: 'Sign in to claim referral rewards.' }, { status: 401, headers });
  const blocked = await getFinancialOperationBlockResponse(userId);
  if (blocked) return blocked;
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return Response.json({ code: 'AUTH_REQUIRED', message: 'Sign in to claim referral rewards.' }, { status: 401, headers });

  try {
    const response = await fetch(`${config.supabaseUrl}/rest/v1/rpc/claim_referral_rewards`, {
      method: 'POST',
      headers: { apikey: config.serviceKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{}', cache: 'no-store', redirect: 'error',
    });
    const result = await response.json().catch(() => ({})) as { claimed?: boolean; diamonds?: string; message?: string; code?: string; details?: string };
    if (!response.ok) {
      const message = result.message || '';
      if (/No claimable referral rewards/i.test(message)) return Response.json({ code: 'NO_CLAIMABLE_REWARDS', message: 'There are no referral rewards available to claim.' }, { status: 409, headers });
      if (/Verified account required/i.test(message)) return Response.json({ code: 'ACCOUNT_NOT_ELIGIBLE', message: 'Verify your account before claiming referral rewards.' }, { status: 403, headers });
      if (/Authentication required/i.test(message)) return Response.json({ code: 'AUTH_REQUIRED', message: 'Sign in to claim referral rewards.' }, { status: 401, headers });
      return Response.json({ code: 'CLAIM_FAILED', message: 'Referral rewards could not be claimed. Please try again.' }, { status: 503, headers });
    }
    return Response.json(result, { headers });
  } catch {
    return Response.json({ code: 'CLAIM_FAILED', message: 'Referral rewards could not be claimed. Please try again.' }, { status: 503, headers });
  }
}
