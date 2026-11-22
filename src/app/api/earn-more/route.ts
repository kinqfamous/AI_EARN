import { spinEnabled, stakeEnabled } from '@/lib/diamond-spin/server';
import { logFlipAvailabilityFailure } from '@/lib/diamond-flip/server';
import { gameDb, gameEnabled, gameRpc, gameUser, headers } from '@/lib/earn-more/server';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const userId = await gameUser(request);
  if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  try {
    const [activities, config, rounds, recentRounds, terms, acceptances, wallet, subscriptions, summary, diamondFlip, diamondSpin] = await Promise.all([
      gameDb<Array<Record<string, unknown>>>('earn_activities?select=id,activity_type,display_name,description,enabled,route,eligibility,configuration'),
      gameDb<Array<{ enabled: boolean; fee_bps: number }>>('prediction_config?select=enabled,fee_bps&id=eq.1'),
      gameDb<Array<Record<string, unknown>>>('prediction_rounds?select=id,status,entry_cost,max_user_diamonds,max_pool,fee_bps,audience,number_min,number_max,number_options,terms_version,opens_at,closes_at,seed_commitment,seed_reveal,draw_counter,winning_number,pool,entry_count,completed_at,created_at&status=in.(scheduled,open,entries_closed,settling,settlement_failed)&order=created_at.desc&limit=1'),
      gameDb<Array<Record<string, unknown>>>('prediction_rounds?select=id,status,number_min,number_max,winning_number,completed_at,seed_commitment,seed_reveal,draw_counter&status=eq.completed&order=completed_at.desc,id.desc&limit=1'),
      gameDb<Array<{ version: string; reference: string; body: string; active: boolean }>>('prediction_terms?select=version,reference,body,active&order=effective_at.desc'),
      gameDb<Array<{ terms_version: string }>>(`prediction_terms_acceptances?select=terms_version&user_id=eq.${userId}`),
      gameDb<Array<{ available_diamonds: string }>>(`diamond_wallets?select=available_diamonds&user_id=eq.${userId}`),
      gameDb<Array<{ id: string }>>(`user_subscriptions?select=id&user_id=eq.${userId}&status=eq.active&plan_id=neq.free&activated_at=lte.${encodeURIComponent(new Date().toISOString())}&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&limit=1`),
      gameRpc<{ unclaimedDiamonds: string; unclaimedCount: number }>('prediction_user_summary', { p_user_id: userId }),
      gameRpc<{ visible: boolean; state: string; launchAt: string | null; version: string }>('diamond_flip_availability', { p_user: userId, p_testing: false }).catch((error) => { logFlipAvailabilityFailure(error); return null; }),
      spinEnabled() ? gameRpc<{ state: string; launchAt: string | null }>('diamond_spin_availability', {}).catch(() => null) : null,
    ]);
    const enabled = gameEnabled() && Boolean(config[0]?.enabled);
    const live = rounds[0] ?? null;
    const recent = recentRounds[0] ?? null;
    const applicableTerms = terms.find((t) => t.version === live?.terms_version) ?? terms.find((t) => t.active) ?? null;
    const [currentEntries, currentEntryCount] = live ? await Promise.all([
      gameDb<Array<Record<string, unknown>>>(`prediction_entries?select=id,round_id,number,stake,created_at,prediction_allocations(id,amount,claimed_at),prediction_refunds(amount,reason)&round_id=eq.${live.id}&user_id=eq.${userId}&order=created_at.asc,id.asc&limit=1000`),
      gameRpc<string>('prediction_current_entry_count', { p_user_id: userId, p_round_id: live.id }),
    ]) : [[], '0'];
    return Response.json({ serverTime: new Date().toISOString(), enabled, platformFeeBps: config[0]?.fee_bps ?? null, diamondFlipUnavailable: diamondFlip === null, stakeEnabled: stakeEnabled(), activities: activities.filter((a) => (a.id !== 'diamond_flip' || diamondFlip?.visible) && (a.id !== 'diamond_spin' || diamondSpin)).map((a) => a.id === 'diamond_flip' ? ({ ...a, enabled: diamondFlip?.state === 'active', configuration: { state: diamondFlip?.state, launchAt: diamondFlip?.launchAt } }) : a.id === 'diamond_spin' ? ({ ...a, enabled: diamondSpin?.state === 'active', configuration: diamondSpin }) : ({ ...a, enabled: a.id === 'predict_number' ? enabled && Boolean(a.enabled) : Boolean(a.enabled) })), round: live, recentRound: recent, currentEntries, currentEntryCount, terms: applicableTerms, termsAccepted: Boolean(applicableTerms && acceptances.some((a) => a.terms_version === applicableTerms.version)), availableDiamonds: wallet[0]?.available_diamonds ?? '0', hasPaidMembership: subscriptions.length > 0, unclaimedDiamonds: summary.unclaimedDiamonds, unclaimedCount: summary.unclaimedCount }, { headers });
  } catch {
    if (!gameEnabled()) return Response.json({ serverTime: new Date().toISOString(), enabled: false, platformFeeBps: null, activities: [], round: null, recentRound: null, currentEntries: [], currentEntryCount: '0', terms: null, termsAccepted: false, availableDiamonds: '0', hasPaidMembership: false, unclaimedDiamonds: '0', unclaimedCount: 0 }, { headers });
    return Response.json({ code: 'PREDICTION_UNAVAILABLE' }, { status: 503, headers });
  }
}
