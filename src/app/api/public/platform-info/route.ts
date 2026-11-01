import { adminDb, adminDbConfig } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };

export async function GET() {
  if (!adminDbConfig().configured) return Response.json({ code: 'PLATFORM_INFO_UNAVAILABLE' }, { status: 503, headers });
  try {
    const [withdrawalRows, plans] = await Promise.all([
      adminDb<Array<{ diamonds_per_usdc: number; processing_notice_hours: number; withdrawal_fee_bps: number; min_withdrawal_diamonds: string; max_daily_withdrawal_diamonds: string; support_email: string | null }>>(
        'withdrawal_settings?select=diamonds_per_usdc,processing_notice_hours,withdrawal_fee_bps,min_withdrawal_diamonds,max_daily_withdrawal_diamonds,support_email&id=eq.1&limit=1',
      ),
      adminDb<Array<Record<string, unknown>>>('membership_plans?select=id,name,price_usdc,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,enabled&order=id.asc').catch(() => []),
    ]);
    const row = withdrawalRows[0];
    if (!row) throw new Error('Public platform settings are unavailable.');
    const numeric = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : null;
    return Response.json({
      diamondsPerUsdc: numeric(row.diamonds_per_usdc), processingNoticeHours: numeric(row.processing_notice_hours),
      withdrawalFeeBps: numeric(row.withdrawal_fee_bps), minWithdrawalDiamonds: numeric(row.min_withdrawal_diamonds),
      maxDailyWithdrawalDiamonds: numeric(row.max_daily_withdrawal_diamonds), supportEmail: row.support_email || null,
      plans: plans.map((plan) => ({ id: plan.id, name: plan.name, priceUsdc: plan.price_usdc, dailyChatLimit: plan.daily_chat_limit, diamondsPerChat: plan.diamonds_per_chat, enabled: plan.enabled })),
      dailyResetSchedule: '00:00 UTC',
    }, { headers });
  } catch (error) {
    console.error('[api/public/platform-info] Could not load public configuration.', error);
    return Response.json({ code: 'PLATFORM_INFO_UNAVAILABLE' }, { status: 503, headers });
  }
}
