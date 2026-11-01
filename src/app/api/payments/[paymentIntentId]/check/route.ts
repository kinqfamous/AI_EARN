import { adminDb, getFinancialOperationBlockResponse } from '@/lib/admin/auth';
import { databaseRpc, requireUser } from '@/lib/public-api';
import { logPaymentConfigurationFailure, paymentConfiguration, paymentConfigurationIssues } from '@/lib/payments/config';
import { verifyUsdcReceipt, type RpcTransaction } from '@/lib/payments/verification';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type SignatureInfo = { signature: string; err: unknown; blockTime: number | null };

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('SOLANA_RPC_UNAVAILABLE');
  const data = await response.json() as { result?: T; error?: unknown };
  if (data.error || data.result === undefined) throw new Error('SOLANA_RPC_UNAVAILABLE');
  return data.result;
}

export async function POST(request: Request, { params }: { params: Promise<{ paymentIntentId: string }> }) {
  const configurationIssues = paymentConfigurationIssues();
  if (configurationIssues.length) {
    logPaymentConfigurationFailure('/api/payments/[paymentIntentId]/check', configurationIssues);
    return Response.json({ code: 'PAYMENTS_NOT_CONFIGURED' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  const userId = await requireUser(request);
  if (!userId) return Response.json({ code: 'SIGN_IN_REQUIRED' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  const blocked = await getFinancialOperationBlockResponse(userId);
  if (blocked) return blocked;
  const { paymentIntentId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(paymentIntentId)) return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });

  try {
    const rows = await adminDb<Array<{
      id: string; status: string; amount_usdc_base_units: string; receiving_token_account: string;
      created_at: string; expires_at: string;
    }>>(`payment_intents?select=id,status,amount_usdc_base_units,receiving_token_account,created_at,expires_at&id=eq.${encodeURIComponent(paymentIntentId)}&user_id=eq.${encodeURIComponent(userId)}&limit=1`);
    const intent = rows[0];
    if (!intent) return Response.json({ code: 'PAYMENT_REQUEST_NOT_FOUND' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    if (intent.status === 'approved') return Response.json({ status: 'approved' }, { headers: { 'Cache-Control': 'no-store' } });
    if (intent.status === 'manual_review') return Response.json({ status: 'manual_review' }, { headers: { 'Cache-Control': 'no-store' } });

    const config = paymentConfiguration();
    const signatures = await rpc<SignatureInfo[]>(config.rpcUrl, 'getSignaturesForAddress', [
      intent.receiving_token_account,
      { commitment: 'finalized', limit: 50 },
    ]);
    const createdAtSeconds = Math.floor(Date.parse(intent.created_at) / 1000);
    const candidates: SignatureInfo[] = [];
    for (const item of signatures) {
      // RPC returns signatures newest first; older transfers cannot match this request.
      if (item.blockTime !== null && item.blockTime < createdAtSeconds) break;
      if (item.err === null && /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(item.signature)) candidates.push(item);
    }

    let match: { signature: string; amountBaseUnits: bigint; slot: number; blockTime: number | null } | null = null;
    for (let i = 0; i < candidates.length && !match; i += 5) {
      const batch = candidates.slice(i, i + 5);
      const checked = await Promise.all(batch.map(async (item) => {
        const transaction = await rpc<RpcTransaction | null>(config.rpcUrl, 'getTransaction', [
          item.signature,
          { commitment: 'finalized', encoding: 'json', maxSupportedTransactionVersion: 0 },
        ]);
        const result = verifyUsdcReceipt({
          transaction,
          expectedSignature: item.signature,
          finalized: true,
          receivingTokenAccount: intent.receiving_token_account,
          mint: config.mint,
        });
        return result.ok ? { signature: item.signature, ...result } : null;
      }));
      match = checked.find((item) => item !== null && item.amountBaseUnits.toString() === String(intent.amount_usdc_base_units)) ?? null;
    }

    if (!match) return Response.json({ status: 'pending', scanned: candidates.length }, { headers: { 'Cache-Control': 'no-store' } });

    const recorded = await databaseRpc<string>('record_verified_usdc_payment', {
      p_signature: match.signature,
      p_amount: match.amountBaseUnits.toString(),
      p_token_account: intent.receiving_token_account,
      p_slot: match.slot,
      p_block_time: match.blockTime === null ? null : new Date(match.blockTime * 1000).toISOString(),
    });
    if (recorded === 'approved') return Response.json({ status: 'approved' }, { headers: { 'Cache-Control': 'no-store' } });

    const status = await databaseRpc<string>('associate_manual_usdc_payment', {
      p_user_id: userId,
      p_intent_id: paymentIntentId,
      p_signature: match.signature,
    });
    return Response.json({ status }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ code: 'PAYMENT_CHECK_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
