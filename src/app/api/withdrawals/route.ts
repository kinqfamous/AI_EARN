import { monitorCommittedWithdrawal } from '@/lib/fraud/automatic';
import { parseDiamondAmount } from '@/lib/redemption/pricing';
import { validateUsdcDestination } from '@/lib/withdrawals/solana';
import { authenticateSupabaseUser, mainnetConnection, supabaseServiceRequest, withdrawalServerConfig } from '@/lib/withdrawals/server';
import { getFinancialOperationBlockResponse } from '@/lib/admin/auth';
import { requestCorrelationId, routeOperation } from '@/lib/supabase/server-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store' };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type SettingsRow = {
  withdrawals_enabled: boolean;
  min_withdrawal_diamonds: number;
  max_daily_withdrawal_diamonds: number;
  withdrawal_fee_bps: number;
  diamonds_per_usdc: number;
  processing_notice_hours: number;
  network: string;
  usdc_mint: string;
};

async function getSettings() {
  const config = withdrawalServerConfig();
  if (!config.databaseConfigured) return null;
  const rows = await supabaseServiceRequest<SettingsRow[]>(config,
    'withdrawal_settings?select=withdrawals_enabled,min_withdrawal_diamonds,max_daily_withdrawal_diamonds,withdrawal_fee_bps,diamonds_per_usdc,processing_notice_hours,network,usdc_mint&id=eq.1');
  return rows[0] ?? null;
}

export async function GET(request: Request) {
  const config = withdrawalServerConfig();
  if (!config.databaseConfigured) return Response.json({ code: 'WITHDRAWALS_DATABASE_NOT_CONFIGURED' }, { status: 503, headers: noStore });
  try {
    const userId = await authenticateSupabaseUser(config, request.headers.get('authorization'), requestCorrelationId(request), routeOperation(request));
    if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers: noStore });
    const dashboard = await supabaseServiceRequest<Record<string, unknown>>(config, 'rpc/get_withdrawal_dashboard', {
      method: 'POST', body: JSON.stringify({ p_user_id: userId }),
    });
    const settings = dashboard.settings as Record<string, unknown> | undefined;
    // Manual payouts do not require an application signing key. The server still
    // validates the mainnet/RPC configuration. The persisted admin setting is
    // the sole switch for accepting new requests.
    if (settings) {
      const adminEnabled = settings.withdrawalsEnabled === true;
      settings.withdrawalsEnabled = adminEnabled && config.submissionConfigured;
      settings.withdrawalsUnavailableReason = !config.submissionConfigured
        ? 'Manual payout checks are not configured for Solana mainnet.'
        : !adminEnabled ? 'Withdrawals are disabled in administrator settings.' : null;
    }
    return Response.json(dashboard, { headers: noStore });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/get_withdrawal_dashboard|withdrawal_settings|schema cache|does not exist/i.test(message)) {
      return Response.json({ code: 'WITHDRAWALS_MIGRATION_REQUIRED', message: 'The withdrawal database migration has not been installed on this Supabase project yet.' }, { status: 503, headers: noStore });
    }
    return Response.json({ code: 'WITHDRAWAL_SERVICE_UNAVAILABLE', message: 'The withdrawal account service could not load your wallet. Check the Supabase connection and logs.' }, { status: 503, headers: noStore });
  }
}

export async function POST(request: Request) {
  const config = withdrawalServerConfig();
  if (!config.databaseConfigured || !config.submissionConfigured) {
    return Response.json({ code: 'WITHDRAWALS_DISABLED', message: 'Withdrawal requests are currently unavailable.' }, { status: 503, headers: noStore });
  }
  const userId = await authenticateSupabaseUser(config, request.headers.get('authorization'), requestCorrelationId(request), routeOperation(request)).catch(() => null);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers: noStore });
  const blocked = await getFinancialOperationBlockResponse(userId);
  if (blocked) return blocked;
  let body: { amount?: unknown; destinationWallet?: unknown; idempotencyKey?: unknown };
  try { body = await request.json(); }
  catch { return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers: noStore }); }
  if (typeof body.amount !== 'string' || typeof body.destinationWallet !== 'string' ||
      typeof body.idempotencyKey !== 'string' || !uuidPattern.test(body.idempotencyKey)) {
    return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers: noStore });
  }
  const amount = parseDiamondAmount(body.amount);
  if (amount === null || amount > 9_223_372_036_854_775_807n) {
    return Response.json({ code: 'INVALID_AMOUNT' }, { status: 400, headers: noStore });
  }
  try {
    const settings = await getSettings();
    if (!settings?.withdrawals_enabled) return Response.json({ code: 'WITHDRAWALS_DISABLED' }, { status: 503, headers: noStore });
    const destination = await validateUsdcDestination(mainnetConnection(config), body.destinationWallet, config.payoutWallet);
    const id = await supabaseServiceRequest<string>(config, 'rpc/submit_withdrawal', {
      method: 'POST',
      body: JSON.stringify({
        p_user_id: userId,
        p_destination_wallet: destination.wallet,
        p_destination_token_account: destination.tokenAccount,
        p_requested_diamonds: amount.toString(),
        p_idempotency_key: body.idempotencyKey,
      }),
    });
    monitorCommittedWithdrawal(id);
    return Response.json({ id, status: 'pending_review' }, { status: 201, headers: noStore });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/wallet|token account|destination|Solana address/i.test(message)) {
      return Response.json({ code: 'INVALID_DESTINATION', message }, { status: 400, headers: noStore });
    }
    if (/Daily withdrawal limit/i.test(message)) return Response.json({ code: 'DAILY_LIMIT' }, { status: 400, headers: noStore });
    if (/Insufficient available/i.test(message)) return Response.json({ code: 'INSUFFICIENT_BALANCE' }, { status: 400, headers: noStore });
    if (/below minimum/i.test(message)) return Response.json({ code: 'BELOW_MINIMUM' }, { status: 400, headers: noStore });
    return Response.json({ code: 'WITHDRAWAL_SERVICE_UNAVAILABLE' }, { status: 503, headers: noStore });
  }
}
