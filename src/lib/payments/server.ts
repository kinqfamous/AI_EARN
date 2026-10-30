import { paymentConfiguration } from '@/lib/payments/config';
import { verifyUsdcReceipt, type RpcTransaction, type TransactionCheck } from '@/lib/payments/verification';

export async function verifyFinalizedUsdcSignature(signature: string): Promise<TransactionCheck> {
  const config = paymentConfiguration();
  const rpc = async (method: string, params: unknown[]) => {
    const response = await fetch(config.rpcUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), cache: 'no-store' });
    if (!response.ok) throw new Error('RPC_UNAVAILABLE');
    const data = await response.json() as { result?: unknown; error?: unknown };
    if (data.error) throw new Error('RPC_UNAVAILABLE');
    return data.result;
  };
  const statuses = await rpc('getSignatureStatuses', [[signature], { searchTransactionHistory: true }]) as { value?: Array<{ err: unknown; confirmationStatus?: string } | null> } | null;
  const status = statuses?.value?.[0];
  if (!status) return { ok: false, reason: 'NOT_FOUND' };
  if (status.confirmationStatus !== 'finalized') return { ok: false, reason: 'NOT_FINALIZED' };
  if (status.err !== null) return { ok: false, reason: 'FAILED' };
  const transaction = await rpc('getTransaction', [signature, { commitment: 'finalized', encoding: 'json', maxSupportedTransactionVersion: 0 }]) as RpcTransaction | null;
  return verifyUsdcReceipt({ transaction, expectedSignature: signature, finalized: true,
    receivingTokenAccount: config.receivingTokenAccount, mint: config.mint });
}
