import { monitorFraudAttempt } from '@/lib/fraud/automatic';
import { logPaymentConfigurationFailure, paymentConfiguration, paymentConfigurationIssues } from '@/lib/payments/config';
import { databaseRpc, requireUser } from '@/lib/public-api';
import { getFinancialOperationBlockResponse } from '@/lib/admin/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const configurationIssues = paymentConfigurationIssues();
  if (configurationIssues.length) {
    logPaymentConfigurationFailure('/api/payments/create-intent', configurationIssues);
    return Response.json({ code: 'PAYMENTS_NOT_CONFIGURED' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  const user = await requireUser(request);
  if (!user) return Response.json({ code: 'SIGN_IN_REQUIRED' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  const blocked = await getFinancialOperationBlockResponse(user);
  if (blocked) return blocked;
  const body = await request.json().catch(() => null) as { planId?: unknown; idempotencyKey?: unknown; promoCode?: unknown } | null;
  if (!body || typeof body.planId !== 'string' || !['starter','basic','pro','business','elite'].includes(body.planId) ||
      typeof body.idempotencyKey !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.idempotencyKey) ||
      (body.promoCode !== undefined && (typeof body.promoCode !== 'string' || body.promoCode.length > 80))) {
    return Response.json({ code: 'INVALID_PAYMENT_REQUEST' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const config = paymentConfiguration();
  const minutes = Number.isInteger(config.intentExpiryMinutes) ? Math.min(180, Math.max(5, config.intentExpiryMinutes)) : 60;
  try {
    const intent = await databaseRpc<Record<string, unknown>>('create_usdc_payment_intent_with_promotion', {
      p_user_id: user, p_plan_id: body.planId, p_receiving_wallet: config.receivingWallet,
      p_receiving_token_account: config.receivingTokenAccount, p_expiry_minutes: minutes, p_idempotency_key: body.idempotencyKey,
      p_promo_code: typeof body.promoCode === 'string' && body.promoCode.trim() ? body.promoCode.trim() : null,
    });
    return Response.json({ intent }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof Error && error.message === 'PLAN_ALREADY_SUBSCRIBED') {
      return Response.json({ code: 'PLAN_ALREADY_SUBSCRIBED', message: 'You already have an active subscription to this plan.' }, { status: 409, headers: { 'Cache-Control': 'no-store' } });
    }
    if (error && typeof error === 'object' && 'status' in error && [400, 409].includes(Number(error.status))) {
      await monitorFraudAttempt(user, { type: 'payment_invoice_key', ref: body.idempotencyKey, planId: body.planId });
    }
    const errorCode = error instanceof Error && ['DATABASE_NOT_CONFIGURED', 'DATABASE_UNAVAILABLE'].includes(error.message)
      ? error.message
      : 'UNEXPECTED_ERROR';
    const status = error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : null;
    console.error(JSON.stringify({ event: 'payment_intent_creation_failed', errorCode, httpStatus: status }));
    return Response.json({ code: 'PAYMENT_REQUEST_FAILED' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
