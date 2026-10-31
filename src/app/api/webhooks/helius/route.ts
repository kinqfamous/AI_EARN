import { timingSafeEqual } from 'node:crypto';
import { databaseRpc } from '@/lib/public-api';
import { logPaymentConfigurationFailure, paymentConfiguration, paymentConfigurationIssues } from '@/lib/payments/config';
import { verifyFinalizedUsdcSignature } from '@/lib/payments/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function sameSecret(a: string, b: string) {
  const left = Buffer.from(a); const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function POST(request: Request) {
  const config = paymentConfiguration();
  const configurationIssues = paymentConfigurationIssues();
  if (configurationIssues.length) {
    logPaymentConfigurationFailure('/api/webhooks/helius', configurationIssues);
    return Response.json({ code: 'WEBHOOK_NOT_CONFIGURED' }, { status: 503 });
  }
  const authorization = request.headers.get('authorization') ?? '';
  if (!sameSecret(authorization, config.heliusWebhookSecret) && !sameSecret(authorization, `Bearer ${config.heliusWebhookSecret}`)) {
    return Response.json({ code: 'UNAUTHORIZED' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }
  const payload = await request.json().catch(() => null);
  if (!Array.isArray(payload) || payload.length > 100) return Response.json({ code: 'INVALID_WEBHOOK_PAYLOAD' }, { status: 400 });
  try {
    for (const event of payload) {
      const signature = event && typeof event === 'object' && 'signature' in event ? (event as { signature?: unknown }).signature : null;
      if (typeof signature !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(signature)) continue;
      const verified = await verifyFinalizedUsdcSignature(signature);
      if (!verified.ok) {
        if (verified.reason === 'NOT_FOUND' || verified.reason === 'NOT_FINALIZED') throw new Error('Transaction data is not available yet');
        continue;
      }
      await databaseRpc('record_verified_usdc_payment', {
        p_signature: signature, p_amount: verified.amountBaseUnits.toString(), p_token_account: config.receivingTokenAccount,
        p_slot: verified.slot, p_block_time: verified.blockTime === null ? null : new Date(verified.blockTime * 1000).toISOString(),
      });
    }
    return Response.json({ received: payload.length }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    // A non-2xx response lets Helius retry if RPC or durable storage is temporarily unavailable.
    return Response.json({ code: 'WEBHOOK_PROCESSING_RETRY' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
