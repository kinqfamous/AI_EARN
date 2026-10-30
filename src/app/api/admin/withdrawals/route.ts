import { getAccount, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { PublicKey } from '@solana/web3.js';
import { isFinalizedManualPayout, MAINNET_USDC_MINT } from '@/lib/withdrawals/solana';
import { mainnetConnection, supabaseServiceRequest, withdrawalServerConfig } from '@/lib/withdrawals/server';
import { adminRpc, getManagementContext } from '@/lib/admin/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const noStore = { 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function adminContext(request: Request) {
  const staff = await getManagementContext(request);
  if (!staff) return null;
  const config = withdrawalServerConfig();
  if (!config.databaseConfigured) return null;
  const grants = await supabaseServiceRequest<Array<{ can_review: boolean; can_refund: boolean; can_configure: boolean }>>(config,
    `withdrawal_admins?select=can_review,can_refund,can_configure&user_id=eq.${staff.userId}`);
  if (!grants[0] || !Object.values(grants[0]).some(Boolean)) return null;
  return { config, grants: grants[0], staff };
}

export async function GET(request: Request) {
  try {
    const context = await adminContext(request);
    if (!context) return Response.json({ code: 'ADMIN_REQUIRED' }, { status: 403, headers: noStore });
    const { config, grants } = context;
    const dashboard = await supabaseServiceRequest<Record<string, unknown>>(config, 'rpc/get_admin_withdrawal_dashboard', {
      method: 'POST', body: '{}',
    });
    let liquidity: { usdcBaseUnits: string; solLamports: string } | null = null;
    try {
      const connection = mainnetConnection(config);
      const payoutWallet = new PublicKey(config.payoutWallet);
      const source = getAssociatedTokenAddressSync(MAINNET_USDC_MINT, payoutWallet);
      const [token, lamports] = await Promise.all([getAccount(connection, source, 'finalized'), connection.getBalance(payoutWallet, 'finalized')]);
      liquidity = { usdcBaseUnits: token.amount.toString(), solLamports: String(lamports) };
    } catch { /* The dashboard shows an unavailable liquidity indicator. */ }
    const canSeeWithdrawalRecords = grants.can_review || grants.can_refund;
    return Response.json({ ...dashboard, grants: { ...grants, can_pay_manually: grants.can_review && context.staff.role === 'super_admin' }, liquidity: canSeeWithdrawalRecords ? liquidity : null,
      withdrawals: grants.can_review || grants.can_refund ? dashboard.withdrawals : [],
      attempts: canSeeWithdrawalRecords ? dashboard.attempts : [],
      audit: canSeeWithdrawalRecords ? dashboard.audit : [],
    }, { headers: noStore });
  } catch { return Response.json({ code: 'ADMIN_SERVICE_UNAVAILABLE' }, { status: 503, headers: noStore }); }
}

export async function POST(request: Request) {
  try {
    const context = await adminContext(request);
    if (!context) return Response.json({ code: 'ADMIN_REQUIRED' }, { status: 403, headers: noStore });
    const body = await request.json() as { action?: unknown; withdrawalId?: unknown; attemptId?: unknown; approve?: unknown; confirmNoPayout?: unknown; evidenceReference?: unknown; signature?: unknown; reason?: unknown; settings?: unknown };
    const { grants, staff } = context;
    if (!staff.aal2) return Response.json({ code: 'MFA_REQUIRED', message: 'Verify a second factor before taking a withdrawal action.' }, { status: 403, headers: noStore });
    if (typeof body.reason !== 'string' || body.reason.trim().length < 8) return Response.json({ code: 'REASON_REQUIRED' }, { status: 400, headers: noStore });
    if (body.action === 'review' && grants.can_review && typeof body.withdrawalId === 'string' && uuid.test(body.withdrawalId) && typeof body.approve === 'boolean') {
      const status = await adminRpc<string>('admin_review_withdrawal', { p_actor_id: staff.userId, p_withdrawal_id: body.withdrawalId, p_approve: body.approve, p_reason: body.reason });
      return Response.json({ status }, { headers: noStore });
    }
    if (body.action === 'manual_paid' && staff.role === 'super_admin' && grants.can_review &&
        typeof body.withdrawalId === 'string' && uuid.test(body.withdrawalId) &&
        typeof body.signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{80,100}$/.test(body.signature)) {
      const records = await supabaseServiceRequest<Array<{
        id: string; status: string; destination_wallet: string;
        destination_token_account: string; net_usdc_base_units: string;
      }>>(context.config, `withdrawals?select=id,status,destination_wallet,destination_token_account,net_usdc_base_units&id=eq.${body.withdrawalId}&limit=1`);
      const withdrawal = records[0];
      if (!withdrawal || withdrawal.status !== 'approved') return Response.json({ code: 'WITHDRAWAL_NOT_APPROVED' }, { status: 409, headers: noStore });
      const paid = await isFinalizedManualPayout(
        mainnetConnection(context.config), body.signature, withdrawal.destination_wallet,
        withdrawal.destination_token_account, BigInt(withdrawal.net_usdc_base_units),
      );
      if (!paid) return Response.json({ code: 'PAYOUT_NOT_VERIFIED', message: 'The signature is not a finalized native-USDC transfer of the exact net amount to this withdrawal wallet.' }, { status: 400, headers: noStore });
      const status = await adminRpc<string>('admin_record_manual_withdrawal', {
        p_actor_id: staff.userId, p_withdrawal_id: body.withdrawalId,
        p_signature: body.signature, p_reason: body.reason,
      });
      return Response.json({ status }, { headers: noStore });
    }
    if (body.action === 'retry' && grants.can_review && typeof body.withdrawalId === 'string' && uuid.test(body.withdrawalId)) {
      const status = await adminRpc<string>('admin_retry_withdrawal_payout', { p_actor_id: staff.userId, p_withdrawal_id: body.withdrawalId, p_reason: body.reason });
      return Response.json({ status }, { headers: noStore });
    }
    if (body.action === 'refund' && grants.can_refund && typeof body.withdrawalId === 'string' && uuid.test(body.withdrawalId)) {
      const status = await adminRpc<string>('admin_refund_withdrawal', { p_actor_id: staff.userId, p_withdrawal_id: body.withdrawalId, p_reason: body.reason });
      return Response.json({ status }, { headers: noStore });
    }
    if (body.action === 'resolve_absent' && grants.can_refund && body.confirmNoPayout === true &&
        typeof body.attemptId === 'string' && uuid.test(body.attemptId) &&
        typeof body.evidenceReference === 'string' && body.evidenceReference.trim().length >= 8) {
      const status = await adminRpc<string>('admin_confirm_withdrawal_absent', { p_actor_id: staff.userId, p_attempt_id: body.attemptId, p_reason: body.reason, p_evidence_reference: body.evidenceReference });
      return Response.json({ status }, { headers: noStore });
    }
    if (body.action === 'settings' && grants.can_configure && body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)) {
      const settings = await adminRpc<Record<string, unknown>>('admin_update_withdrawal_settings', { p_actor_id: staff.userId, p_values: body.settings, p_reason: body.reason });
      return Response.json({ settings }, { headers: noStore });
    }
    return Response.json({ code: 'ACTION_NOT_ALLOWED' }, { status: 403, headers: noStore });
  } catch { return Response.json({ code: 'ADMIN_ACTION_REJECTED', message: 'The admin action was rejected. Check the request status, permissions, signature, and reason.' }, { status: 400, headers: noStore }); }
}
