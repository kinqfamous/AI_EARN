import { adminDb, adminDbConfig, getVerifiedSession, getVerifiedSessionFailure } from '@/lib/admin/auth';
import { requireUser } from '@/lib/public-api';
import { requestCorrelationId } from '@/lib/supabase/server-auth';
import { REQUEST_DEADLINES } from '@/lib/security/request-deadline';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const section = new URL(request.url).searchParams.get('section');
  const requestId = requestCorrelationId(request);
  const headers = { 'Cache-Control': 'no-store, max-age=0', 'X-Correlation-ID': requestId };
  const unavailable = (code: string, error?: unknown) => {
    if (section === 'chat' && !request.signal.aborted) {
      const failure = error as { databaseCode?: string; status?: number; name?: string } | undefined;
      console.warn('[chat-allowance]', { event: code, requestId, stage: 'get_authoritative_chat_entitlements',
        status: failure?.status, databaseCode: failure?.databaseCode?.match(/^[A-Z0-9]{5,8}$/)?.[0],
        timedOut: failure?.name === 'TimeoutError' });
    }
    return Response.json({ code: section === 'chat' ? 'CHAT_ALLOWANCE_UNAVAILABLE' : 'DIAMOND_WALLET_UNAVAILABLE' }, { status: 503, headers });
  };
  if (!adminDbConfig().configured) return unavailable('DATABASE_NOT_CONFIGURED');
  try {
    const userId = section === 'chat'
      ? (await getVerifiedSession(request))?.userId
      : await requireUser(request).catch(() => null);
    if (!userId) {
      const failure = getVerifiedSessionFailure(request);
      if (failure && (failure.status >= 500 || failure.status === 429)) {
        return Response.json({ code: 'AUTH_TEMPORARILY_UNAVAILABLE' }, { status: 503, headers });
      }
      return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
    }
    // The wallet is authoritative and includes chat, referral, and admin
    // adjustments. Activity data is supplemental and must not hide the balance.
    const options = { signal: request.signal };
    const keepPartial = <T>(read: Promise<T>, fallback: NoInfer<T>) => section ? read : read.catch(() => fallback);
    const walletRead = () => adminDb<Array<{ available_diamonds: string; reserved_diamonds: string }>>(
      `diamond_wallets?select=available_diamonds,reserved_diamonds&user_id=eq.${userId}&limit=1`, options,
    );
    const chatRewardsRead = () => keepPartial(adminDb<Array<{ id: string; diamonds: number; completed_at: string }>>(`chat_reward_ledger?select=id,diamonds,completed_at&user_id=eq.${userId}&order=completed_at.desc&limit=1000`, options), []);
    const freeChatRewardsRead = () => keepPartial(adminDb<Array<{ chat_request_id: string; reward_diamonds: string; completed_at: string }>>(`chat_reward_requests?select=chat_request_id,reward_diamonds,completed_at&user_id=eq.${userId}&free_reward=eq.true&status=eq.completed&reward_diamonds=gt.0&order=completed_at.desc&limit=1000`, options), []);
    const adminGiftsRead = () => keepPartial(adminDb<Array<{ id: string; diamond_delta: string; created_at: string; reason: string }>>(`admin_reward_adjustments?select=id,diamond_delta,created_at,reason&user_id=eq.${userId}&diamond_delta=gt.0&order=created_at.desc&limit=1000`, options), []);
    const referralRewardsRead = () => keepPartial(adminDb<Array<{ id: string; diamonds: string; created_at: string }>>(`referral_reward_ledger?select=id,diamonds,created_at,referrer_user_id&referrer_user_id=eq.${userId}&diamonds=gt.0&order=created_at.desc&limit=1000`, options), []);
    const chatEntitlementsRead = () => keepPartial(adminDb<Record<string, unknown> | null>('rpc/get_authoritative_chat_entitlements', {
      method: 'POST', body: JSON.stringify({ p_user_id: userId }),
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(REQUEST_DEADLINES.read)]),
    }), null);
    const subscriptionsRead = () => keepPartial(adminDb<Array<Record<string, unknown>>>(`user_subscriptions?select=id,plan_id,status,activated_at,expires_at&user_id=eq.${userId}&order=activated_at.desc&limit=30`, options), []);
    const balance = async () => {
      const wallet = await walletRead();
      const available = BigInt(wallet[0]?.available_diamonds ?? '0');
      const reserved = BigInt(wallet[0]?.reserved_diamonds ?? '0');
      return { availableDiamonds: available.toString(), reservedDiamonds: reserved.toString(), totalDiamonds: (available + reserved).toString() };
    };
    const activityRead = async () => {
      const utcDay = new Date().toISOString().slice(0, 10);
      const [chatRewards, freeChatRewards, adminGifts, referralRewards] = await Promise.all([
        chatRewardsRead(), freeChatRewardsRead(), adminGiftsRead(), referralRewardsRead(),
      ]);
      const activity = [
        ...chatRewards.map((item) => ({ id: `chat-${item.id}`, type: 'Chat reward', diamonds: String(item.diamonds), createdAt: item.completed_at })),
        ...freeChatRewards.map((item) => ({ id: `chat-${item.chat_request_id}`, type: 'Chat reward', diamonds: String(item.reward_diamonds), createdAt: item.completed_at })),
        ...adminGifts.map((item) => ({ id: `admin-${item.id}`, type: item.reason.startsWith('Social task reward: ') ? 'Social task reward' : 'Admin gift', diamonds: String(item.diamond_delta), createdAt: item.created_at })),
        ...referralRewards.map((item) => ({ id: `referral-${item.id}`, type: 'Chat referral reward', diamonds: String(item.diamonds), createdAt: item.created_at })),
      ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { activity, utcDay };
    };
    if (section === 'balance') return Response.json(await balance(), { headers });
    if (section === 'activity') return Response.json(await activityRead(), { headers });
    if (section === 'chat') return Response.json({ chatEntitlements: await chatEntitlementsRead() }, { headers });
    if (section === 'plans') {
      const verifiedAt = new Date().toISOString();
      const rows = await adminDb<Array<{ expires_at: string }>>(
        `user_subscriptions?select=expires_at&user_id=eq.${userId}&status=eq.active&plan_id=neq.free&activated_at=lte.${verifiedAt}&expires_at=gt.${verifiedAt}`,
        options,
      );
      return Response.json({ count: rows.length, expiresAt: rows.map(row => row.expires_at) }, { headers });
    }
    if (section === 'subscriptions') return Response.json({ subscriptions: await subscriptionsRead() }, { headers });
    if (section) return Response.json({ code: 'INVALID_SECTION' }, { status: 400, headers });
    const [wallet, activity, chatEntitlements, subscriptions] = await Promise.all([
      balance(), activityRead(), chatEntitlementsRead(), subscriptionsRead(),
    ]);
    return Response.json({ ...wallet, activity: activity.activity, chatEntitlements, subscriptions }, { headers });
  } catch (error) {
    return unavailable('DASHBOARD_READ_FAILED', error);
  }
}
