import { paymentConfiguration, paymentServiceReady } from '@/lib/payments/config';
import { databaseRpc, requireUser } from '@/lib/public-api';
import { getFinancialOperationBlockResponse } from '@/lib/admin/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  if (!paymentServiceReady()) {
    return Response.json({ code: 'PAYMENTS_NOT_CONFIGURED' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  const user = await requireUser(request);
  if (!user) return Response.json({ code: 'SIGN_IN_REQUIRED' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  const blocked = await getFinancialOperationBlockResponse(user);
  if (blocked) return blocked;
  const body = await request.json().catch(() => null) as { planId?: unknown; idempotencyKey?: unknown } | null;
  if (!body || typeof body.planId !== 'string' || !['starter','basic','pro','business','elite'].includes(body.planId) ||
      typeof body.idempotencyKey !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.idempotencyKey)) {
    return Response.json({ code: 'INVALID_PAYMENT_REQUEST' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const config = paymentConfiguration();
  const minutes = Number.isInteger(config.intentExpiryMinutes) ? Math.min(180, Math.max(5, config.intentExpiryMinutes)) : 60;
  try {
    const intent = await databaseRpc<Record<string, unknown>>('create_usdc_payment_intent', {
      p_user_id: user, p_plan_id: body.planId, p_receiving_wallet: config.receivingWallet,
      p_receiving_token_account: config.receivingTokenAccount, p_expiry_minutes: minutes, p_idempotency_key: body.idempotencyKey,
    });
    return Response.json({ intent }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch { return Response.json({ code: 'PAYMENT_REQUEST_FAILED' }, { status: 503, headers: { 'Cache-Control': 'no-store' } }); }
}
