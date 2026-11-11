import { logFlipAvailabilityFailure } from '@/lib/diamond-flip/server';
import { gameDb, gameEnabled, gameRpc, gameUser, headers } from '@/lib/earn-more/server';
import { countUnreadOpportunities, earnMoreNotificationStrategies, opportunityKey } from '@/lib/earn-more/notifications';

export const dynamic = 'force-dynamic';
type Activity = { id: string; enabled: boolean; display_name: string };
type RoundOpportunity = { id: string; pool: string; max_pool: string };

export async function GET(request: Request) {
  const userId = await gameUser(request);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  try {
    const [activities, config, diamondFlip] = await Promise.all([
      gameDb<Activity[]>('earn_activities?select=id,enabled,display_name&enabled=eq.true'),
      gameDb<Array<{ enabled: boolean }>>('prediction_config?select=enabled&id=eq.1'),
      gameRpc<{ visible: boolean; unread: boolean }>('diamond_flip_availability', { p_user: userId, p_testing: false }).catch((error) => { logFlipAvailabilityFailure(error); return null; }),
    ]);
    const predictionActivityEnabled = gameEnabled() && Boolean(config[0]?.enabled) && activities.some((a) => a.id === 'predict_number');
    const enabledActivities = activities.filter((activity) => (activity.id !== 'predict_number' || predictionActivityEnabled) && (activity.id !== 'diamond_flip' || diamondFlip?.visible));
    const counts: Record<string, number> = Object.fromEntries(enabledActivities.map((activity) => [activity.id, 0]));

    if (diamondFlip?.visible) counts.diamond_flip = diamondFlip.unread ? 1 : 0;

    if (predictionActivityEnabled) {
      const now = new Date().toISOString();
      const rounds = await gameDb<RoundOpportunity[]>(
        `prediction_rounds?select=id,pool,max_pool&status=eq.open&opens_at=lte.${encodeURIComponent(now)}&closes_at=gt.${encodeURIComponent(now)}&order=created_at.desc&limit=20`);
      const available = rounds.filter((round) => BigInt(round.pool) < BigInt(round.max_pool));
      if (available.length) {
        const ids = available.map((round) => round.id);
        const viewed = await gameDb<Array<{ item_id: string }>>(
          `earn_more_activity_views?select=item_id&user_id=eq.${userId}&activity_id=eq.predict_number&item_id=in.(${ids.join(',')})&content_version=eq.1`);
        const viewedKeys = new Set(viewed.map((item) => opportunityKey({ itemId: item.item_id, contentVersion: '1' })));
        counts.predict_number = countUnreadOpportunities(
          earnMoreNotificationStrategies.predict_number,
          available.map((round) => ({ itemId: round.id, contentVersion: '1' })),
          viewedKeys,
        );
      }
    }

    return Response.json({
      hasUnreadEarnMore: Object.values(counts).some((count) => count > 0),
      activities: enabledActivities.map((activity) => ({ activityId: activity.id, unreadCount: counts[activity.id] ?? 0 })),
    }, { headers });
  } catch {
    return Response.json({ code: 'EARN_MORE_NOTIFICATIONS_UNAVAILABLE' }, { status: 503, headers });
  }
}

export async function PATCH(request: Request) {
  const userId = await gameUser(request);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const body = await request.json().catch(() => null) as { activityId?: unknown; roundIds?: unknown } | null;
  if (body?.activityId !== 'predict_number' || !Array.isArray(body.roundIds) || body.roundIds.length > 20 || body.roundIds.some((id) => typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) return Response.json({ code: 'INVALID_ACTIVITY' }, { status: 400, headers });
  if (!gameEnabled()) return Response.json({ markedCount: 0 }, { headers });
  try {
    const markedCount = await gameRpc<number>('earn_more_mark_prediction_viewed', { p_user_id: userId, p_round_ids: body.roundIds as string[] });
    return Response.json({ markedCount }, { headers });
  } catch {
    return Response.json({ code: 'EARN_MORE_NOTIFICATION_UPDATE_FAILED' }, { status: 503, headers });
  }
}
