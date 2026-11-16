import { adminDb, adminDbConfig } from '@/lib/admin/auth';
import { requireUser } from '@/lib/public-api';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store, max-age=0' };
  if (!adminDbConfig().configured) return Response.json({ code: 'DIAMOND_WALLET_UNAVAILABLE' }, { status: 503, headers });
  const userId = await requireUser(request).catch(() => null);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  try {
    // The wallet is authoritative and includes chat, referral, and admin
    // adjustments. Activity data is supplemental and must not hide the balance.
    const walletRead = adminDb<Array<{ available_diamonds: string; reserved_diamonds: string }>>(
      `diamond_wallets?select=available_diamonds,reserved_diamonds&user_id=eq.${userId}&limit=1`,
    );
    const [wallet, chatRewards, freeChatRewards, adminGifts, referralRewards, chatEntitlements, subscriptions] = await Promise.all([
      walletRead,
      adminDb<Array<{ id: string; diamonds: number; completed_at: string }>>(`chat_reward_ledger?select=id,diamonds,completed_at&user_id=eq.${userId}&order=completed_at.desc&limit=1000`).catch(() => []),
      adminDb<Array<{ chat_request_id: string; reward_diamonds: string; completed_at: string }>>(`chat_reward_requests?select=chat_request_id,reward_diamonds,completed_at&user_id=eq.${userId}&free_reward=eq.true&status=eq.completed&reward_diamonds=gt.0&order=completed_at.desc&limit=1000`).catch(() => []),
      adminDb<Array<{ id: string; diamond_delta: string; created_at: string; reason: string }>>(`admin_reward_adjustments?select=id,diamond_delta,created_at,reason&user_id=eq.${userId}&diamond_delta=gt.0&order=created_at.desc&limit=1000`).catch(() => []),
      adminDb<Array<{ id: string; diamonds: string; created_at: string }>>(`referral_reward_ledger?select=id,diamonds,created_at,referrer_user_id&referrer_user_id=eq.${userId}&diamonds=gt.0&order=created_at.desc&limit=1000`).catch(() => []),
      adminDb<Record<string, unknown>>('rpc/get_authoritative_chat_entitlements', { method: 'POST', body: JSON.stringify({ p_user_id: userId }) }).catch(() => null),
      adminDb<Array<Record<string, unknown>>>(`user_subscriptions?select=id,plan_id,status,activated_at,expires_at&user_id=eq.${userId}&order=activated_at.desc&limit=30`).catch(() => []),
    ]);
    const activity = [
      ...chatRewards.map((item) => ({ id: `chat-${item.id}`, type: 'Chat reward', diamonds: String(item.diamonds), createdAt: item.completed_at })),
      ...freeChatRewards.map((item) => ({ id: `chat-${item.chat_request_id}`, type: 'Chat reward', diamonds: item.reward_diamonds, createdAt: item.completed_at })),
      ...adminGifts.map((item) => ({ id: `admin-${item.id}`, type: item.reason.startsWith('Social task reward: ') ? 'Social task reward' : 'Admin gift', diamonds: item.diamond_delta, createdAt: item.created_at })),
      ...referralRewards.map((item) => ({ id: `referral-${item.id}`, type: 'Chat referral reward', diamonds: item.diamonds, createdAt: item.created_at })),
    ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const available = BigInt(wallet[0]?.available_diamonds ?? '0');
    const reserved = BigInt(wallet[0]?.reserved_diamonds ?? '0');
    return Response.json({ availableDiamonds: available.toString(), reservedDiamonds: reserved.toString(), totalDiamonds: (available + reserved).toString(), activity, chatEntitlements, subscriptions }, { headers });
  } catch {
    return Response.json({ code: 'DIAMOND_WALLET_UNAVAILABLE' }, { status: 503, headers });
  }
}
