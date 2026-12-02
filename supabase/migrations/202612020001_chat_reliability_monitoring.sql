begin;

create table public.chat_reliability_events (
  correlation_id uuid not null,
  chat_request_id uuid not null,
  account_ref text not null check (account_ref ~ '^[0-9a-f]{24}$'),
  membership_tier text not null default 'unknown' check (membership_tier ~ '^(unknown|free|starter|basic|pro|business|elite)([+](starter|basic|pro|business|elite))*$'),
  daily_chats_used integer check (daily_chats_used >= 0),
  daily_chat_limit integer check (daily_chat_limit >= 0),
  rolling_reward_capacity_remaining bigint check (rolling_reward_capacity_remaining >= 0),
  reward_eligible boolean,
  reservation_outcome text not null default 'not_attempted'
    check (reservation_outcome in ('not_attempted','reserved','limit_reached','failed')),
  reservation_release_outcome text not null default 'not_attempted'
    check (reservation_release_outcome in ('not_attempted','released','failed')),
  ai_provider_outcome text not null default 'not_started'
    check (ai_provider_outcome in ('not_started','running','succeeded','failed','cancelled')),
  settlement_outcome text not null default 'not_attempted'
    check (settlement_outcome in ('not_attempted','rewarded','zero_diamond','failed')),
  error_category text not null default 'none'
    check (error_category in ('none','daily_limit','auth','restricted','maintenance','validation','configuration','reservation','reward_access_defect','ai_provider','ai_timeout','ai_empty_response','chat_history','settlement','release','database','day_changed','other')),
  phase text not null,
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key(account_ref,correlation_id,chat_request_id)
);

create index chat_reliability_events_created_idx on public.chat_reliability_events(created_at desc);
create index chat_reliability_events_tier_created_idx on public.chat_reliability_events(membership_tier,created_at desc);
create index chat_reliability_events_account_idx on public.chat_reliability_events(account_ref, membership_tier, created_at desc);
create index chat_reliability_events_failures_idx on public.chat_reliability_events(error_category, created_at desc)
  where error_category <> 'none';
create index chat_reliability_events_retention_idx on public.chat_reliability_events(created_at,correlation_id,chat_request_id)
  where error_category <> 'reward_access_defect';

alter table public.chat_reliability_events enable row level security;
revoke all on public.chat_reliability_events from public, anon, authenticated;
grant select, insert, update on public.chat_reliability_events to service_role;

create or replace function public.record_chat_reliability_event(
  p_correlation_id uuid, p_chat_request_id uuid, p_account_ref text, p_membership_tier text,
  p_daily_chats_used integer, p_daily_chat_limit integer, p_rolling_reward_capacity_remaining bigint,
  p_reward_eligible boolean, p_reservation_outcome text, p_reservation_release_outcome text, p_ai_provider_outcome text,
  p_settlement_outcome text, p_error_category text, p_phase text, p_duration_ms integer default null
) returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_correlation_id is null or p_chat_request_id is null or p_account_ref !~ '^[0-9a-f]{24}$'
     or p_membership_tier !~ '^(unknown|free|starter|basic|pro|business|elite)([+](starter|basic|pro|business|elite))*$'
     or p_phase not in ('reserved','reservation_failed','ai_started','ai_failed','ai_succeeded','settlement_succeeded','settlement_failed','history_failed','release_failed','request_failed')
     or p_duration_ms < 0 then raise exception 'Invalid chat reliability event'; end if;
  insert into public.chat_reliability_events(correlation_id,chat_request_id,account_ref,membership_tier,
    daily_chats_used,daily_chat_limit,rolling_reward_capacity_remaining,reward_eligible,
    reservation_outcome,reservation_release_outcome,ai_provider_outcome,settlement_outcome,error_category,phase,duration_ms)
  values(p_correlation_id,p_chat_request_id,p_account_ref,p_membership_tier,p_daily_chats_used,p_daily_chat_limit,
    p_rolling_reward_capacity_remaining,p_reward_eligible,p_reservation_outcome,p_reservation_release_outcome,p_ai_provider_outcome,
    p_settlement_outcome,p_error_category,p_phase,p_duration_ms)
  on conflict(account_ref,correlation_id,chat_request_id) do update set
    daily_chats_used=coalesce(excluded.daily_chats_used,chat_reliability_events.daily_chats_used),
    daily_chat_limit=coalesce(excluded.daily_chat_limit,chat_reliability_events.daily_chat_limit),
    rolling_reward_capacity_remaining=coalesce(excluded.rolling_reward_capacity_remaining,chat_reliability_events.rolling_reward_capacity_remaining),
    reward_eligible=coalesce(excluded.reward_eligible,chat_reliability_events.reward_eligible),
    reservation_outcome=case when excluded.reservation_outcome='not_attempted' then chat_reliability_events.reservation_outcome else excluded.reservation_outcome end,
    reservation_release_outcome=case when excluded.reservation_release_outcome='not_attempted' then chat_reliability_events.reservation_release_outcome else excluded.reservation_release_outcome end,
    ai_provider_outcome=case when excluded.ai_provider_outcome='not_started' then chat_reliability_events.ai_provider_outcome else excluded.ai_provider_outcome end,
    settlement_outcome=case when excluded.settlement_outcome='not_attempted' then chat_reliability_events.settlement_outcome else excluded.settlement_outcome end,
    error_category=case when chat_reliability_events.error_category='none' then excluded.error_category else chat_reliability_events.error_category end,
    phase=excluded.phase,duration_ms=coalesce(excluded.duration_ms,chat_reliability_events.duration_ms),updated_at=clock_timestamp();
end
$$;
revoke all on function public.record_chat_reliability_event(uuid,uuid,text,text,integer,integer,bigint,boolean,text,text,text,text,text,text,integer)
  from public,anon,authenticated;
grant execute on function public.record_chat_reliability_event(uuid,uuid,text,text,integer,integer,bigint,boolean,text,text,text,text,text,text,integer)
  to service_role;

-- Add entitlement context to the existing reservation result so the chat route
-- can record monitoring data without issuing an extra query on every chat.
create or replace function public.reserve_eligible_chat_request(
  p_user_id uuid,p_chat_request_id uuid,p_utc_date date
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_req public.chat_reward_requests%rowtype;
  v_cutover timestamptz;
  v_limit integer;
  v_used integer;
  v_reset timestamptz;
  v_remaining bigint;
  v_tier text;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null or p_chat_request_id is null or p_utc_date is null
     or p_utc_date<>(clock_timestamp() at time zone 'UTC')::date then
    raise exception 'Invalid chat request';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user_id::text,0));
  select * into v_req from public.chat_reward_requests
    where user_id=p_user_id and chat_request_id=p_chat_request_id for update;
  if found and v_req.status='completed' then
    return jsonb_build_object('state','completed','diamonds',v_req.reward_diamonds::text);
  end if;
  if found and v_req.status='reserved' and v_req.created_at>clock_timestamp()-interval '2 minutes' then
    return jsonb_build_object('state','in_progress');
  end if;
  update public.chat_reward_requests set status='released'
    where user_id=p_user_id and utc_date=p_utc_date and status='reserved'
      and created_at<=clock_timestamp()-interval '2 minutes';
  update public.subscription_reward_allocations set status='released'
    where user_id=p_user_id and utc_date=p_utc_date and status='reserved'
      and assigned_at<=clock_timestamp()-interval '2 minutes';
  if v_req.user_id is not null and v_req.status='reserved' then
    update public.subscription_reward_allocations set status='released'
      where chat_request_id=p_chat_request_id and status='reserved';
  end if;
  select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;
  select coalesce((select max(reset_at) from public.admin_chat_quota_resets
    where user_id=p_user_id and utc_date=p_utc_date),
    date_trunc('day',clock_timestamp() at time zone 'UTC') at time zone 'UTC') into v_reset;
  if clock_timestamp()<v_cutover then
    select coalesce(sum(daily_chat_limit_snapshot),0)::integer into v_limit
      from public.user_subscriptions where user_id=p_user_id and status='active'
        and activated_at<=clock_timestamp() and expires_at>clock_timestamp();
    if v_limit=0 then
      select daily_chat_limit into v_limit from public.membership_plans where id='free' and enabled;
    end if;
  else
    select (select f.daily_chat_slots from public.membership_reward_policy_eligible_versions f
      where f.plan_id='free' and f.effective_at<=clock_timestamp()
      order by f.effective_at desc,f.id desc limit 1)
      +coalesce(sum(r.daily_chat_slots),0)::integer into v_limit
    from public.user_subscriptions s join lateral (
      select daily_chat_slots from public.membership_reward_policy_eligible_versions p
      where p.plan_id=s.plan_id and p.effective_at<=clock_timestamp()
      order by p.effective_at desc,p.id desc limit 1
    ) r on true
    where s.user_id=p_user_id and s.status='active'
      and s.activated_at<=clock_timestamp() and s.expires_at>clock_timestamp();
  end if;
  select coalesce(string_agg(plan_id,'+' order by plan_id),'free') into v_tier from (
    select distinct plan_id from public.user_subscriptions where user_id=p_user_id and status='active'
      and activated_at<=clock_timestamp() and expires_at>clock_timestamp()
  ) active_plans;
  select count(*)::integer into v_used from public.chat_reward_requests
    where user_id=p_user_id and utc_date=p_utc_date and created_at>=v_reset
      and status in ('reserved','completed') and chat_request_id<>p_chat_request_id;
  select coalesce(sum(greatest(0,b.cap-b.historical_earned-b.reserved_earned)),0)::bigint into v_remaining
    from public.subscription_reward_buckets(p_user_id,p_utc_date,p_chat_request_id,clock_timestamp()) b;
  if coalesce(v_limit,0)<=0 then raise exception 'Chat is unavailable for this account'; end if;
  if v_used>=v_limit then
    return jsonb_build_object('state','limit_reached','claimed',false,
      'dailyLimit',v_limit,'used',v_used,'membershipTier',v_tier,
      'rollingRewardCapacityRemaining',v_remaining,'rollingRewardEligible',v_remaining>0);
  end if;
  if v_req.user_id is not null then
    update public.chat_reward_requests set status='reserved',utc_date=p_utc_date,
      reward_diamonds=0,free_reward=false,created_at=clock_timestamp(),completed_at=null
      where user_id=p_user_id and chat_request_id=p_chat_request_id;
  else
    insert into public.chat_reward_requests(user_id,chat_request_id,utc_date)
      values(p_user_id,p_chat_request_id,p_utc_date);
  end if;
  if clock_timestamp()>=v_cutover then
    perform public.assign_subscription_reward_bucket(p_user_id,p_chat_request_id,p_utc_date);
  end if;
  return jsonb_build_object('state','reserved','claimed',true,
    'dailyLimit',v_limit,'used',v_used+1,'membershipTier',v_tier,
    'rollingRewardCapacityRemaining',v_remaining,'rollingRewardEligible',v_remaining>0);
end $$;
revoke all on function public.reserve_eligible_chat_request(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.reserve_eligible_chat_request(uuid,uuid,date) to service_role;

create or replace function public.admin_chat_reliability_snapshot(
  p_since timestamptz default now()-interval '7 days', p_until timestamptz default now(), p_tier text default 'all',
  p_defect_limit integer default 50, p_defect_offset integer default 0
)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,auth as $$
declare
  v_now timestamptz := statement_timestamp();
  v_until timestamptz := least(coalesce(p_until,v_now),v_now);
  v_since timestamptz := greatest(coalesce(p_since,least(coalesce(p_until,v_now),v_now)-interval '7 days'),
    least(coalesce(p_until,v_now),v_now)-interval '90 days');
  v_result jsonb;
  v_defect_limit integer := least(greatest(coalesce(p_defect_limit,50),1),100);
  v_defect_offset integer := greatest(coalesce(p_defect_offset,0),0);
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_tier not in ('all','free','starter','basic','pro','business','elite') then raise exception 'Invalid membership filter'; end if;

  with active as (
    select s.user_id,s.plan_id,s.id subscription_id
    from public.user_subscriptions s
    where s.status='active' and s.activated_at<=v_now and s.expires_at>v_now
  ), cohort as (
    select u.id user_id from auth.users u where p_tier in ('all','free')
    union
    select a.user_id from active a where p_tier not in ('all','free') and a.plan_id=p_tier
  ), user_plan as (
    select u.user_id, count(distinct a.plan_id) paid_plan_count,
      coalesce(bool_or(a.plan_id='starter'),false) starter,
      coalesce(bool_or(a.plan_id='basic'),false) basic,
      coalesce(bool_or(a.plan_id='pro'),false) pro,
      coalesce(bool_or(a.plan_id='business'),false) business,
      coalesce(bool_or(a.plan_id='elite'),false) elite
    from cohort u left join active a on a.user_id=u.user_id
    where p_tier<>'free' or not exists(select 1 from active x where x.user_id=u.user_id)
    group by u.user_id
  ), buckets as (
    select p.user_id, p.paid_plan_count, b.bucket_type, b.subscription_id, s.plan_id,
      b.cap, b.historical_earned, b.reserved_earned,
      greatest(0,b.cap-b.historical_earned-b.reserved_earned)::bigint remaining
    from user_plan p
    cross join lateral public.subscription_reward_buckets(p.user_id,(v_now at time zone 'UTC')::date,
      '00000000-0000-0000-0000-000000000000'::uuid,v_now) b
    left join public.user_subscriptions s on s.id=b.subscription_id and s.user_id=p.user_id
  ), membership_buckets as (
    select case when bucket_type='free' then 'free' else plan_id end tier,
      count(distinct user_id)::bigint bucket_users,
      count(distinct user_id) filter(where remaining=0)::bigint exhausted_users,
      count(distinct user_id) filter(where cap>0 and remaining>0 and (cap-remaining)::numeric/cap>=0.8)::bigint approaching_users,
      coalesce(sum(remaining),0)::bigint remaining_capacity
    from buckets
    where (bucket_type='free' and (p_tier='all' or p_tier='free'))
       or (bucket_type='paid' and (p_tier='all' or p_tier=plan_id))
    group by 1
  ), current_users as (
    select 'free' tier,count(*)::bigint active_users from user_plan where paid_plan_count=0
    union all select 'starter',count(*) from user_plan where starter
    union all select 'basic',count(*) from user_plan where basic
    union all select 'pro',count(*) from user_plan where pro
    union all select 'business',count(*) from user_plan where business
    union all select 'elite',count(*) from user_plan where elite
  ), policies as (
    select distinct on(plan_id) plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap
    from public.membership_reward_policy_eligible_versions where effective_at<=v_now
    order by plan_id,effective_at desc,id desc
  ), tier_rows as (
    select p.plan_id tier,p.daily_chat_slots,p.daily_diamond_budget,p.thirty_day_diamond_cap,
      coalesce(u.active_users,0) active_users,coalesce(b.bucket_users,0) bucket_users,
      coalesce(b.approaching_users,0) approaching_users,coalesce(b.exhausted_users,0) exhausted_users,
      coalesce(b.remaining_capacity,0) remaining_capacity
    from policies p left join current_users u on u.tier=p.plan_id
      left join membership_buckets b on b.tier=p.plan_id
    where p.plan_id in ('free','starter','basic','pro','business','elite')
      and (p_tier='all' or p.plan_id=p_tier)
  ), rpc_checks as (
    select u.id user_id,p.paid_plan_count,
      public.get_authoritative_chat_entitlements(u.id) response
    from auth.users u join user_plan p on p.user_id=u.id
  ), mismatch as (
    select count(*)::bigint total from rpc_checks r
    where coalesce((r.response->>'isFreeFallback')::boolean,false)<>(r.paid_plan_count=0)
       or coalesce((r.response->>'activeSubscriptionCount')::integer,0)<>r.paid_plan_count
  ), paid_bucket_mismatch as (
    select count(distinct b.user_id)::bigint total from buckets b
    join rpc_checks r on r.user_id=b.user_id
    join lateral jsonb_array_elements(coalesce(r.response->'activeSubscriptions','[]'::jsonb)) item
      on item->>'id'=b.subscription_id::text
    where b.bucket_type='paid'
      and ((item->>'monthlyDiamondCap')::bigint<>b.cap
        or (item->>'remainingDiamondCapacity')::bigint<>greatest(0,b.cap-b.historical_earned))
  ), multiple as (select count(*)::bigint total from user_plan where paid_plan_count>1),
  request_events as (
    select * from public.chat_reliability_events where created_at>=v_since and created_at<=v_until
      and (p_tier='all' or membership_tier=p_tier or membership_tier like p_tier||'+%' or membership_tier like '%+'||p_tier||'+%' or membership_tier like '%+'||p_tier)
  ), transitions as (
    select account_ref,membership_tier,created_at,reward_eligible,
      lag(reward_eligible) over(partition by account_ref,membership_tier order by created_at,correlation_id,chat_request_id) previous_eligible
    from public.chat_reliability_events
    where created_at>=v_until-interval '90 days' and created_at<=v_until
      and (p_tier='all' or membership_tier=p_tier or membership_tier like p_tier||'+%' or membership_tier like '%+'||p_tier||'+%' or membership_tier like '%+'||p_tier)
  ),
  recent_restored as (select count(distinct account_ref)::bigint total from transitions
    where created_at>=v_since and created_at<=v_until and reward_eligible=true and previous_eligible=false),
  category_counts as (select coalesce(jsonb_object_agg(error_category,n),'{}'::jsonb) value from (
    select error_category,count(*)::text n from request_events where error_category not in ('none','daily_limit')
    group by error_category) x),
  defect_events as (select * from request_events
    where error_category='reward_access_defect' and reservation_outcome='failed'
      and rolling_reward_capacity_remaining=0 and daily_chats_used<daily_chat_limit
    order by created_at desc,correlation_id desc,chat_request_id desc),
  defects as (select coalesce(jsonb_agg(jsonb_build_object('accountRef',account_ref,'correlationId',correlation_id,
       'chatRequestId',chat_request_id,'tier',membership_tier,'createdAt',created_at,'dailyChatsUsed',daily_chats_used,
       'dailyChatLimit',daily_chat_limit,'errorCategory',error_category,'phase',phase)
       order by created_at desc,correlation_id desc,chat_request_id desc),'[]'::jsonb) items
    from (select * from defect_events limit v_defect_limit offset v_defect_offset) page),
  defect_count as (select count(*)::bigint total from defect_events)
  select jsonb_build_object(
    'asOf',v_now,'since',v_since,'until',v_until,'windowDays',extract(epoch from(v_until-v_since))/86400,
    'tiers',(select coalesce(jsonb_agg(to_jsonb(t) order by case tier when 'free' then 0 when 'starter' then 1 when 'basic' then 2 when 'pro' then 3 when 'business' then 4 else 5 end),'[]'::jsonb) from tier_rows t),
    'subscriptionHealth',jsonb_build_object('multipleActivePlanUsers',(select total from multiple),'freeClassificationMismatches',(select total from mismatch),'paidRewardBucketMismatches',(select total from paid_bucket_mismatch)),
    'chatReliability',jsonb_build_object(
      'requests',count(*),'successful',count(*) filter(where settlement_outcome in ('rewarded','zero_diamond')),
      'zeroDiamondSuccessful',count(*) filter(where settlement_outcome='zero_diamond'),
      'dailyLimitRejections',count(*) filter(where reservation_outcome='limit_reached'),
      'failed',count(*) filter(where error_category not in ('none','daily_limit')),
      'reservationFailures',count(*) filter(where reservation_outcome='failed'),
      'aiFailures',count(*) filter(where ai_provider_outcome='failed'),
      'settlementFailures',count(*) filter(where settlement_outcome='failed'),
      'failedByCategory',(select value from category_counts),
      'potentialChatAccessDefects',(select total from defect_count),
      'recentPotentialChatAccessDefects',(select count(*) from request_events where created_at>=v_now-interval '15 minutes' and error_category='reward_access_defect' and reservation_outcome='failed' and rolling_reward_capacity_remaining=0 and daily_chats_used<daily_chat_limit),
      'recentFailedRequests',(select count(*) from request_events where created_at>=v_now-interval '15 minutes' and error_category not in ('none','daily_limit')),
      'recentReservationFailures',(select count(*) from request_events where created_at>=v_now-interval '15 minutes' and reservation_outcome='failed'),
      'recentSettlementFailures',(select count(*) from request_events where created_at>=v_now-interval '15 minutes' and settlement_outcome='failed'),
      'recentZeroDiamondChats',(select count(*) from request_events where created_at>=v_now-interval '15 minutes' and settlement_outcome='zero_diamond'),
      'potentialDefects',(select items from defects),
      'potentialDefectsTotal',(select total from defect_count),
      'potentialDefectsLimit',v_defect_limit,'potentialDefectsOffset',v_defect_offset,
      'restoredEligibilityObserved',(select total from recent_restored)
    )
  ) into v_result from request_events;
  return v_result;
end
$$;
revoke all on function public.admin_chat_reliability_snapshot(timestamptz,timestamptz,text,integer,integer) from public,anon,authenticated;
grant execute on function public.admin_chat_reliability_snapshot(timestamptz,timestamptz,text,integer,integer) to service_role;

-- Retain 180 days of ordinary telemetry. Confirmed reward-access defects are
-- unresolved critical records and are intentionally retained for manual review.
-- A 5,000-row batch bounds lock time; the existing hourly subscription job calls
-- this RPC repeatedly until the old backlog is gone.
create or replace function public.cleanup_chat_reliability_events(p_batch_size integer default 5000)
returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_deleted integer;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  with expired as (
    select ctid from public.chat_reliability_events
    where created_at < statement_timestamp()-interval '180 days'
      and error_category <> 'reward_access_defect'
    order by created_at,correlation_id,chat_request_id
    limit least(greatest(coalesce(p_batch_size,5000),1),5000)
    for update skip locked
  )
  delete from public.chat_reliability_events e using expired x where e.ctid=x.ctid;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end $$;
revoke all on function public.cleanup_chat_reliability_events(integer) from public,anon,authenticated;
grant execute on function public.cleanup_chat_reliability_events(integer) to service_role;

notify pgrst, 'reload schema';
commit;
