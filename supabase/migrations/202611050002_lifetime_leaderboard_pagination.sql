-- Use canonical, immutable earning events for lifetime and period rankings.
-- Wallet reservations and withdrawal burns are deliberately not earning events.
create or replace view public.leaderboard_earning_events with (security_invoker=true) as
  select user_id, eligible_diamonds as amount, earned_at
  from public.eligible_chat_earning_events
  union all
  -- Retain older paid reward ledger entries, while avoiding double-counting
  -- requests already represented by the canonical event table.
  select l.user_id, l.diamonds::bigint, l.completed_at
  from public.chat_reward_ledger l
  where not exists (
    select 1 from public.eligible_chat_earning_events e
    where e.user_id = l.user_id and e.chat_request_id = l.chat_request_id
  )
  union all
  -- Free rewards completed before the canonical-event trigger was installed
  -- remain recoverable from their recorded completed reward requests.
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
     or (adjustment_type = 'fraud_reversal' and diamond_delta < 0);
revoke all on public.leaderboard_earning_events from anon, authenticated;

create or replace function public.get_public_leaderboard(
  p_period text default 'all_time', p_limit integer default 25, p_offset integer default 0
)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare start_at timestamptz; end_at timestamptz; result jsonb;
begin
  if p_period not in ('all_time','daily','weekly','monthly') then raise exception 'Invalid period'; end if;
  if p_limit not between 1 and 100 or p_offset < 0 then raise exception 'Invalid pagination'; end if;
  if p_period='daily' then start_at := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  elsif p_period='weekly' then start_at := date_trunc('week', now() at time zone 'UTC') at time zone 'UTC';
  elsif p_period='monthly' then start_at := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'; end if;
  if p_period <> 'all_time' then end_at := now(); end if;
  with totals as (
    select user_id, greatest(0, sum(amount))::bigint as total
    from public.leaderboard_earning_events
    where (start_at is null or earned_at >= start_at) and (end_at is null or earned_at < end_at)
    group by user_id having sum(amount) > 0
  ), ranked as (
    select row_number() over(order by total desc, user_id asc)::bigint as rank, user_id, total
    from totals
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'rank', rank, 'username', public.mask_public_username(profile.username), 'diamonds', total
    ) order by rank), '[]'::jsonb)
    into result
  from (select * from ranked order by rank limit p_limit offset p_offset) r
  join public.profiles profile using(user_id);
  return result;
end $$;
revoke all on function public.get_public_leaderboard(text,integer,integer) from public, anon, authenticated;
grant execute on function public.get_public_leaderboard(text,integer,integer) to service_role;

create or replace function public.get_my_leaderboard()
returns jsonb language plpgsql stable security definer set search_path = public, auth, pg_temp as $$
declare result jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  with totals as (
    select user_id, greatest(0, sum(amount))::bigint as total
    from public.leaderboard_earning_events group by user_id having sum(amount) > 0
  ), ranked as (
    select row_number() over(order by total desc, user_id asc)::bigint as rank, user_id, total from totals
  )
  select jsonb_build_object('rank', r.rank, 'username', p.username, 'lifetimeDiamonds', r.total)
    into result from ranked r join public.profiles p using(user_id) where r.user_id = auth.uid();
  return coalesce(result, jsonb_build_object(
    'rank', null, 'username', (select username from public.profiles where user_id = auth.uid()), 'lifetimeDiamonds', 0
  ));
end $$;
revoke all on function public.get_my_leaderboard() from public, anon;
grant execute on function public.get_my_leaderboard() to authenticated;

-- Keep global gross minted totals aligned with the same chat history sources;
-- fraud reversals are corrections, not new minting events or diamond burns.
create or replace function public.get_public_diamond_totals()
returns jsonb language sql stable security definer set search_path = '' as $$
  with chat_mints as (
    select coalesce(sum(e.eligible_diamonds), 0)::numeric as amount
    from public.eligible_chat_earning_events e
    union all
    select coalesce(sum(l.diamonds), 0)::numeric
    from public.chat_reward_ledger l
    where not exists (
      select 1 from public.eligible_chat_earning_events e
      where e.user_id = l.user_id and e.chat_request_id = l.chat_request_id
    )
    union all
    select coalesce(sum(r.reward_diamonds), 0)::numeric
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
  ), totals as (
    select
      (select coalesce(sum(amount), 0) from chat_mints)
        + coalesce((select sum(r.diamonds) from public.referral_reward_ledger r where r.event_type = 'REFERRAL_COMMISSION'), 0)
        + coalesce((select sum(a.diamond_delta) from public.admin_reward_adjustments a
                    where a.adjustment_type = 'support_compensation' and a.diamond_delta > 0), 0) as minted,
      coalesce((select sum(l.burned_delta)
                from public.withdrawal_wallet_ledger l
                join public.withdrawals w on w.id = l.withdrawal_id
                where l.event_type = 'withdrawal_burn' and w.status = 'completed'
                  and w.completed_at is not null and w.verified_payout_signature is not null), 0) as burned
  )
  select jsonb_build_object('totalDiamondsMinted', minted::text, 'totalDiamondsBurned', burned::text)
  from totals;
$$;
revoke all on function public.get_public_diamond_totals() from public, anon, authenticated;
grant execute on function public.get_public_diamond_totals() to service_role;
