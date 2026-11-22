import { monitorFraudAttempt } from '@/lib/fraud/automatic';
import { databaseRpc, requireUser } from '@/lib/public-api';
import { logPaymentConfigurationFailure, paymentConfiguration, paymentConfigurationIssues } from '@/lib/payments/config';
import { verifyFinalizedUsdcSignature } from '@/lib/payments/server';
import { getFinancialOperationBlockResponse } from '@/lib/admin/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const noStore = { 'Cache-Control': 'no-store' };

export async function POST(request: Request, { params }: { params: Promise<{ paymentIntentId: string }> }) {
  const configurationIssues = paymentConfigurationIssues();
  if (configurationIssues.length) {
    logPaymentConfigurationFailure('/api/payments/[paymentIntentId]/claim', configurationIssues);
    return Response.json({ code: 'PAYMENTS_NOT_CONFIGURED' }, { status: 503, headers: noStore });
  }
  const userId = await requireUser(request);
  if (!userId) return Response.json({ code: 'SIGN_IN_REQUIRED' }, { status: 401, headers: noStore });
  const blocked = await getFinancialOperationBlockResponse(userId);
  if (blocked) return blocked;
  const { paymentIntentId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(paymentIntentId)) return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers: noStore });
  const body = await request.json().catch(() => null) as { signature?: unknown } | null;
  if (!body || typeof body.signature !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(body.signature)) {
    return Response.json({ code: 'INVALID_SIGNATURE' }, { status: 400, headers: noStore });
  }
  let finalizedPayment = false;
  try {
    const verified = await verifyFinalizedUsdcSignature(body.signature);
    if (!verified.ok) {
      if (verified.reason === 'NOT_FOUND' || verified.reason === 'NOT_FINALIZED') return Response.json({ code: 'PAYMENT_NOT_FINALIZED' }, { status: 409, headers: noStore });
      return Response.json({ code: 'PAYMENT_NOT_VERIFIED' }, { status: 400, headers: noStore });
    }
    finalizedPayment = true;
    const result = await databaseRpc<string>('record_verified_usdc_payment', {
      p_signature: body.signature, p_amount: verified.amountBaseUnits.toString(),
      p_token_account: paymentConfiguration().receivingTokenAccount,
      p_slot: verified.slot, p_block_time: verified.blockTime === null ? null : new Date(verified.blockTime * 1000).toISOString(),
    });
    if (result === 'approved') return Response.json({ status: 'approved' }, { headers: noStore });
    const status = await databaseRpc<string>('associate_manual_usdc_payment', {
      p_user_id: userId, p_intent_id: paymentIntentId, p_signature: body.signature,
    });
    return Response.json({ status }, { headers: noStore });
  } catch { return Response.json({ code: 'PAYMENT_REVIEW_SUBMISSION_FAILED' }, { status: 409, headers: noStore }); }
  finally {
    if (finalizedPayment) await monitorFraudAttempt(userId, { type: 'payment_signature', ref: paymentIntentId, signature: body.signature });
  }
}
