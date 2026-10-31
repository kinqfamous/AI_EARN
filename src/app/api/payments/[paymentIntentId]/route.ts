import { logPaymentConfigurationFailure, paymentConfigurationIssues } from '@/lib/payments/config';
import { requireUser } from '@/lib/public-api';
import { adminDb } from '@/lib/admin/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ paymentIntentId: string }> }) {
  const configurationIssues = paymentConfigurationIssues();
  if (configurationIssues.length) {
    logPaymentConfigurationFailure('/api/payments/[paymentIntentId]', configurationIssues);
    return Response.json({ code: 'PAYMENTS_NOT_CONFIGURED' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  const userId = await requireUser(request);
  if (!userId) return Response.json({ code: 'SIGN_IN_REQUIRED' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  const { paymentIntentId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(paymentIntentId)) return Response.json({ code: 'NOT_FOUND' }, { status: 404 });
  try {
    const rows = await adminDb<Array<Record<string, unknown>>>(
      `payment_intents?select=id,plan_id,amount_usdc_base_units,receiving_wallet,receiving_token_account,status,created_at,expires_at,regular_price_usd_cents,discount_amount_usd_cents,final_price_usd_cents,promotion_snapshot&id=eq.${paymentIntentId}&user_id=eq.${userId}&limit=1`);
    return rows[0] ? Response.json({ intent: rows[0] }, { headers: { 'Cache-Control': 'no-store' } }) : Response.json({ code: 'NOT_FOUND' }, { status: 404 });
  } catch { return Response.json({ code: 'PAYMENT_STATUS_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'no-store' } }); }
}
