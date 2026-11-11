-- Capability only: no new reward policy, activation, or financial update is applied here.
begin;

-- Dispatch by table before accessing record fields; policy/cancellation rows do
-- not have the activation table's reason/effective_at columns.
create or replace function public.prevent_reward_policy_rewrite()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 if TG_TABLE_NAME='subscription_reward_policy_activation' and TG_OP='UPDATE' then
   if old.effective_at=public.subscription_reward_activation_sentinel()
     and new.effective_at>clock_timestamp()
     and new.effective_at=date_trunc('day',new.effective_at at time zone 'UTC') at time zone 'UTC'
     and length(btrim(new.reason))>=8 then return new; end if;
 end if;
 raise exception 'Reward policy versions are immutable';
end $$;

alter table public.membership_reward_policy_versions
  drop constraint if exists membership_reward_policy_versions_check;
alter table public.membership_reward_policy_versions
  add constraint membership_reward_policy_coherent_values check (
    daily_chat_slots between 1 and 10000
    and daily_diamond_budget between daily_chat_slots and 1000000
    and thirty_day_diamond_cap = daily_diamond_budget::bigint * 30
  ) not valid;
alter table public.membership_plans add constraint membership_plans_free_price_zero
  check(id<>'free' or price_usdc=0) not valid;
alter table public.membership_plan_versions add constraint membership_plan_versions_free_price_zero
  check(plan_id<>'free' or price_usdc_cents=0) not valid;

-- The legacy price publisher must not bypass scheduled Free economics or edit
-- reward settings while publishing a paid price.
create or replace function public.admin_publish_membership_plan_version(p_actor uuid,p_plan_id text,p_price_usdc integer,p_daily_chat_limit integer,p_diamonds_per_chat integer,p_monthly_cap integer,p_reason text)
returns bigint language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_role text; v_version bigint; p public.membership_plans%rowtype;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 select role into v_role from public.admin_staff_roles where user_id=p_actor;
 if coalesce(v_role,'')<>'super_admin' then raise exception 'Super admin required'; end if;
 if p_plan_id='free' then raise exception 'Free economics require a scheduled reward policy'; end if;
 select * into p from public.membership_plans where id=p_plan_id for update;
 if not found or (p_daily_chat_limit,p_diamonds_per_chat,p_monthly_cap)
   is distinct from (p.daily_chat_limit,p.diamonds_per_chat,p.monthly_diamond_cap) then
   raise exception 'Price publication cannot change reward settings';
 end if;
 if p_plan_id not in ('starter','basic','pro','business','elite') or p_price_usdc is null or p_price_usdc<=0
   or p_daily_chat_limit<=0 or p_diamonds_per_chat<=0 or p_monthly_cap<>p_daily_chat_limit*p_diamonds_per_chat*30
   or length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Invalid plan configuration or change reason'; end if;
 insert into public.membership_plan_versions(plan_id,price_usdc_cents,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,effective_at,created_by,change_reason)
 values(p_plan_id,p_price_usdc*100,p_daily_chat_limit,p_diamonds_per_chat,p_monthly_cap,clock_timestamp(),p_actor,btrim(p_reason)) returning id into v_version;
 update public.membership_plans set price_usdc=p_price_usdc,updated_at=clock_timestamp() where id=p_plan_id;
 return v_version;
end $$;
revoke all on function public.admin_publish_membership_plan_version(uuid,text,integer,integer,integer,integer,text) from public,anon,authenticated;
grant execute on function public.admin_publish_membership_plan_version(uuid,text,integer,integer,integer,integer,text) to service_role;

create table public.membership_reward_policy_schedules (
  id uuid primary key,
  effective_at timestamptz not null unique,
  created_at timestamptz not null default clock_timestamp(),
  created_by uuid not null references auth.users(id) on delete restrict,
  change_reason text not null check(length(btrim(change_reason)) >= 8),
  expected_versions jsonb not null,
  policies jsonb not null,
  check(effective_at = date_trunc('day', effective_at at time zone 'UTC') at time zone 'UTC')
);
alter table public.membership_reward_policy_versions add column schedule_id uuid
  references public.membership_reward_policy_schedules(id) on delete restrict;
create table public.membership_reward_policy_cancellations (
  schedule_id uuid primary key references public.membership_reward_policy_schedules(id) on delete restrict,
  cancelled_at timestamptz not null default clock_timestamp(),
  cancelled_by uuid not null references auth.users(id) on delete restrict,
  reason text not null check(length(btrim(reason)) >= 8)
);
create table public.reward_policy_activation_audits (
  effective_at timestamptz primary key,
  audit_id uuid not null unique references public.admin_audit_logs(id) on delete restrict
);
alter table public.membership_reward_policy_schedules enable row level security;
alter table public.membership_reward_policy_cancellations enable row level security;
alter table public.reward_policy_activation_audits enable row level security;
revoke all on public.membership_reward_policy_schedules, public.membership_reward_policy_cancellations,
  public.reward_policy_activation_audits from public, anon, authenticated, service_role;
grant select on public.membership_reward_policy_schedules, public.membership_reward_policy_cancellations,
  public.reward_policy_activation_audits to service_role;
create trigger reward_schedule_immutable before update or delete on public.membership_reward_policy_schedules
  for each row execute function public.prevent_reward_policy_rewrite();
create trigger reward_cancellation_immutable before update or delete on public.membership_reward_policy_cancellations
  for each row execute function public.prevent_reward_policy_rewrite();
create trigger reward_activation_audit_immutable before update or delete on public.reward_policy_activation_audits
  for each row execute function public.prevent_reward_policy_rewrite();

create view public.membership_reward_policy_eligible_versions as
  select v.* from public.membership_reward_policy_versions v
  where not exists(select 1 from public.membership_reward_policy_cancellations c where c.schedule_id=v.schedule_id);
revoke all on public.membership_reward_policy_eligible_versions from public, anon, authenticated;
grant select on public.membership_reward_policy_eligible_versions to service_role;

-- A Free-only publication must carry the six exact base IDs and unchanged paid buckets.
-- Remove the old RPC so clients cannot bypass dates or optimistic concurrency checks.
drop function public.admin_publish_subscription_reward_policy(uuid,jsonb,text);
create function public.admin_publish_subscription_reward_policy(
  p_actor uuid, p_policies jsonb, p_reason text, p_effective_at timestamptz,
  p_expected_versions jsonb, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_now timestamptz; v_activation timestamptz; v_base jsonb; v_before jsonb;
  v_new jsonb; v_existing public.membership_reward_policy_schedules%rowtype;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super admin required'; end if;
 if p_request_id is null or length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Audit reason and request ID required'; end if;
 perform pg_advisory_xact_lock(hashtextextended('subscription-reward-policy-admin',0));
 select * into v_existing from public.membership_reward_policy_schedules where id=p_request_id;
 if found then
  if v_existing.created_by<>p_actor or v_existing.effective_at<>p_effective_at or v_existing.policies is distinct from p_policies
    or v_existing.expected_versions is distinct from p_expected_versions or v_existing.change_reason<>btrim(p_reason) then
    raise exception 'Policy idempotency conflict';
  end if;
  return jsonb_build_object('scheduleId',v_existing.id,'effectiveAt',v_existing.effective_at,'duplicate',true);
 end if;
 v_now:=clock_timestamp();
 select effective_at into strict v_activation from public.subscription_reward_policy_activation where singleton;
 if v_activation>v_now then raise exception 'Initial reward policy must be active before scheduling a Free change'; end if;
 if p_effective_at is null or p_effective_at < (date_trunc('day',v_now at time zone 'UTC')+interval '2 days') at time zone 'UTC'
   or p_effective_at<>date_trunc('day',p_effective_at at time zone 'UTC') at time zone 'UTC' then
   raise exception 'Choose a UTC midnight at least one full day away';
 end if;
 if exists(select 1 from public.membership_reward_policy_eligible_versions where effective_at>v_now and effective_at<>public.subscription_reward_activation_sentinel()) then
   raise exception 'A reward policy is already scheduled; cancel it before publishing another';
 end if;
 if exists(select 1 from public.membership_reward_policy_versions where effective_at=p_effective_at) then
   raise exception 'That activation date already has immutable policy history; choose another date';
 end if;
 select jsonb_object_agg(plan_id,id::text),jsonb_agg(to_jsonb(b) order by plan_id) into v_base,v_before
 from (select distinct on(plan_id) * from public.membership_reward_policy_eligible_versions
   where effective_at<=v_now order by plan_id,effective_at desc,id desc) b;
 if v_base is null or (select count(*) from jsonb_object_keys(v_base))<>6 then raise exception 'Current reward policy is incomplete'; end if;
 if p_expected_versions is distinct from v_base then raise exception 'Stale reward policy; refresh and review again'; end if;
 if p_policies is null or jsonb_typeof(p_policies)<>'array' or jsonb_array_length(p_policies)<>6 then raise exception 'Six reward policies required'; end if;
 if (select count(distinct x."planId") from jsonb_to_recordset(p_policies)
   as x("planId" text,"dailyChatSlots" integer,"dailyDiamondBudget" integer,"thirtyDayDiamondCap" integer))<>6
   or exists(select 1 from jsonb_to_recordset(p_policies)
     as x("planId" text,"dailyChatSlots" integer,"dailyDiamondBudget" integer,"thirtyDayDiamondCap" integer)
     where x."planId" is null or x."planId" not in ('free','starter','basic','pro','business','elite')
       or x."dailyChatSlots" is null or x."dailyChatSlots" not between 1 and 10000
       or x."dailyDiamondBudget" is null or x."dailyDiamondBudget" not between x."dailyChatSlots" and 1000000
       or x."thirtyDayDiamondCap" is null or x."thirtyDayDiamondCap"::bigint<>x."dailyDiamondBudget"::bigint*30) then
   raise exception 'Invalid reward policy values';
 end if;
 if exists(select 1 from jsonb_to_recordset(p_policies)
   as x("planId" text,"dailyChatSlots" integer,"dailyDiamondBudget" integer,"thirtyDayDiamondCap" integer)
   join public.membership_reward_policy_versions b on b.id=(v_base->>x."planId")::bigint
   where x."planId"<>'free' and (x."dailyChatSlots",x."dailyDiamondBudget",x."thirtyDayDiamondCap")
     is distinct from (b.daily_chat_slots,b.daily_diamond_budget,b.thirty_day_diamond_cap)) then
   raise exception 'Paid reward buckets must remain unchanged';
 end if;
 insert into public.membership_reward_policy_schedules(id,effective_at,created_by,change_reason,expected_versions,policies)
   values(p_request_id,p_effective_at,p_actor,btrim(p_reason),p_expected_versions,p_policies);
 insert into public.membership_reward_policy_versions(plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap,effective_at,created_by,change_reason,schedule_id)
 select x."planId",x."dailyChatSlots",x."dailyDiamondBudget",x."thirtyDayDiamondCap",p_effective_at,p_actor,btrim(p_reason),p_request_id
 from jsonb_to_recordset(p_policies) as x("planId" text,"dailyChatSlots" integer,"dailyDiamondBudget" integer,"thirtyDayDiamondCap" integer);
 select jsonb_agg(to_jsonb(v) order by plan_id) into v_new from public.membership_reward_policy_versions v where schedule_id=p_request_id;
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values,request_id)
 values(p_actor,'super_admin','reward_policy_scheduled','reward_policy',p_request_id::text,btrim(p_reason),v_before,
   jsonb_build_object('policies',v_new,'effectiveAt',p_effective_at,'publishedAt',clock_timestamp()),p_request_id::text);
 return jsonb_build_object('scheduleId',p_request_id,'effectiveAt',p_effective_at,'duplicate',false);
end $$;

-- Count only future ordinals that can still award a positive amount. This uses
-- the same quotient/remainder distribution as the deterministic allocator.
create function public.reward_slots_remaining(p_slots integer,p_budget integer,p_used integer,p_remaining bigint)
returns integer language sql immutable set search_path=pg_catalog as $$
 with x as (select greatest(0,p_slots-p_used) slots, p_budget/greatest(1,p_slots) base,
   greatest(0,least(p_slots-p_used,mod(p_budget,greatest(1,p_slots))-p_used)) extras,
   greatest(0,p_remaining) remaining)
 select least(slots,case when remaining=0 then 0 when base=0 then least(extras,remaining)
   when remaining<=extras::bigint*(base+1) then ceil(remaining::numeric/(base+1))::bigint
   else extras+ceil((remaining-extras::bigint*(base+1))::numeric/base)::bigint end)::integer from x
$$;
revoke all on function public.reward_slots_remaining(integer,integer,integer,bigint) from public,anon,authenticated;
grant execute on function public.reward_slots_remaining(integer,integer,integer,bigint) to service_role;
revoke all on function public.admin_publish_subscription_reward_policy(uuid,jsonb,text,timestamptz,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.admin_publish_subscription_reward_policy(uuid,jsonb,text,timestamptz,jsonb,uuid) to service_role;

create function public.admin_cancel_subscription_reward_policy(p_actor uuid,p_schedule_id uuid,p_reason text)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare s public.membership_reward_policy_schedules%rowtype; v_values jsonb;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super admin required'; end if;
 if length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Audit reason required'; end if;
 perform pg_advisory_xact_lock(hashtextextended('subscription-reward-policy-admin',0));
 select * into s from public.membership_reward_policy_schedules where id=p_schedule_id;
 if not found then raise exception 'Cancellable schedule not found'; end if;
 if exists(select 1 from public.membership_reward_policy_cancellations where schedule_id=s.id) then return; end if;
 if s.effective_at<=clock_timestamp() then raise exception 'An active policy cannot be cancelled'; end if;
 select jsonb_agg(to_jsonb(v) order by plan_id) into v_values from public.membership_reward_policy_versions v where schedule_id=s.id;
 insert into public.membership_reward_policy_cancellations(schedule_id,cancelled_by,reason) values(s.id,p_actor,btrim(p_reason));
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values)
 values(p_actor,'super_admin','reward_policy_cancelled','reward_policy',s.id::text,btrim(p_reason),v_values,
   jsonb_build_object('effectiveAt',s.effective_at,'cancelledAt',clock_timestamp()));
end $$;
revoke all on function public.admin_cancel_subscription_reward_policy(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.admin_cancel_subscription_reward_policy(uuid,uuid,text) to service_role;

create function public.record_reward_policy_activations()
returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare r record; v_id uuid; v_count integer:=0; v_previous jsonb;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 perform pg_advisory_xact_lock(hashtextextended('subscription-reward-policy-admin',0));
 for r in select v.effective_at,jsonb_agg(to_jsonb(v) order by plan_id) policies,
     (array_agg(v.created_by order by plan_id))[1] actor
   from public.membership_reward_policy_eligible_versions v
   where v.effective_at<=clock_timestamp()
     and not exists(select 1 from public.reward_policy_activation_audits a where a.effective_at=v.effective_at)
   group by v.effective_at order by v.effective_at loop
   select jsonb_agg(to_jsonb(b) order by plan_id) into v_previous from
     (select distinct on(plan_id) * from public.membership_reward_policy_eligible_versions
      where effective_at<r.effective_at order by plan_id,effective_at desc,id desc) b;
   insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values)
   values(r.actor,'super_admin','reward_policy_activated','reward_policy',r.effective_at::text,
     'Database-time reward policy activation',v_previous,
     jsonb_build_object('policies',r.policies,'effectiveAt',r.effective_at,'recordedAt',clock_timestamp())) returning id into v_id;
   insert into public.reward_policy_activation_audits(effective_at,audit_id) values(r.effective_at,v_id);
   v_count:=v_count+1;
 end loop;
 return v_count;
end $$;
revoke all on function public.record_reward_policy_activations() from public,anon,authenticated;
grant execute on function public.record_reward_policy_activations() to service_role;


-- One shared source of bucket usage for reservations and user entitlement displays.
create function public.subscription_reward_buckets(p_user_id uuid,p_utc_date date,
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
      and a.subscription_id=s.id and (a.status='completed' or (a.status='reserved' and a.assigned_at>p_at-interval '2 minutes')) and a.chat_request_id<>p_chat_request_id) used,
    s.earned_diamonds::bigint historical_earned,
    -- Completed paid allocations are already included in earned_diamonds.
    -- Only outstanding reservations need to be added to the monthly cap check.
    (select coalesce(sum(a.diamonds),0)::bigint from public.subscription_reward_allocations a where a.user_id=p_user_id
      and a.subscription_id=s.id and a.status='reserved' and a.assigned_at>p_at-interval '2 minutes' and a.chat_request_id<>p_chat_request_id) reserved_earned,
    (select coalesce(sum(a.diamonds),0)::bigint from public.subscription_reward_allocations a where a.user_id=p_user_id
      and a.utc_date=p_utc_date and a.subscription_id=s.id and (a.status='completed' or (a.status='reserved' and a.assigned_at>p_at-interval '2 minutes')) and a.chat_request_id<>p_chat_request_id) day_earned
   from public.user_subscriptions s join current_policy r on r.plan_id=s.plan_id
   where s.user_id=p_user_id and s.status='active' and s.activated_at<=p_at and s.expires_at>p_at
  ), free_bucket as (
   select 'free'::text bucket_type,null::uuid subscription_id,r.id policy_version_id,r.daily_chat_slots slots,
    r.daily_diamond_budget budget,r.thirty_day_diamond_cap cap,
    (select count(*)::integer from public.subscription_reward_allocations a where a.user_id=p_user_id and a.utc_date=p_utc_date
      and a.bucket_type='free' and (a.status='completed' or (a.status='reserved' and a.assigned_at>p_at-interval '2 minutes')) and a.chat_request_id<>p_chat_request_id) used,
    v_free_history historical_earned,
    (select coalesce(sum(a.diamonds),0)::bigint from public.subscription_reward_allocations a where a.user_id=p_user_id
      and a.bucket_type='free' and (a.status='completed' or (a.status='reserved' and a.assigned_at>p_at-interval '2 minutes')) and a.chat_request_id<>p_chat_request_id
      and coalesce(a.completed_at,a.assigned_at)>=p_at-interval '30 days') reserved_earned,
    (select coalesce(sum(a.diamonds),0)::bigint from public.subscription_reward_allocations a where a.user_id=p_user_id
      and a.utc_date=p_utc_date and a.bucket_type='free' and (a.status='completed' or (a.status='reserved' and a.assigned_at>p_at-interval '2 minutes')) and a.chat_request_id<>p_chat_request_id) day_earned
   from current_policy r where r.plan_id='free'
  ) select * from free_bucket union all select * from paid;
end $$;
revoke all on function public.subscription_reward_buckets(uuid,date,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.subscription_reward_buckets(uuid,date,uuid,timestamptz) to service_role;

create or replace function public.assign_subscription_reward_bucket(p_user_id uuid,p_chat_request_id uuid,p_utc_date date)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 b record; v_sequence integer; v_amount integer; v_score numeric;
 v_cutover timestamptz; v_free_history bigint; v_paid_history bigint; v_day_start timestamptz;
 v_best_bucket text; v_best_subscription uuid; v_best_policy bigint; v_best_ordinal integer;
 v_best_score numeric; v_best_amount integer; v_now timestamptz;
begin
 perform pg_advisory_xact_lock_shared(hashtextextended('subscription-reward-policy-admin',0));
 v_now:=clock_timestamp();
 if p_utc_date<>(v_now at time zone 'UTC')::date then raise exception 'UTC day changed'; end if;
 select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton=true;
 v_day_start:=p_utc_date::timestamp at time zone 'UTC';
 select coalesce(max(sequence_no),0)::integer+1 into v_sequence from public.subscription_reward_allocations
  where user_id=p_user_id and utc_date=p_utc_date and status in ('reserved','completed') and chat_request_id<>p_chat_request_id;

 select coalesce(sum(reward_diamonds),0) into v_free_history from public.chat_reward_requests
  where user_id=p_user_id and free_reward and status='completed' and completed_at>=clock_timestamp()-interval '30 days'
    and created_at<v_cutover;

 for b in
  select * from public.subscription_reward_buckets(p_user_id,p_utc_date,p_chat_request_id,v_now)
 loop
  if b.used>=b.slots then continue; end if;
  v_amount:=floor(b.budget::numeric/b.slots)::integer
    + case when b.used+1<=mod(b.budget,b.slots) then 1 else 0 end;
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
create or replace function public.reserve_eligible_chat_request(p_user_id uuid,p_chat_request_id uuid,p_utc_date date)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_req public.chat_reward_requests%rowtype; v_cutover timestamptz; v_limit integer; v_used integer; v_reset timestamptz;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if p_user_id is null or p_chat_request_id is null or p_utc_date<>(clock_timestamp() at time zone 'UTC')::date then raise exception 'Invalid chat request'; end if;
 perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user_id::text,0));
 select * into v_req from public.chat_reward_requests where user_id=p_user_id and chat_request_id=p_chat_request_id for update;
 if found and v_req.status='completed' then return jsonb_build_object('state','completed','diamonds',v_req.reward_diamonds::text); end if;
 if found and v_req.status='reserved' and v_req.created_at>now()-interval '2 minutes' then return jsonb_build_object('state','in_progress'); end if;
 update public.chat_reward_requests set status='released' where user_id=p_user_id and utc_date=p_utc_date
  and status='reserved' and created_at<=now()-interval '2 minutes';
 update public.subscription_reward_allocations set status='released' where user_id=p_user_id and utc_date=p_utc_date
  and status='reserved' and assigned_at<=now()-interval '2 minutes';
 if v_req.user_id is not null and v_req.status='reserved' then
  update public.subscription_reward_allocations set status='released' where chat_request_id=p_chat_request_id and status='reserved';
 end if;
 select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;
 select coalesce((select max(reset_at) from public.admin_chat_quota_resets where user_id=p_user_id and utc_date=p_utc_date),
   date_trunc('day',now() at time zone 'UTC') at time zone 'UTC') into v_reset;
 if now()<v_cutover then
  select coalesce(sum(daily_chat_limit_snapshot),0)::integer into v_limit from public.user_subscriptions
   where user_id=p_user_id and status='active' and activated_at<=now() and expires_at>now();
  if v_limit=0 then select daily_chat_limit into v_limit from public.membership_plans where id='free' and enabled; end if;
  select count(*)::integer into v_used from public.chat_reward_requests where user_id=p_user_id and utc_date=p_utc_date
   and created_at>=v_reset and status in ('reserved','completed') and chat_request_id<>p_chat_request_id;
  if v_used>=v_limit then raise exception 'Daily chat limit reached'; end if;
 else
  select (select f.daily_chat_slots from public.membership_reward_policy_eligible_versions f
    where f.plan_id='free' and f.effective_at<=clock_timestamp() order by f.effective_at desc,f.id desc limit 1)
    +coalesce(sum(r.daily_chat_slots),0)::integer into v_limit
  from public.user_subscriptions s join lateral (
    select daily_chat_slots from public.membership_reward_policy_eligible_versions p where p.plan_id=s.plan_id
      and p.effective_at<=clock_timestamp() order by p.effective_at desc,p.id desc limit 1
  ) r on true where s.user_id=p_user_id and s.status='active' and s.activated_at<=clock_timestamp() and s.expires_at>clock_timestamp();
  select count(*)::integer into v_used from public.chat_reward_requests where user_id=p_user_id and utc_date=p_utc_date
    and created_at>=v_reset and status in ('reserved','completed') and chat_request_id<>p_chat_request_id;
  -- Bucket capacity below is authoritative; expired subscriptions must not consume another bucket's slots.
 end if;
 if v_req.user_id is not null then
  update public.chat_reward_requests set status='reserved',utc_date=p_utc_date,reward_diamonds=0,free_reward=false,created_at=now(),completed_at=null
   where user_id=p_user_id and chat_request_id=p_chat_request_id;
 else
  insert into public.chat_reward_requests(user_id,chat_request_id,utc_date) values(p_user_id,p_chat_request_id,p_utc_date);
 end if;
 if clock_timestamp()>=v_cutover then
  if not public.assign_subscription_reward_bucket(p_user_id,p_chat_request_id,p_utc_date) then
   if exists(select 1 from public.subscription_reward_buckets(p_user_id,p_utc_date,p_chat_request_id) b
     where b.bucket_type='free' and b.historical_earned+b.reserved_earned>=b.cap) then
    raise exception 'Free rolling reward cap reached';
   end if;
   raise exception 'Reward capacity exhausted';
  end if;
 end if;
 return jsonb_build_object('state','reserved','claimed',true,'dailyLimit',v_limit,'used',v_used+1);
end $$;
create or replace function public.get_authoritative_chat_entitlements_policy_base(p_user_id uuid,p_at timestamptz)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_cutover timestamptz; v_count integer; v_daily integer; v_paid_budget bigint; v_free_earned bigint;
 v_free_new_earned bigint; v_free_today bigint; v_paid_remaining bigint; v_day_start timestamptz;
 v_used integer; v_subscriptions jsonb; v_free_policy record; v_eligible_rate integer;
 v_free_rate integer; v_free_cap integer; v_reset_at timestamptz;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if p_user_id is null then raise exception 'User is required'; end if;
 select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;
 if p_at<v_cutover then
  -- Preserve the pre-cutover response contract and snapshot entitlements.
  select count(*)::integer,coalesce(sum(s.daily_chat_limit_snapshot),0)::integer,
   coalesce(sum(least(s.diamonds_per_chat_snapshot,greatest(0,s.monthly_diamond_cap_snapshot-s.earned_diamonds))),0)::bigint,
   coalesce(jsonb_agg(jsonb_build_object('id',s.id,'planId',s.plan_id,'planName',p.name,'activatedAt',s.activated_at,
    'expiresAt',s.expires_at,'earnedDiamonds',s.earned_diamonds,'dailyChatLimit',s.daily_chat_limit_snapshot,
    'diamondsPerEligibleChat',s.diamonds_per_chat_snapshot,'monthlyDiamondCap',s.monthly_diamond_cap_snapshot,
    'remainingDiamondCapacity',greatest(0,s.monthly_diamond_cap_snapshot-s.earned_diamonds),
    'eligibleDiamondRate',least(s.diamonds_per_chat_snapshot,greatest(0,s.monthly_diamond_cap_snapshot-s.earned_diamonds))) order by s.activated_at),'[]'::jsonb)
   into v_count,v_daily,v_eligible_rate,v_subscriptions from public.user_subscriptions s join public.membership_plans p on p.id=s.plan_id
   where s.user_id=p_user_id and s.status='active' and s.activated_at<=p_at and s.expires_at>p_at;
  if v_count=0 then
   select daily_chat_limit,diamonds_per_chat,monthly_diamond_cap into v_daily,v_free_rate,v_free_cap from public.membership_plans where id='free' and enabled;
   select coalesce(sum(reward_diamonds),0) into v_free_earned from public.chat_reward_requests where user_id=p_user_id
    and free_reward and status='completed' and completed_at>p_at-interval '30 days';
   v_eligible_rate:=least(v_free_rate::bigint,greatest(0,v_free_cap::bigint-v_free_earned))::integer;
  end if;
  select coalesce((select max(reset_at) from public.admin_chat_quota_resets where user_id=p_user_id
    and utc_date=(p_at at time zone 'UTC')::date),date_trunc('day',p_at at time zone 'UTC') at time zone 'UTC') into v_reset_at;
  select count(*)::integer into v_used from public.chat_reward_requests where user_id=p_user_id
   and utc_date=(p_at at time zone 'UTC')::date and created_at>=v_reset_at and status in ('reserved','completed');
  return jsonb_build_object('activeSubscriptions',coalesce(v_subscriptions,'[]'::jsonb),'activeSubscriptionCount',coalesce(v_count,0),
   'dailyChatLimit',coalesce(v_daily,0),'eligibleDiamondsPerChat',coalesce(v_eligible_rate,0),
   'dailyChats',coalesce(v_used,0),'dailyResetAt',v_reset_at,'isFreeFallback',coalesce(v_count,0)=0,
   'policyActive',false,'policyEffectiveAt',v_cutover);
 end if;
 select * into strict v_free_policy from public.membership_reward_policy_eligible_versions where plan_id='free' and effective_at<=p_at
  order by effective_at desc,id desc limit 1;
 v_day_start:=(p_at at time zone 'UTC')::date::timestamp at time zone 'UTC';
 select count(*)::integer,coalesce(sum(r.daily_chat_slots),0)::integer,coalesce(sum(r.daily_diamond_budget),0)::bigint,
  coalesce(jsonb_agg(jsonb_build_object('id',s.id,'planId',s.plan_id,'planName',p.name,'activatedAt',s.activated_at,
   'expiresAt',s.expires_at,'earnedDiamonds',s.earned_diamonds,'dailyChatLimit',r.daily_chat_slots,
   'dailyDiamondBudget',r.daily_diamond_budget,'monthlyDiamondCap',r.thirty_day_diamond_cap,
   'remainingDiamondCapacity',greatest(0,r.thirty_day_diamond_cap-s.earned_diamonds)) order by s.activated_at,s.id),'[]'::jsonb)
 into v_count,v_daily,v_paid_budget,v_subscriptions from public.user_subscriptions s join public.membership_plans p on p.id=s.plan_id
 join lateral(select * from public.membership_reward_policy_eligible_versions q where q.plan_id=s.plan_id and q.effective_at<=p_at
   order by q.effective_at desc,q.id desc limit 1) r on true
 where s.user_id=p_user_id and s.status='active' and s.activated_at<=p_at and s.expires_at>p_at;
 select coalesce(sum(reward_diamonds),0) into v_free_earned from public.chat_reward_requests
  where user_id=p_user_id and free_reward and status='completed' and completed_at>p_at-interval '30 days' and created_at<v_cutover;
 select coalesce(sum(diamonds),0) into v_free_new_earned from public.subscription_reward_allocations
  where user_id=p_user_id and bucket_type='free' and status in ('reserved','completed')
   and coalesce(completed_at,assigned_at)>p_at-interval '30 days';
 select coalesce(sum(diamonds),0) into v_free_today from public.subscription_reward_allocations
  where user_id=p_user_id and utc_date=(p_at at time zone 'UTC')::date and bucket_type='free' and status in ('reserved','completed');
 select coalesce(sum(least(greatest(0,r.daily_diamond_budget-coalesce(day_alloc.diamonds,0)),
   greatest(0,r.thirty_day_diamond_cap-s.earned_diamonds-coalesce(all_alloc.diamonds,0)))),0)::bigint into v_paid_remaining
  from public.user_subscriptions s join public.membership_plans p on p.id=s.plan_id
  join lateral(select * from public.membership_reward_policy_eligible_versions q where q.plan_id=s.plan_id and q.effective_at<=p_at
    order by q.effective_at desc,q.id desc limit 1) r on true
  left join lateral(select sum(a.diamonds)::bigint diamonds from public.subscription_reward_allocations a where a.user_id=p_user_id
    and a.subscription_id=s.id and a.utc_date=(p_at at time zone 'UTC')::date and a.status in ('reserved','completed')) day_alloc on true
  -- earned_diamonds includes completed paid allocations; count reservations only
  -- as additional committed capacity to avoid subtracting completed rewards twice.
  left join lateral(select sum(a.diamonds)::bigint diamonds from public.subscription_reward_allocations a where a.user_id=p_user_id
    and a.subscription_id=s.id and a.status='reserved') all_alloc on true
  where s.user_id=p_user_id and s.status='active' and s.activated_at<=p_at and s.expires_at>p_at;
 select coalesce((select max(reset_at) from public.admin_chat_quota_resets where user_id=p_user_id
   and utc_date=(p_at at time zone 'UTC')::date),v_day_start) into v_reset_at;
 select count(*)::integer into v_used from public.chat_reward_requests where user_id=p_user_id
  and utc_date=(p_at at time zone 'UTC')::date and created_at>=v_reset_at and status in ('reserved','completed');
 return jsonb_build_object('activeSubscriptions',coalesce(v_subscriptions,'[]'::jsonb),'activeSubscriptionCount',coalesce(v_count,0),
  'dailyChatLimit',v_free_policy.daily_chat_slots+coalesce(v_daily,0),
  'eligibleDiamondsPerChat',0,'dailyDiamondPotential',
    least(greatest(0,v_free_policy.daily_diamond_budget-v_free_today),greatest(0,v_free_policy.thirty_day_diamond_cap-v_free_earned-v_free_new_earned))
    +coalesce(v_paid_remaining,0),
  'dailyChats',coalesce(v_used,0),'dailyResetAt',v_reset_at,'isFreeFallback',coalesce(v_count,0)=0,'policyActive',true,'policyEffectiveAt',v_cutover,
  'freeDailyChatLimit',v_free_policy.daily_chat_slots,'freeDailyDiamondBudget',v_free_policy.daily_diamond_budget,
  'freeRemainingThirtyDayCapacity',greatest(0,v_free_policy.thirty_day_diamond_cap-v_free_earned-v_free_new_earned));
end $$;
revoke all on function public.get_authoritative_chat_entitlements_policy_base(uuid,timestamptz) from public,anon,authenticated,service_role;
create or replace function public.admin_schedule_initial_reward_policy_activation(p_actor uuid,p_effective_at timestamptz,p_reason text)
returns timestamptz language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_role text; v_current timestamptz; v_minimum timestamptz; v_count integer;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 select role into v_role from public.admin_staff_roles where user_id=p_actor;
 if coalesce(v_role,'')<>'super_admin' then raise exception 'Super admin required'; end if;
 if length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Audit reason required'; end if;
 v_minimum:=(date_trunc('day',timezone('UTC',clock_timestamp()))+interval '2 days') at time zone 'UTC';
 if p_effective_at is null or p_effective_at<v_minimum
   or p_effective_at<>date_trunc('day',p_effective_at at time zone 'UTC') at time zone 'UTC' then
  raise exception 'Initial activation must be a future UTC midnight at least one full day away';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('subscription-reward-policy-admin',0));
 select effective_at into strict v_current from public.subscription_reward_policy_activation where singleton=true for update;
 if v_current<>public.subscription_reward_activation_sentinel() then
  raise exception 'Initial reward policy activation has already been scheduled';
 end if;
 select count(*) into v_count from public.membership_reward_policy_versions
  where effective_at=public.subscription_reward_activation_sentinel();
 if v_count<>6 then raise exception 'Initial reward policy versions are incomplete'; end if;
 update public.subscription_reward_policy_activation set effective_at=p_effective_at,reason=btrim(p_reason)
  where singleton=true;
 insert into public.membership_reward_policy_versions(plan_id,daily_chat_slots,daily_diamond_budget,
  thirty_day_diamond_cap,effective_at,created_by,change_reason)
 select plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap,p_effective_at,p_actor,btrim(p_reason)
 from public.membership_reward_policy_versions
 where effective_at=public.subscription_reward_activation_sentinel();
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values)
 values(p_actor,'super_admin','reward_policy_initial_scheduled','reward_policy',p_effective_at::text,btrim(p_reason),
   jsonb_build_object('effectiveAt',v_current),jsonb_build_object('effectiveAt',p_effective_at,'publishedAt',clock_timestamp()));
 return p_effective_at;
end $$;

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
   v_slots:=v_slots+public.reward_slots_remaining(b.slots,b.budget,b.used,v_remaining);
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

create function public.reward_policy_public_state()
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_now timestamptz; v_activation timestamptz; v_policies jsonb;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 perform pg_advisory_xact_lock_shared(hashtextextended('subscription-reward-policy-admin',0));
 v_now:=clock_timestamp();
 select effective_at into strict v_activation from public.subscription_reward_policy_activation where singleton;
 select coalesce(jsonb_agg(to_jsonb(p) order by effective_at,id),'[]'::jsonb) into v_policies from (
   (select distinct on(plan_id) id,plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap,effective_at
    from public.membership_reward_policy_eligible_versions where effective_at<=v_now order by plan_id,effective_at desc,id desc)
   union all
   (select id,plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap,effective_at
    from public.membership_reward_policy_eligible_versions where effective_at>v_now
      and effective_at<>public.subscription_reward_activation_sentinel())
 ) p;
 return jsonb_build_object('serverTime',v_now,'activationAt',v_activation,'policies',v_policies,
   'sentinel',public.subscription_reward_activation_sentinel());
end $$;
revoke all on function public.reward_policy_public_state() from public,anon,authenticated;
grant execute on function public.reward_policy_public_state() to service_role;

create function public.admin_reward_policy_state(p_actor uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_state jsonb; v_history jsonb; v_schedules jsonb;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super admin required'; end if;
 v_state:=public.reward_policy_public_state();
 select coalesce(jsonb_agg(to_jsonb(h) order by effective_at desc,id desc),'[]'::jsonb) into v_history from (
   select v.*,case when c.schedule_id is not null then 'cancelled'
     when v.effective_at=public.subscription_reward_activation_sentinel() then 'inactive'
     when v.effective_at>(v_state->>'serverTime')::timestamptz then 'scheduled'
     when exists(select 1 from public.membership_reward_policy_eligible_versions n where n.plan_id=v.plan_id
       and n.effective_at>v.effective_at and n.effective_at<=(v_state->>'serverTime')::timestamptz) then 'superseded'
     else 'active' end lifecycle
   from public.membership_reward_policy_versions v left join public.membership_reward_policy_cancellations c on c.schedule_id=v.schedule_id
   order by effective_at desc,id desc limit 300
 ) h;
 select coalesce(jsonb_agg(to_jsonb(s) order by effective_at desc),'[]'::jsonb) into v_schedules from (
   select s.*,c.cancelled_at,c.reason cancellation_reason,case when c.schedule_id is not null then 'cancelled'
     when s.effective_at>(v_state->>'serverTime')::timestamptz then 'scheduled'
     when exists(select 1 from public.membership_reward_policy_eligible_versions v
       where v.effective_at>s.effective_at and v.effective_at<=(v_state->>'serverTime')::timestamptz) then 'superseded'
     else 'active' end lifecycle
   from public.membership_reward_policy_schedules s left join public.membership_reward_policy_cancellations c on c.schedule_id=s.id
   order by s.effective_at desc limit 50
 ) s;
 return v_state||jsonb_build_object('rewardPolicies',v_history,'schedules',v_schedules);
end $$;
revoke all on function public.admin_reward_policy_state(uuid) from public,anon,authenticated;
grant execute on function public.admin_reward_policy_state(uuid) to service_role;

commit;
