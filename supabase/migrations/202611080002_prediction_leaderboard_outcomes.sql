-- Include settled Predict Number results in leaderboard diamond totals.
-- Each player's result is net of their stakes: allocation/refund minus stake.
-- Cancelled rounds are excluded because all stakes are returned.
create or replace view public.leaderboard_earning_events with (security_invoker=true) as
  select user_id, eligible_diamonds as amount, earned_at
  from public.eligible_chat_earning_events
  union all
  -- Retain older paid reward ledger entries without double-counting canonical events.
  select l.user_id, l.diamonds::bigint, l.completed_at
  from public.chat_reward_ledger l
  where not exists (
    select 1 from public.eligible_chat_earning_events e
    where e.user_id = l.user_id and e.chat_request_id = l.chat_request_id
  )
  union all
  -- Recover pre-canonical free rewards from completed reward requests.
  select r.user_id, r.reward_diamonds, r.completed_at
  from public.chat_reward_requests r
  where r.status = 'completed' and r.free_reward and r.reward_diamonds > 0
    and not exists (
      select 1 from public.eligible_chat_earning_events e
      where e.user_id = r.user_id and e.chat_request_id = r.chat_request_id
    )
    and not exists (
      select 1 from public.chat_reward_ledger l
      where l.user_id = r.user_id and l.chat_request_id = r.chat_request_id
    )
  union all
  select referrer_user_id,
    case when event_type = 'FRAUD_REVERSAL' then -diamonds else diamonds end,
    created_at
  from public.referral_reward_ledger
  where event_type in ('REFERRAL_COMMISSION', 'FRAUD_REVERSAL')
  union all
  select user_id, diamond_delta, created_at
  from public.admin_reward_adjustments
  where (adjustment_type = 'support_compensation' and diamond_delta > 0)
     or (adjustment_type = 'fraud_reversal' and diamond_delta < 0)
  union all
  select e.user_id,
    sum(coalesce(a.amount, 0) + coalesce(f.amount, 0) - e.stake)::bigint as amount,
    s.settled_at as earned_at
  from public.prediction_entries e
  join public.prediction_settlements s on s.round_id = e.round_id
  left join public.prediction_allocations a on a.entry_id = e.id
  left join public.prediction_refunds f on f.entry_id = e.id
  group by e.user_id, e.round_id, s.settled_at;

revoke all on public.leaderboard_earning_events from anon, authenticated;
