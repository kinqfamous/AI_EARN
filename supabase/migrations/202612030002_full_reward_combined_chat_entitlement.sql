begin;

-- The legacy entitlement endpoint calculated a positive partial per-chat rate
-- as eligible. For pre-cutover requests, expose only whole legacy rewards and
-- reserve concurrent pending chats against both the rolling and daily bucket.
create function public.legacy_full_chat_reward_rate(p_user_id uuid,p_at timestamptz)
returns integer language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_paid_count integer; v_rate bigint;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  select count(*)::integer,coalesce(sum(diamonds_per_chat_snapshot),0)::bigint
    into v_paid_count,v_rate from public.user_subscriptions
   where user_id=p_user_id and status='active' and activated_at<=p_at and expires_at>p_at;
  if v_paid_count>0 then return least(v_rate,2147483647)::integer; end if;
  select diamonds_per_chat into v_rate from public.membership_plans where id='free' and enabled;
  return coalesce(v_rate,0);
end $$;
revoke all on function public.legacy_full_chat_reward_rate(uuid,timestamptz) from public,anon,authenticated,service_role;

create function public.legacy_full_chat_reward_slots(p_user_id uuid,p_at timestamptz,p_exclude_request uuid default null)
returns integer language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare s record; v_paid_count integer; v_rate integer; v_reserved integer; v_daily_earned bigint;
  v_rolling_remaining bigint; v_daily_remaining bigint; v_slots integer; v_result integer;
  v_day_start timestamptz; v_reset_at timestamptz; v_free_rate integer; v_free_cap integer; v_free_daily integer;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  -- Legacy reward settlement uses the UTC calendar day for its daily Diamond
  -- budget. Admin chat quota resets affect chat admission, not reward accounting.
  v_reset_at:=date_trunc('day',p_at at time zone 'UTC') at time zone 'UTC';
  v_day_start:=v_reset_at;
  select count(*)::integer into v_paid_count from public.user_subscriptions
   where user_id=p_user_id and status='active' and activated_at<=p_at and expires_at>p_at;
  select count(*)::integer into v_reserved from public.chat_reward_requests
   where user_id=p_user_id and status='reserved' and created_at>=v_day_start
    and created_at>p_at-interval '2 minutes' and chat_request_id is distinct from p_exclude_request;
  if v_paid_count>0 then
    v_result:=2147483647;
    for s in select id,daily_chat_limit_snapshot,diamonds_per_chat_snapshot,monthly_diamond_cap_snapshot,earned_diamonds
      from public.user_subscriptions where user_id=p_user_id and status='active'
       and activated_at<=p_at and expires_at>p_at loop
      v_rate:=s.diamonds_per_chat_snapshot;
      if v_rate<=0 then return 0; end if;
      select coalesce(sum(diamonds),0)::bigint into v_daily_earned from public.chat_reward_ledger
       where subscription_id=s.id and completed_at>=v_day_start and completed_at<p_at;
      v_rolling_remaining:=greatest(0,s.monthly_diamond_cap_snapshot::bigint-s.earned_diamonds::bigint
        -v_reserved::bigint*v_rate);
      v_daily_remaining:=greatest(0,s.daily_chat_limit_snapshot::bigint*v_rate-v_daily_earned
        -v_reserved::bigint*v_rate);
      v_slots:=least((v_rolling_remaining/v_rate)::integer,(v_daily_remaining/v_rate)::integer);
      v_result:=least(v_result,v_slots);
    end loop;
    return greatest(0,coalesce(v_result,0));
  end if;

  select daily_chat_limit,diamonds_per_chat,monthly_diamond_cap
    into v_free_daily,v_free_rate,v_free_cap from public.membership_plans where id='free' and enabled;
  if coalesce(v_free_rate,0)<=0 then return 0; end if;
  select coalesce(sum(reward_diamonds),0)::bigint into v_rolling_remaining
   from public.chat_reward_requests where user_id=p_user_id and free_reward and status='completed'
    and completed_at>p_at-interval '30 days';
  v_rolling_remaining:=greatest(0,v_free_cap::bigint-v_rolling_remaining-v_reserved::bigint*v_free_rate);
  select coalesce(sum(reward_diamonds),0)::bigint into v_daily_earned from public.chat_reward_requests
   where user_id=p_user_id and free_reward and status='completed' and completed_at>=v_day_start and completed_at<p_at;
  v_daily_remaining:=greatest(0,v_free_daily::bigint*v_free_rate-v_daily_earned-v_reserved::bigint*v_free_rate);
  return least((v_rolling_remaining/v_free_rate)::integer,(v_daily_remaining/v_free_rate)::integer);
end $$;
revoke all on function public.legacy_full_chat_reward_slots(uuid,timestamptz,uuid) from public,anon,authenticated,service_role;

-- Return only scheduled rewards that can be funded in full. The configured
-- daily bucket is distributed by quotient/remainder, with remainder units
-- first, matching the base allocator's schedule.
create function public.full_reward_slots_remaining(p_slots integer,p_budget integer,p_remaining bigint)
returns integer language sql immutable set search_path=pg_catalog as $$
  with x as (
    select greatest(0,p_slots) slots,greatest(0,p_budget) budget,greatest(0,p_remaining) capacity,
      greatest(0,p_budget)/greatest(1,p_slots) base,
      mod(greatest(0,p_budget),greatest(1,p_slots)) extras
  ), y as (
    select *,extras::bigint*(base+1)::bigint extra_cost from x
  )
  select case when slots=0 or budget=0 or capacity=0 then 0
    when extras>0 and capacity<(base+1)::bigint then 0
    when extras>0 and capacity<extra_cost then least(extras,(capacity/(base+1))::integer)
    when base=0 then least(slots,capacity::integer)
    else least(slots,extras+greatest(0,((capacity-extra_cost)/base)::integer)) end::integer
  from y
$$;
revoke all on function public.full_reward_slots_remaining(integer,integer,bigint) from public,anon,authenticated,service_role;

create function public.full_reward_diamond_potential(p_slots integer,p_budget integer,p_remaining bigint)
returns bigint language plpgsql immutable set search_path=pg_catalog as $$
declare v_slots integer:=greatest(0,p_slots); v_budget integer:=greatest(0,p_budget);
  v_capacity bigint:=greatest(0,p_remaining); v_cost integer; v_total bigint:=0;
begin
  while v_slots>0 and v_budget>0 loop
    v_cost:=ceil(v_budget::numeric/v_slots)::integer;
    exit when v_capacity<v_cost;
    v_total:=v_total+v_cost;
    v_capacity:=v_capacity-v_cost;
    v_budget:=v_budget-v_cost;
    v_slots:=v_slots-1;
  end loop;
  return v_total;
end $$;
revoke all on function public.full_reward_diamond_potential(integer,integer,bigint) from public,anon,authenticated,service_role;

create function public.combined_reward_allocation_is_full(p_user_id uuid,p_chat_request_id uuid,p_utc_date date)
returns boolean language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare a public.subscription_reward_allocations%rowtype; b record; v_expected integer; v_crown boolean;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  select * into a from public.subscription_reward_allocations
   where user_id=p_user_id and chat_request_id=p_chat_request_id and status in ('reserved','completed');
  if not found then return false; end if;
  v_crown:=exists(select 1 from game_private.diamond_spin_crown_usage where user_id=p_user_id and chat_request_id=p_chat_request_id);
  select * into b from public.subscription_reward_buckets(p_user_id,p_utc_date,p_chat_request_id,clock_timestamp())
   where bucket_type=a.bucket_type and subscription_id is not distinct from a.subscription_id;
  if not found or b.slots<=0 then return false; end if;
  if v_crown then
    v_expected:=ceil(b.budget::numeric/nullif(b.slots,0))::integer;
  else
    if b.slots-b.used<=0 then return false; end if;
    v_expected:=ceil(greatest(0,b.budget-b.day_earned)::numeric/(b.slots-b.used))::integer;
  end if;
  return v_expected>0 and a.diamonds=v_expected;
end $$;
revoke all on function public.combined_reward_allocation_is_full(uuid,uuid,date) from public,anon,authenticated,service_role;

alter function public.reserve_eligible_chat_request(uuid,uuid,date)
  rename to reserve_eligible_chat_request_before_full_reward_entitlement;
revoke all on function public.reserve_eligible_chat_request_before_full_reward_entitlement(uuid,uuid,date)
  from public,anon,authenticated,service_role;
create function public.reserve_eligible_chat_request(p_user_id uuid,p_chat_request_id uuid,p_utc_date date)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_result jsonb; v_entitlement jsonb; v_allocation public.subscription_reward_allocations%rowtype;
  v_cutover timestamptz; v_created_at timestamptz; v_has_allocation boolean:=false;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  v_result:=public.reserve_eligible_chat_request_before_full_reward_entitlement(p_user_id,p_chat_request_id,p_utc_date);
  if v_result->>'state'<>'reserved' then return v_result; end if;
  select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;
  select created_at into strict v_created_at from public.chat_reward_requests
   where user_id=p_user_id and chat_request_id=p_chat_request_id;

  if v_created_at<v_cutover then
    -- The established pre-cutover completion path does not create allocations.
    -- Check full legacy reward capacity while the base function's per-user
    -- transaction lock is still held. Exclude this request from pending holds.
    if public.legacy_full_chat_reward_slots(p_user_id,v_created_at,p_chat_request_id)<1 then
      perform public.release_eligible_chat_request(p_user_id,p_chat_request_id);
      v_entitlement:=public.get_authoritative_chat_entitlements(p_user_id);
      return jsonb_build_object('state','combined_limit_reached','claimed',false,
        'dailyLimit',(v_entitlement->>'dailyChatLimit')::integer,
        'used',(v_entitlement->>'dailyChats')::integer,
        'remainingRewardSlots',0,'dailyDiamondPotential',0,
        'freeRollingCapReached',false,'freeNextEligibleAt',null,
        'membershipTier',v_result->>'membershipTier');
    end if;
    -- If the transaction crossed activation after recording the request, an
    -- allocation may have been made even though settlement follows legacy rules.
    update public.subscription_reward_allocations set status='released'
     where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved';
    return v_result||jsonb_build_object('rewardDiamonds',public.legacy_full_chat_reward_rate(p_user_id,v_created_at));
  end if;

  select * into v_allocation from public.subscription_reward_allocations
   where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved' and diamonds>0
   order by assigned_at desc limit 1;
  v_has_allocation:=found;
  if not v_has_allocation then
    -- Close the narrow midnight cutover race where the base function checked
    -- policyActive immediately before activation, then inserted the request
    -- just after activation. created_at is the settlement policy boundary.
    perform public.assign_subscription_reward_bucket(p_user_id,p_chat_request_id,p_utc_date);
    select * into v_allocation from public.subscription_reward_allocations
     where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved' and diamonds>0
     order by assigned_at desc limit 1;
    v_has_allocation:=found;
  end if;
  if v_has_allocation and not public.combined_reward_allocation_is_full(p_user_id,p_chat_request_id,p_utc_date) then
      perform public.release_eligible_chat_request(p_user_id,p_chat_request_id);
      v_entitlement:=public.get_authoritative_chat_entitlements(p_user_id);
      return jsonb_build_object('state','combined_limit_reached','claimed',false,
        'dailyLimit',(v_entitlement->>'dailyChatLimit')::integer,
        'used',(v_entitlement->>'dailyChats')::integer,
        'remainingRewardSlots',coalesce((v_entitlement->>'remainingRewardSlots')::integer,0),
        'dailyDiamondPotential',coalesce((v_entitlement->>'dailyDiamondPotential')::bigint,0),
        'freeRollingCapReached',coalesce((v_entitlement->>'freeRollingCapReached')::boolean,false),
        'freeNextEligibleAt',v_entitlement->>'freeNextEligibleAt',
        'membershipTier',v_result->>'membershipTier');
  end if;
  if v_has_allocation then
    return v_result||jsonb_build_object('rewardDiamonds',v_allocation.diamonds);
  end if;

  perform public.release_eligible_chat_request(p_user_id,p_chat_request_id);
  v_entitlement:=public.get_authoritative_chat_entitlements(p_user_id);
  return jsonb_build_object('state','combined_limit_reached','claimed',false,
    'dailyLimit',(v_entitlement->>'dailyChatLimit')::integer,
    'used',(v_entitlement->>'dailyChats')::integer,
    'remainingRewardSlots',coalesce((v_entitlement->>'remainingRewardSlots')::integer,0),
    'dailyDiamondPotential',coalesce((v_entitlement->>'dailyDiamondPotential')::bigint,0),
    'freeRollingCapReached',coalesce((v_entitlement->>'freeRollingCapReached')::boolean,false),
    'freeNextEligibleAt',v_entitlement->>'freeNextEligibleAt',
    'membershipTier',v_result->>'membershipTier');
end $$;
revoke all on function public.reserve_eligible_chat_request(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.reserve_eligible_chat_request(uuid,uuid,date) to service_role;

-- Report complete pre-cutover reward opportunities rather than treating any
-- positive partial rate as an eligible chat. The activation timestamp remains
-- the singleton policy table's authoritative boundary.
alter function public.get_authoritative_chat_entitlements(uuid)
  rename to get_authoritative_chat_entitlements_before_full_reward_entitlement;
revoke all on function public.get_authoritative_chat_entitlements_before_full_reward_entitlement(uuid)
  from public,anon,authenticated,service_role;
create function public.get_authoritative_chat_entitlements(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_result jsonb; v_slots integer:=0; v_rate integer; v_used integer; v_limit integer; v_remaining integer; v_cutover timestamptz;
  v_now timestamptz; b record; v_capacity bigint; v_rolling bigint:=0; v_daily integer; v_potential bigint:=0; v_crown integer:=0; v_crown_slots integer:=0;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  v_result:=public.get_authoritative_chat_entitlements_before_full_reward_entitlement(p_user_id);
  v_now:=(v_result->>'serverTime')::timestamptz;
  select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;
  if (v_result->>'policyActive')::boolean then
    for b in select * from public.subscription_reward_buckets(p_user_id,(v_now at time zone 'UTC')::date,
      '00000000-0000-0000-0000-000000000000',v_now) loop
      v_capacity:=least(greatest(0,b.budget-b.day_earned),greatest(0,b.cap-b.historical_earned-b.reserved_earned));
      v_rolling:=v_rolling+greatest(0,b.cap-b.historical_earned-b.reserved_earned);
      v_slots:=v_slots+public.full_reward_slots_remaining(greatest(0,b.slots-b.used),
        greatest(0,b.budget-b.day_earned)::integer,v_capacity);
      v_potential:=v_potential+public.full_reward_diamond_potential(greatest(0,b.slots-b.used),
        greatest(0,b.budget-b.day_earned)::integer,v_capacity);
    end loop;
    v_crown:=coalesce((v_result->>'remainingCrownBonusChats')::integer,0);
    if v_crown>0 then
      for b in select * from public.subscription_reward_buckets(p_user_id,(v_now at time zone 'UTC')::date,
        '00000000-0000-0000-0000-000000000000',v_now) where slots>0 and budget>0 loop
        v_capacity:=greatest(0,b.cap-b.historical_earned-b.reserved_earned);
        v_daily:=ceil(b.budget::numeric/b.slots)::integer;
        if v_daily>0 then v_crown_slots:=v_crown_slots+(v_capacity/v_daily)::integer; end if;
      end loop;
      v_slots:=v_slots+least(v_crown,v_crown_slots);
    end if;
    v_result:=v_result||jsonb_build_object('remainingRewardSlots',v_slots,'dailyDiamondPotential',v_potential);
    v_rate:=case when v_slots>0 and v_result->>'dailyChatLimit' is not null
      then coalesce((v_result->>'eligibleDiamondsPerChat')::integer,0) else 0 end;
    v_used:=greatest(0,coalesce((v_result->>'dailyChats')::integer,0));
    v_limit:=greatest(0,coalesce((v_result->>'dailyChatLimit')::integer,0));
    v_remaining:=least(greatest(0,v_limit-v_used),v_slots);
    return v_result||jsonb_build_object('combinedChatRemaining',v_remaining,'combinedChatLimit',v_used+v_remaining,
      'rollingDiamondCapacityRemaining',v_rolling,'policyActivationAt',v_cutover);
  else
    v_rate:=public.legacy_full_chat_reward_rate(p_user_id,v_now);
    v_slots:=public.legacy_full_chat_reward_slots(p_user_id,v_now,null);
  end if;
  v_used:=greatest(0,coalesce((v_result->>'dailyChats')::integer,0));
  v_limit:=greatest(0,coalesce((v_result->>'dailyChatLimit')::integer,0));
  v_remaining:=least(greatest(0,v_limit-v_used),v_slots);
  return v_result||jsonb_build_object('remainingRewardSlots',v_slots,'eligibleDiamondsPerChat',case when v_slots>0 then v_rate else 0 end,
    'dailyDiamondPotential',v_slots::bigint*v_rate,'combinedChatRemaining',v_remaining,
    'combinedChatLimit',v_used+v_remaining,
    'policyActivationAt',v_cutover);
end $$;
revoke all on function public.get_authoritative_chat_entitlements(uuid) from public,anon,authenticated;
grant execute on function public.get_authoritative_chat_entitlements(uuid) to service_role;

-- In the legacy branch, reject a partial result before committing any of the
-- wallet, ledger, subscription, earning-event, or daily-usage writes.
alter function public.complete_eligible_chat_reward(uuid,uuid,timestamptz)
  rename to complete_eligible_chat_reward_before_full_reward_entitlement;
revoke all on function public.complete_eligible_chat_reward_before_full_reward_entitlement(uuid,uuid,timestamptz)
  from public,anon,authenticated,service_role;
create function public.complete_eligible_chat_reward(p_user_id uuid,p_chat_request_id uuid,p_completed_at timestamptz)
returns bigint language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_request public.chat_reward_requests%rowtype; v_cutover timestamptz; v_expected integer; v_diamonds bigint;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  select * into v_request from public.chat_reward_requests where user_id=p_user_id and chat_request_id=p_chat_request_id;
  if not found then raise exception 'Chat quota reservation required'; end if;
  if v_request.status='completed' then return v_request.reward_diamonds; end if;
  select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;
  if v_request.created_at<v_cutover then v_expected:=public.legacy_full_chat_reward_rate(p_user_id,p_completed_at); end if;
  v_diamonds:=public.complete_eligible_chat_reward_before_full_reward_entitlement(p_user_id,p_chat_request_id,p_completed_at);
  if coalesce(v_diamonds,0)<=0 or (v_expected is not null and v_diamonds<>v_expected) then
    raise exception 'Combined chat reward settlement must equal the full configured reward';
  end if;
  if v_request.created_at>=v_cutover and not public.combined_reward_allocation_is_full(p_user_id,p_chat_request_id,v_request.utc_date) then
    raise exception 'Combined chat reward settlement did not use a complete allocation';
  end if;
  return v_diamonds;
end $$;
revoke all on function public.complete_eligible_chat_reward(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.complete_eligible_chat_reward(uuid,uuid,timestamptz) to service_role;

notify pgrst,'reload schema';
commit;
