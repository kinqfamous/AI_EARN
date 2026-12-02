-- A chat reservation is valid only when the existing allocator reserved a
-- positive reward. Keep the established serialized reservation implementation
-- as the source of daily limits, stale cleanup, retries and idempotency.
alter function public.reserve_eligible_chat_request(uuid,uuid,date)
  rename to reserve_eligible_chat_request_before_combined_entitlement;
revoke all on function public.reserve_eligible_chat_request_before_combined_entitlement(uuid,uuid,date)
  from public,anon,authenticated,service_role;

create function public.reserve_eligible_chat_request(p_user_id uuid,p_chat_request_id uuid,p_utc_date date)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_result jsonb; v_entitlement jsonb; v_allocation public.subscription_reward_allocations%rowtype;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  v_result:=public.reserve_eligible_chat_request_before_combined_entitlement(p_user_id,p_chat_request_id,p_utc_date);
  if v_result->>'state'<>'reserved' then return v_result; end if;

  select * into v_allocation from public.subscription_reward_allocations
   where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved' and diamonds>0
   order by assigned_at desc limit 1;
  if not found then
    -- Release both halves inside this transaction; a rejected request never
    -- remains in the daily usage count.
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
  return v_result||jsonb_build_object('rewardDiamonds',v_allocation.diamonds);
end $$;
revoke all on function public.reserve_eligible_chat_request(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.reserve_eligible_chat_request(uuid,uuid,date) to service_role;

-- Preserve the completion implementation but make a zero-diamond settlement
-- an exception so all writes performed by the underlying function roll back.
alter function public.complete_eligible_chat_reward(uuid,uuid,timestamptz)
  rename to complete_eligible_chat_reward_before_combined_entitlement;
revoke all on function public.complete_eligible_chat_reward_before_combined_entitlement(uuid,uuid,timestamptz)
  from public,anon,authenticated,service_role;
create function public.complete_eligible_chat_reward(p_user_id uuid,p_chat_request_id uuid,p_completed_at timestamptz)
returns bigint language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_diamonds bigint;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  v_diamonds:=public.complete_eligible_chat_reward_before_combined_entitlement(p_user_id,p_chat_request_id,p_completed_at);
  if coalesce(v_diamonds,0)<=0 then raise exception 'Combined chat reward settlement must be positive'; end if;
  return v_diamonds;
end $$;
revoke all on function public.complete_eligible_chat_reward(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.complete_eligible_chat_reward(uuid,uuid,timestamptz) to service_role;

-- Add a presentation-ready combined allowance while retaining all established
-- entitlement fields and policy calculations.
alter function public.get_authoritative_chat_entitlements(uuid)
  rename to get_authoritative_chat_entitlements_before_combined_entitlement;
revoke all on function public.get_authoritative_chat_entitlements_before_combined_entitlement(uuid)
  from public,anon,authenticated,service_role;
create function public.get_authoritative_chat_entitlements(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_result jsonb; v_used integer; v_limit integer; v_reward_slots integer; v_remaining integer; v_rolling bigint:=0; b record;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  v_result:=public.get_authoritative_chat_entitlements_before_combined_entitlement(p_user_id);
  if coalesce((v_result->>'policyActive')::boolean,false) then
    for b in select * from public.subscription_reward_buckets(p_user_id,(clock_timestamp() at time zone 'UTC')::date,
      '00000000-0000-0000-0000-000000000000',clock_timestamp()) loop
      v_rolling:=v_rolling+greatest(0,b.cap-b.historical_earned-b.reserved_earned);
    end loop;
  end if;
  v_used:=greatest(0,coalesce((v_result->>'dailyChats')::integer,0));
  v_limit:=greatest(0,coalesce((v_result->>'dailyChatLimit')::integer,0));
  v_reward_slots:=case when jsonb_typeof(v_result->'remainingRewardSlots')='number'
    then greatest(0,(v_result->>'remainingRewardSlots')::integer) else v_limit end;
  v_remaining:=least(greatest(0,v_limit-v_used),v_reward_slots);
  return v_result||jsonb_build_object('combinedChatRemaining',v_remaining,
    'combinedChatLimit',v_used+v_remaining,'rollingDiamondCapacityRemaining',v_rolling);
end $$;
revoke all on function public.get_authoritative_chat_entitlements(uuid) from public,anon,authenticated;
grant execute on function public.get_authoritative_chat_entitlements(uuid) to service_role;

alter table public.chat_reliability_events drop constraint if exists chat_reliability_events_reservation_outcome_check;
alter table public.chat_reliability_events add constraint chat_reliability_events_reservation_outcome_check
  check (reservation_outcome in ('not_attempted','reserved','limit_reached','combined_limit_reached','failed'));

notify pgrst,'reload schema';
