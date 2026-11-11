-- Return released capacity without changing completed allocations, policy values or schedules.
begin;

create function public.prevent_completed_reward_allocation_rewrite()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 if old.status='completed' then raise exception 'Completed reward allocations are immutable'; end if;
 if TG_OP='DELETE' then return old; end if;
 return new;
end $$;
revoke all on function public.prevent_completed_reward_allocation_rewrite() from public,anon,authenticated,service_role;
create trigger subscription_reward_completed_immutable before update or delete on public.subscription_reward_allocations
 for each row execute function public.prevent_completed_reward_allocation_rewrite();

create or replace function public.assign_subscription_reward_bucket(p_user_id uuid,p_chat_request_id uuid,p_utc_date date)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 b record; v_sequence integer; v_amount integer; v_score numeric;
 v_best_bucket text; v_best_subscription uuid; v_best_policy bigint; v_best_ordinal integer;
 v_best_score numeric; v_best_amount integer; v_now timestamptz;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user_id::text,0));
 perform pg_advisory_xact_lock_shared(hashtextextended('subscription-reward-policy-admin',0));
 v_now:=clock_timestamp();
 if p_utc_date<>(v_now at time zone 'UTC')::date then raise exception 'UTC day changed'; end if;
 -- Admission normally cleans stale reservations. Reassignment on completion must
 -- do the same before reusing their capacity, under the identical per-user lock.
 update public.chat_reward_requests set status='released' where user_id=p_user_id and utc_date=p_utc_date
  and status='reserved' and chat_request_id<>p_chat_request_id and created_at<=v_now-interval '2 minutes';
 update public.subscription_reward_allocations set status='released' where user_id=p_user_id and utc_date=p_utc_date
  and status='reserved' and chat_request_id<>p_chat_request_id and assigned_at<=v_now-interval '2 minutes';
 if not exists(select 1 from public.chat_reward_requests where user_id=p_user_id and chat_request_id=p_chat_request_id
   and utc_date=p_utc_date and status='reserved') then raise exception 'Valid pending chat reservation required'; end if;
 select coalesce(max(sequence_no),0)::integer+1 into v_sequence from public.subscription_reward_allocations
  where user_id=p_user_id and utc_date=p_utc_date and status in ('reserved','completed') and chat_request_id<>p_chat_request_id;

 for b in
  select * from public.subscription_reward_buckets(p_user_id,p_utc_date,p_chat_request_id,v_now)
 loop
  if b.used>=b.slots then continue; end if;
  -- Spread the uncommitted daily budget across the remaining live slots.
  -- Without releases this is exactly the existing quotient/remainder schedule.
  -- A release returns both its slot and amount; no completed row is renumbered.
  v_amount:=ceil(greatest(0,b.budget-b.day_earned)::numeric/(b.slots-b.used))::integer;
  v_amount:=least(v_amount,greatest(0,b.cap::bigint-b.historical_earned-b.reserved_earned)::integer,
    greatest(0,b.budget-b.day_earned));
  if v_amount<=0 then continue; end if;
  v_score:=(b.used::numeric+0.5)/b.slots;
  if v_best_bucket is null or v_score<v_best_score or (v_score=v_best_score and
      (b.bucket_type,coalesce(b.subscription_id::text,''))<(v_best_bucket,coalesce(v_best_subscription::text,''))) then
    v_best_bucket:=b.bucket_type; v_best_subscription:=b.subscription_id; v_best_policy:=b.policy_version_id;
    v_best_ordinal:=b.used+1; v_best_score:=v_score; v_best_amount:=v_amount;
  end if;
 end loop;
 if v_best_bucket is null then return false; end if;
 insert into public.subscription_reward_allocations(user_id,chat_request_id,utc_date,sequence_no,bucket_type,
    subscription_id,policy_version_id,bucket_ordinal,diamonds,status)
 values(p_user_id,p_chat_request_id,p_utc_date,v_sequence,v_best_bucket,v_best_subscription,
    v_best_policy,v_best_ordinal,v_best_amount,'reserved')
 on conflict(chat_request_id) do update set utc_date=excluded.utc_date,sequence_no=excluded.sequence_no,
   bucket_type=excluded.bucket_type,subscription_id=excluded.subscription_id,policy_version_id=excluded.policy_version_id,
   bucket_ordinal=excluded.bucket_ordinal,diamonds=excluded.diamonds,status='reserved',assigned_at=now(),completed_at=null
 where public.subscription_reward_allocations.status='released';
 return found;
end $$;
revoke all on function public.assign_subscription_reward_bucket(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.assign_subscription_reward_bucket(uuid,uuid,date) to service_role;

create or replace function public.get_authoritative_chat_entitlements(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_result jsonb; v_now timestamptz; b record; v_slots integer:=0; v_remaining bigint;
 v_free_cap_reached boolean:=false; v_free_remaining bigint:=0; v_next timestamptz; v_upcoming timestamptz;
 v_free_completed bigint; v_cutover timestamptz; v_nominal integer:=0; v_potential bigint:=0; v_reservation_expires timestamptz;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if p_user_id is null then raise exception 'User is required'; end if;
 perform pg_advisory_xact_lock_shared(hashtextextended('subscription-reward-policy-admin',0));
 v_now:=clock_timestamp();
 v_result:=public.get_authoritative_chat_entitlements_policy_base(p_user_id,v_now);
 select min(effective_at) into v_upcoming from public.membership_reward_policy_eligible_versions
   where effective_at>v_now and effective_at<>public.subscription_reward_activation_sentinel();
 if not (v_result->>'policyActive')::boolean then
   return v_result||jsonb_build_object('serverTime',v_now,'rewardPolicyNextAt',v_upcoming);
 end if;
 select effective_at into v_cutover from public.subscription_reward_policy_activation where singleton;
 for b in select * from public.subscription_reward_buckets(p_user_id,(v_now at time zone 'UTC')::date,
   '00000000-0000-0000-0000-000000000000',v_now) loop
   v_remaining:=least(greatest(0,b.budget-b.day_earned),greatest(0,b.cap-b.historical_earned-b.reserved_earned));
   v_nominal:=v_nominal+b.slots; v_potential:=v_potential+v_remaining;
   v_slots:=v_slots+public.reward_slots_remaining(greatest(0,b.slots-b.used),greatest(0,b.budget-b.day_earned)::integer,0,v_remaining);
   if b.bucket_type='free' then
     v_free_remaining:=greatest(0,b.cap-b.historical_earned-b.reserved_earned);
     v_free_cap_reached:=v_free_remaining=0;
     if v_free_cap_reached then
       with events as (
         select completed_at t,reward_diamonds::bigint diamonds from public.chat_reward_requests
          where user_id=p_user_id and free_reward and status='completed' and created_at<v_cutover
            and completed_at>=v_now-interval '30 days'
         union all
         select completed_at,diamonds::bigint from public.subscription_reward_allocations
          where user_id=p_user_id and bucket_type='free' and status='completed' and completed_at>=v_now-interval '30 days'
       ), grouped as (select t,sum(diamonds) diamonds from events group by t), running as (
         select t,sum(diamonds) over(order by t) expired,sum(diamonds) over() total from grouped
       ) select min(t+interval '30 days 1 microsecond') into v_next from running where expired>=total-b.cap+1;
       -- If only outstanding reservations exhaust the cap, their completion/release
       -- is not predictable. Do not promise an eligibility timestamp in that case.
       select coalesce(sum(diamonds),0) into v_free_completed from (
         select reward_diamonds::bigint diamonds from public.chat_reward_requests where user_id=p_user_id and free_reward
           and status='completed' and created_at<v_cutover and completed_at>=v_now-interval '30 days'
         union all select diamonds::bigint from public.subscription_reward_allocations where user_id=p_user_id
           and bucket_type='free' and status='completed' and completed_at>=v_now-interval '30 days'
       ) e;
       if v_free_completed<b.cap then v_next:=null; end if;
       if v_next is not null and (b.used>=b.slots or b.day_earned>=b.budget) then
         v_next:=greatest(v_next,((v_now at time zone 'UTC')::date+1)::timestamp at time zone 'UTC');
       end if;
     end if;
   end if;
 end loop;
 select min(assigned_at+interval '2 minutes') into v_reservation_expires from public.subscription_reward_allocations
  where user_id=p_user_id and status='reserved' and assigned_at>v_now-interval '2 minutes';
 return v_result||jsonb_build_object('serverTime',v_now,'remainingRewardSlots',v_slots,
   'dailyChatLimit',v_nominal,'dailyDiamondPotential',v_potential,'rewardReservationExpiresAt',v_reservation_expires,
   'freeRollingCapReached',v_free_cap_reached,'freeRemainingThirtyDayCapacity',v_free_remaining,
   'freeNextEligibleAt',v_next,'rewardPolicyNextAt',v_upcoming);
end $$;
revoke all on function public.get_authoritative_chat_entitlements(uuid) from public,anon,authenticated;
grant execute on function public.get_authoritative_chat_entitlements(uuid) to service_role;

commit;
