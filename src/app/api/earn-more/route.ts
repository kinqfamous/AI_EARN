import { gameDb, gameEnabled, gameRpc, gameUser, headers } from '@/lib/earn-more/server';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const userId = await gameUser(request);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  try {
    const [activities, config, rounds, terms, acceptances, wallet, subscriptions, summary, settlements] = await Promise.all([
      gameDb<Array<Record<string, unknown>>>('earn_activities?select=id,activity_type,display_name,description,enabled,route,eligibility,configuration'),
      gameDb<Array<{ enabled: boolean }>>('prediction_config?select=enabled&id=eq.1'),
      gameDb<Array<Record<string, unknown>>>('prediction_rounds?select=id,status,entry_cost,max_user_diamonds,max_pool,fee_bps,audience,number_min,number_max,number_options,terms_version,opens_at,closes_at,seed_commitment,seed_reveal,draw_counter,winning_number,pool,entry_count,completed_at,created_at&order=created_at.desc&limit=5'),
      gameDb<Array<{ version: string; reference: string; body: string; active: boolean }>>('prediction_terms?select=version,reference,body,active&order=effective_at.desc'),
      gameDb<Array<{ terms_version: string }>>(`prediction_terms_acceptances?select=terms_version&user_id=eq.${userId}`),
      gameDb<Array<{ available_diamonds: string }>>(`diamond_wallets?select=available_diamonds&user_id=eq.${userId}`),
      gameDb<Array<{ id: string }>>(`user_subscriptions?select=id&user_id=eq.${userId}&status=eq.active&plan_id=neq.free&activated_at=lte.${encodeURIComponent(new Date().toISOString())}&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&limit=1`),
      gameRpc<{ unclaimedDiamonds: string; unclaimedCount: number }>('prediction_user_summary', { p_user_id: userId }),
      gameDb<Array<{ round_id: string; gross_pool: string; fee: string; distributable: string; winning_entries: number }>>('prediction_settlements?select=round_id,gross_pool,fee,distributable,winning_entries&order=settled_at.desc&limit=10'),
    ]);
    const enabled = gameEnabled() && Boolean(config[0]?.enabled);
    const live = rounds.find((r) => ['scheduled','open','entries_closed','settling','settlement_failed'].includes(String(r.status)));
    const recent = rounds.find((r) => r.status === 'completed');
    const applicableTerms = terms.find((t) => t.version === live?.terms_version) ?? terms.find((t) => t.active) ?? null;
    return Response.json({ serverTime: new Date().toISOString(), enabled, activities: activities.map((a) => ({ ...a, enabled: enabled && Boolean(a.enabled) })), round: live ?? recent ?? null, recentRound: recent ?? null, settlement: settlements.find((s) => s.round_id === (live ?? recent)?.id) ?? null, terms: applicableTerms, termsAccepted: Boolean(applicableTerms && acceptances.some((a) => a.terms_version === applicableTerms.version)), availableDiamonds: wallet[0]?.available_diamonds ?? '0', hasPaidMembership: subscriptions.length > 0, unclaimedDiamonds: summary.unclaimedDiamonds, unclaimedCount: summary.unclaimedCount }, { headers });
  } catch {
    if (!gameEnabled()) return Response.json({ serverTime: new Date().toISOString(), enabled: false, activities: [], round: null, recentRound: null, settlement: null, terms: null, termsAccepted: false, availableDiamonds: '0', hasPaidMembership: false, unclaimedDiamonds: '0', unclaimedCount: 0 }, { headers });
    return Response.json({ code: 'PREDICTION_UNAVAILABLE' }, { status: 503, headers });
  }
}
