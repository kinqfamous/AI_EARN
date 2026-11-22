begin;

-- Track bonus capacity separately so it never consumes a regular daily slot.
-- Existing reward allocations and completion still enforce monetary caps and minting.
create table game_private.diamond_spin_crown_usage (
  chat_request_id uuid primary key,
  user_id uuid not null references auth.users(id),
  utc_day date not null
);
create index diamond_spin_crown_usage_day on game_private.diamond_spin_crown_usage(user_id,utc_day);

create or replace function public.subscription_reward_buckets(p_user_id uuid,p_utc_date date,
 p_chat_request_id uuid default '00000000-0000-0000-0000-000000000000',p_at timestamptz default statement_timestamp())
returns table(bucket_type text,subscription_id uuid,policy_version_id bigint,slots integer,budget integer,cap integer,
 used integer,historical_earned bigint,reserved_earned bigint,day_earned bigint)
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_cutover timestamptz; v_free_history bigint;
begin
 perform pg_advisory_xact_lock_shared(hashtextextended('subscription-reward-policy-admin',0));
 select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;
 select coalesce(sum(reward_diamonds),0) into v_free_history from public.chat_reward_requests
 where user_id=p_user_id and free_reward and status='completed' and completed_at>=p_at-interval '30 days' and created_at<v_cutover;
 return query
  with current_policy as (
   select distinct on(plan_id) id,plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap
   from public.membership_reward_policy_eligible_versions where effective_at<=p_at
   order by plan_id,effective_at desc,id desc
  ), paid as (
   select 'paid'::text bucket_type,s.id subscription_id,r.id policy_version_id,r.daily_chat_slots slots,
    r.daily_diamond_budget budget,r.thirty_day_diamond_cap cap,
    (select count(*)::integer from public.subscription_reward_allocations a where a.user_id=p_user_id and a.utc_date=p_utc_date
      and a.subscription_id=s.id and (a.status='completed' or (a.status='reserved' and a.assigned_at>p_at-interval '2 minutes')) and a.chat_request_id<>p_chat_request_id and not exists (select 1 from game_private.diamond_spin_crown_usage u where u.chat_request_id=a.chat_request_id)) used,
    s.earned_diamonds::bigint historical_earned,
    -- Completed paid allocations are already included in earned_diamonds.
    -- Only outstanding reservations need to be added to the monthly cap check.
    (select coalesce(sum(a.diamonds),0)::bigint from public.subscription_reward_allocations a where a.user_id=p_user_id
      and a.subscription_id=s.id and a.status='reserved' and a.assigned_at>p_at-interval '2 minutes' and a.chat_request_id<>p_chat_request_id) reserved_earned,
    (select coalesce(sum(a.diamonds),0)::bigint from public.subscription_reward_allocations a where a.user_id=p_user_id
      and a.utc_date=p_utc_date and a.subscription_id=s.id and (a.status='completed' or (a.status='reserved' and a.assigned_at>p_at-interval '2 minutes')) and a.chat_request_id<>p_chat_request_id and not exists (select 1 from game_private.diamond_spin_crown_usage u where u.chat_request_id=a.chat_request_id)) day_earned
   from public.user_subscriptions s join current_policy r on r.plan_id=s.plan_id
   where s.user_id=p_user_id and s.status='active' and s.activated_at<=p_at and s.expires_at>p_at
  ), free_bucket as (
   select 'free'::text bucket_type,null::uuid subscription_id,r.id policy_version_id,r.daily_chat_slots slots,
    r.daily_diamond_budget budget,r.thirty_day_diamond_cap cap,
    (select count(*)::integer from public.subscription_reward_allocations a where a.user_id=p_user_id and a.utc_date=p_utc_date
      and a.bucket_type='free' and (a.status='completed' or (a.status='reserved' and a.assigned_at>p_at-interval '2 minutes')) and a.chat_request_id<>p_chat_request_id and not exists (select 1 from game_private.diamond_spin_crown_usage u where u.chat_request_id=a.chat_request_id)) used,
    v_free_history historical_earned,
    (select coalesce(sum(a.diamonds),0)::bigint from public.subscription_reward_allocations a where a.user_id=p_user_id
      and a.bucket_type='free' and (a.status='completed' or (a.status='reserved' and a.assigned_at>p_at-interval '2 minutes')) and a.chat_request_id<>p_chat_request_id
      and coalesce(a.completed_at,a.assigned_at)>=p_at-interval '30 days') reserved_earned,
    (select coalesce(sum(a.diamonds),0)::bigint from public.subscription_reward_allocations a where a.user_id=p_user_id
      and a.utc_date=p_utc_date and a.bucket_type='free' and (a.status='completed' or (a.status='reserved' and a.assigned_at>p_at-interval '2 minutes')) and a.chat_request_id<>p_chat_request_id and not exists (select 1 from game_private.diamond_spin_crown_usage u where u.chat_request_id=a.chat_request_id)) day_earned
   from current_policy r where r.plan_id='free'
  ) select * from free_bucket union all select * from paid;
end $$;

alter function public.assign_subscription_reward_bucket(uuid,uuid,date)
  rename to assign_subscription_reward_bucket_before_crown;
revoke all on function public.assign_subscription_reward_bucket_before_crown(uuid,uuid,date)
  from public, anon, authenticated, service_role;

create function game_private.diamond_spin_crown_remaining(p_user uuid,p_day date,p_request uuid,p_at timestamptz)
returns integer language sql stable set search_path = pg_catalog, public, game_private as $$
  select greatest(0,(
    coalesce((select sum(chats) from game_private.diamond_spin_crown_rewards where user_id=p_user and utc_day=p_day),0)
    - (select count(*) from game_private.diamond_spin_crown_usage u
      join public.subscription_reward_allocations a on a.chat_request_id=u.chat_request_id
      where u.user_id=p_user and u.utc_day=p_day and u.chat_request_id<>p_request
        and a.utc_date=p_day and (a.status='completed' or (a.status='reserved' and a.assigned_at>p_at-interval '2 minutes')))
  ))::integer
$$;

create function public.assign_subscription_reward_bucket(p_user_id uuid,p_chat_request_id uuid,p_utc_date date)
returns boolean language plpgsql security definer set search_path = pg_catalog, public, game_private as $$
declare
  bucket record;
  assigned boolean;
  at_time timestamptz;
  sequence integer;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user_id::text,0));
  assigned := public.assign_subscription_reward_bucket_before_crown(p_user_id,p_chat_request_id,p_utc_date);
  if assigned then
    delete from game_private.diamond_spin_crown_usage where chat_request_id=p_chat_request_id and user_id=p_user_id;
    return true;
  end if;
  at_time := clock_timestamp();
  if public.admin_user_is_restricted(p_user_id) or p_utc_date <> (at_time at time zone 'UTC')::date or
    game_private.diamond_spin_crown_remaining(p_user_id,p_utc_date,p_chat_request_id,at_time) <= 0
    then return false; end if;
  select b.*, least(div(b.budget::numeric+b.slots-1,nullif(b.slots,0)),
    b.cap::bigint-b.historical_earned-b.reserved_earned)::integer as award
    into bucket
    from public.subscription_reward_buckets(p_user_id,p_utc_date,p_chat_request_id,at_time) b
    where b.budget>0 and b.slots>0 and b.cap::bigint>b.historical_earned+b.reserved_earned
    order by b.used::numeric/b.slots, b.bucket_type,b.subscription_id
    limit 1;
  if not found then return false; end if;
  select coalesce(max(sequence_no),0)+1 into sequence
    from public.subscription_reward_allocations where user_id=p_user_id and utc_date=p_utc_date
      and status in ('reserved','completed') and chat_request_id<>p_chat_request_id;
  insert into public.subscription_reward_allocations(user_id,chat_request_id,utc_date,sequence_no,bucket_type,
    subscription_id,policy_version_id,bucket_ordinal,diamonds,status)
    values(p_user_id,p_chat_request_id,p_utc_date,sequence,bucket.bucket_type,bucket.subscription_id,
      bucket.policy_version_id,bucket.used+1,bucket.award,'reserved')
  on conflict(chat_request_id) do update set utc_date=excluded.utc_date,sequence_no=excluded.sequence_no,
    bucket_type=excluded.bucket_type,subscription_id=excluded.subscription_id,policy_version_id=excluded.policy_version_id,
    bucket_ordinal=excluded.bucket_ordinal,diamonds=excluded.diamonds,status='reserved',assigned_at=now(),completed_at=null
  where public.subscription_reward_allocations.status='released';
  if not found then return false; end if;
  insert into game_private.diamond_spin_crown_usage(chat_request_id,user_id,utc_day)
    values(p_chat_request_id,p_user_id,p_utc_date)
    on conflict(chat_request_id) do update set utc_day=excluded.utc_day;
  return true;
end
$$;

alter function public.get_authoritative_chat_entitlements(uuid)
  rename to get_authoritative_chat_entitlements_before_crown;
revoke all on function public.get_authoritative_chat_entitlements_before_crown(uuid)
  from public, anon, authenticated, service_role;

create function public.get_authoritative_chat_entitlements(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, game_private as $$
<<entitlements>>
declare
  result jsonb;
  remaining integer;
  awarded integer;
  at_time timestamptz;
  utc_day date;
begin
  result := public.get_authoritative_chat_entitlements_before_crown(p_user_id);
  if not (result->>'policyActive')::boolean or public.admin_user_is_restricted(p_user_id) then return result; end if;
  at_time := clock_timestamp();
  utc_day := (at_time at time zone 'UTC')::date;
  select coalesce(sum(chats),0)::integer into awarded
    from game_private.diamond_spin_crown_rewards r where r.user_id=p_user_id and r.utc_day=entitlements.utc_day;
  if awarded=0 then return result; end if;
  remaining := game_private.diamond_spin_crown_remaining(
    p_user_id,utc_day,'00000000-0000-0000-0000-000000000000',at_time);
  return result || jsonb_build_object('crownBonusChats',awarded,'remainingCrownBonusChats',remaining,
    'dailyChatLimit',(result->>'dailyChatLimit')::integer+awarded,
    'remainingRewardSlots',(result->>'remainingRewardSlots')::integer+least(remaining,
      (select coalesce(sum(ceil(greatest(0,b.cap-b.historical_earned-b.reserved_earned
        - case when b.used<b.slots then greatest(0,b.budget-b.day_earned) else 0 end)::numeric /
        ceil(b.budget::numeric/nullif(b.slots,0)))),0) from public.subscription_reward_buckets(
          p_user_id,utc_day,'00000000-0000-0000-0000-000000000000',at_time) b where b.budget>0 and b.slots>0))
  );
end
$$;

revoke all on game_private.diamond_spin_crown_usage from public, anon, authenticated, service_role;
revoke all on function game_private.diamond_spin_crown_remaining(uuid,date,uuid,timestamptz),
  public.assign_subscription_reward_bucket(uuid,uuid,date), public.get_authoritative_chat_entitlements(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.assign_subscription_reward_bucket(uuid,uuid,date),
  public.get_authoritative_chat_entitlements(uuid) to service_role;

create or replace function public.get_public_diamond_totals()
returns jsonb language sql stable security definer set search_path='' as $$
 with chat_mints as (
  select coalesce(sum(e.eligible_diamonds),0)::numeric amount from public.eligible_chat_earning_events e
  union all
  select coalesce(sum(l.diamonds),0)::numeric from public.chat_reward_ledger l
   where not exists(select 1 from public.eligible_chat_earning_events e where e.user_id=l.user_id and e.chat_request_id=l.chat_request_id)
  union all
  select coalesce(sum(r.reward_diamonds),0)::numeric from public.chat_reward_requests r
   where r.status='completed' and r.free_reward and r.reward_diamonds>0
    and not exists(select 1 from public.eligible_chat_earning_events e where e.user_id=r.user_id and e.chat_request_id=r.chat_request_id)
    and not exists(select 1 from public.chat_reward_ledger l where l.user_id=r.user_id and l.chat_request_id=r.chat_request_id)
 ), totals as (
  select (select sum(amount) from chat_mints)
   +coalesce((select sum(r.diamonds) from public.referral_reward_ledger r where r.event_type='REFERRAL_COMMISSION'),0)
   +coalesce((select sum(a.diamond_delta) from public.admin_reward_adjustments a where a.adjustment_type='support_compensation' and a.diamond_delta>0),0) minted,
   coalesce((select sum(l.burned_delta) from public.withdrawal_wallet_ledger l join public.withdrawals w on w.id=l.withdrawal_id
    where l.event_type='withdrawal_burn' and w.status='completed' and w.completed_at is not null and w.verified_payout_signature is not null),0) withdrawal_burned,
   coalesce((select sum(amount) from public.prediction_fee_burns),0) prediction_burned,
   coalesce((select sum(burned_delta) from public.diamond_flip_ledger),0) flip_burned,
   coalesce((select sum(burned_delta) from public.platform_wallet_operations where action='burn'),0) treasury_burned,
   coalesce((select sum(burned) from game_private.diamond_spin_ledger),0) spin_burned,
   coalesce((select sum(burned) from game_private.stake_ledger),0) stake_burned
 ) select jsonb_build_object('totalDiamondsMinted',minted::text,
  'totalDiamondsBurned',(withdrawal_burned+prediction_burned+flip_burned+treasury_burned+spin_burned+stake_burned)::text,
  'withdrawalDiamondsBurned',withdrawal_burned::text,'predictionDiamondsBurned',prediction_burned::text,
  'diamondSpinDiamondsBurned',spin_burned::text,'stakeDiamondsBurned',stake_burned::text,
  'diamondFlipDiamondsBurned',flip_burned::text,'platformWalletDiamondsBurned',treasury_burned::text) from totals;
$$;
revoke all on function public.get_public_diamond_totals() from public,anon,authenticated;
grant execute on function public.get_public_diamond_totals() to service_role;


-- All risk-bearing equity and segregated obligations must reconcile with their
-- independent journal, position balances, and remaining reservations.
create function game_private.stake_reconciled()
returns boolean language sql stable set search_path = pg_catalog, game_private as $$
  with positions as (
    select pool_id,sum(shares) shares,sum(protected) protected from game_private.stake_positions group by pool_id
  ), journal as (
    select pool_id,sum(equity_delta) equity,sum(protected_delta) protected,sum(pending_delta) pending
    from game_private.stake_ledger group by pool_id
  ), unstakes as (
    select pool_id,sum(amount) pending from game_private.stake_unstakes where completed_at is null group by pool_id
  ), committed as (
    select g.pool_id, sum(f.independent_risk) risk from game_private.stake_fundings f
    join game_private.stake_games g on g.id=f.game_id
    where f.settled_at is null and g.pool_id is not null group by g.pool_id
    union all
    select 'general',sum(general_risk) from game_private.stake_fundings where settled_at is null
  )
  select count(*)>0 and coalesce(bool_and(
    p.equity=coalesce(j.equity,0) and p.shares=coalesce(o.shares,0)
      and p.protected=coalesce(o.protected,0) and p.protected=coalesce(j.protected,0)
      and p.pending=coalesce(u.pending,0) and p.pending=coalesce(j.pending,0)
      and p.exposure=coalesce(c.risk,0)),false)
  from game_private.stake_pools p left join positions o on o.pool_id=p.id
  left join journal j on j.pool_id=p.id left join unstakes u on u.pool_id=p.id left join committed c on c.pool_id=p.id
$$;
revoke all on function game_private.stake_reconciled() from public,anon,authenticated,service_role;

create or replace function public.get_public_roadmap_supply()
returns jsonb language sql stable security definer
set search_path = ''
set statement_timeout = '8s'
as $$
 with minted_burned as (
   select public.get_public_diamond_totals() data
 ), wallets as (
   select coalesce(sum(available_diamonds::numeric),0) available,
     coalesce(sum(reserved_diamonds::numeric),0) reserved
   from public.diamond_wallets
 ), obligations as (
   select
     coalesce((select sum(amount::numeric) from public.prediction_allocations where claimed_at is null),0) prediction,
     coalesce((select sum(diamonds::numeric) from public.referral_reward_ledger where event_type='REFERRAL_COMMISSION' and claimed_at is null),0) referral
 ), reservation_ledger as (
   select user_id, sum(reserved_delta::numeric) amount from (
     select user_id,reserved_delta from public.withdrawal_wallet_ledger
     union all select user_id,reserved_delta from public.prediction_wallet_ledger
     union all select user_id,reserved_delta from public.diamond_flip_ledger
     union all select user_id,reserved_delta from public.community_transfers
   ) l group by user_id
 ), reservation_check as (
   select not exists (
     select 1 from public.diamond_wallets w full join reservation_ledger l using(user_id)
     where coalesce(w.reserved_diamonds,0)::numeric <> coalesce(l.amount,0)
   ) ok
 ), pool as (
   select p.equity::numeric equity,p.claimable::numeric claimable,p.withdrawals::numeric withdrawals,
     game_private.diamond_flip_reconciled_deep() and game_private.diamond_flip_reconciled() ok
   from public.diamond_flip_pool p where p.id=1
 ), stake as (
   select coalesce(sum(equity::numeric+protected+pending),0) locked,game_private.stake_reconciled() ok
   from game_private.stake_pools
 ), amounts as (
   select (m.data->>'totalDiamondsMinted')::numeric minted,
     (m.data->>'totalDiamondsBurned')::numeric burned,
     w.available,
     w.reserved + o.prediction + o.referral + p.equity + p.claimable + p.withdrawals + s.locked locked,
     coalesce(p.ok,false) and s.ok and r.ok accounts_ok
   from minted_burned m cross join wallets w cross join obligations o
   cross join reservation_check r cross join stake s left join pool p on true
 ), checked as (
   select *, minted-burned total,
     accounts_ok and minted>=0 and burned>=0 and available>=0 and locked>=0
       and minted-burned=available+locked reconciled
   from amounts
 )
 select jsonb_build_object(
   'status',case when reconciled then 'verified' else 'unreconciled' end,
   'dataTimestamp',statement_timestamp(),
   'lifetimeMinted',case when reconciled then minted::text end,
   'totalSupply',case when reconciled then total::text end,
   'circulatingSupply',case when reconciled then available::text end,
   'totalBurned',case when reconciled then burned::text end,
   'stakedLocked',case when reconciled then locked::text end
 ) from checked;
$$;
revoke all on function public.get_public_roadmap_supply() from public, anon, authenticated;
grant execute on function public.get_public_roadmap_supply() to service_role;
notify pgrst, 'reload schema';

alter table game_private.diamond_spin_crown_usage enable row level security;

commit;
