-- Additive subscription reward policy and deterministic single-bucket allocation.
-- Existing purchase snapshots and historical reward/financial rows are retained.
begin;

-- The initial policy stays inert until a super-admin explicitly schedules it.
create or replace function public.subscription_reward_activation_sentinel()
returns timestamptz language sql immutable as $$ select '9999-12-31 00:00:00+00'::timestamptz $$;

create table if not exists public.subscription_reward_policy_activation (
  singleton boolean primary key default true check (singleton),
  effective_at timestamptz not null,
  created_at timestamptz not null default now(),
  reason text not null,
  check (effective_at = date_trunc('day', effective_at at time zone 'UTC') at time zone 'UTC')
);
alter table public.subscription_reward_policy_activation enable row level security;
revoke all on public.subscription_reward_policy_activation from public,anon,authenticated;
revoke all on public.subscription_reward_policy_activation from service_role;
grant select on public.subscription_reward_policy_activation to service_role;

-- The sentinel is never an operational activation date. A reviewed rollout must
-- set an explicit UTC midnight through the audited admin RPC below.
insert into public.subscription_reward_policy_activation(singleton,effective_at,reason)
select true,public.subscription_reward_activation_sentinel(),
  'Initial policy activation has not been scheduled'
where not exists(select 1 from public.subscription_reward_policy_activation where singleton=true);

create table if not exists public.membership_reward_policy_versions (
  id bigint generated always as identity primary key,
  plan_id text not null references public.membership_plans(id),
  daily_chat_slots integer not null check (daily_chat_slots >= 0),
  daily_diamond_budget integer not null check (daily_diamond_budget >= 0),
  thirty_day_diamond_cap integer not null check (thirty_day_diamond_cap >= 0),
  effective_at timestamptz not null,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id),
  change_reason text not null check (length(btrim(change_reason)) >= 8),
  unique(plan_id,effective_at),
  check ((plan_id='free' and daily_chat_slots=10 and daily_diamond_budget=10 and thirty_day_diamond_cap=300)
      or (plan_id<>'free' and daily_chat_slots>0 and daily_diamond_budget>0))
);
alter table public.membership_reward_policy_versions enable row level security;
revoke all on public.membership_reward_policy_versions from public,anon,authenticated;
revoke all on public.membership_reward_policy_versions from service_role;
grant select on public.membership_reward_policy_versions to service_role;
create index if not exists membership_reward_policy_effective
  on public.membership_reward_policy_versions(plan_id,effective_at desc,id desc);

create table if not exists public.subscription_reward_allocations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete restrict,
  chat_request_id uuid not null unique,
  utc_date date not null,
  sequence_no integer not null check(sequence_no>0),
  bucket_type text not null check(bucket_type in ('free','paid')),
  subscription_id uuid references public.user_subscriptions(id) on delete restrict,
  policy_version_id bigint not null references public.membership_reward_policy_versions(id) on delete restrict,
  bucket_ordinal integer not null check(bucket_ordinal>0),
  diamonds integer not null check(diamonds>0),
  status text not null default 'reserved' check(status in ('reserved','completed','released')),
  assigned_at timestamptz not null default now(),
  completed_at timestamptz,
  check ((bucket_type='free' and subscription_id is null) or (bucket_type='paid' and subscription_id is not null)),
  check ((status='completed')=(completed_at is not null))
);
create unique index if not exists subscription_reward_allocations_live_sequence
  on public.subscription_reward_allocations(user_id,utc_date,sequence_no)
  where status in ('reserved','completed');
create index if not exists subscription_reward_allocations_bucket_day
  on public.subscription_reward_allocations(user_id,utc_date,bucket_type,subscription_id,status);
alter table public.subscription_reward_allocations enable row level security;
revoke all on public.subscription_reward_allocations from public,anon,authenticated;
revoke all on public.subscription_reward_allocations from service_role;
grant select on public.subscription_reward_allocations to service_role;

-- Freeze activation and policy versions. Future changes append new versions.
create or replace function public.prevent_reward_policy_rewrite()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 if TG_TABLE_NAME='subscription_reward_policy_activation'
    and old.effective_at=public.subscription_reward_activation_sentinel()
    and new.effective_at>clock_timestamp()
    and new.effective_at=date_trunc('day',new.effective_at at time zone 'UTC') at time zone 'UTC'
    and length(btrim(new.reason))>=8 then
  return new;
 end if;
 raise exception 'Reward policy versions are immutable';
end $$;
drop trigger if exists reward_policy_activation_immutable on public.subscription_reward_policy_activation;
create trigger reward_policy_activation_immutable before update or delete on public.subscription_reward_policy_activation
for each row execute function public.prevent_reward_policy_rewrite();
drop trigger if exists membership_reward_policy_immutable on public.membership_reward_policy_versions;
create trigger membership_reward_policy_immutable before update or delete on public.membership_reward_policy_versions
for each row execute function public.prevent_reward_policy_rewrite();

insert into public.membership_reward_policy_versions(plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap,effective_at,change_reason)
select x.plan_id,x.daily_chat_slots,x.daily_diamond_budget,x.thirty_day_diamond_cap,a.effective_at,
  'Approved initial subscription reward policy'
from public.subscription_reward_policy_activation a
cross join (values
 ('free',10,10,300),('starter',9,9,270),('basic',11,22,660),
 ('pro',29,86,2580),('business',78,310,9300),('elite',132,660,19800)
) as x(plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap)
on conflict(plan_id,effective_at) do nothing;

-- Older open intents may predate the captured plan-version pointer. Restore it
-- only when the stored regular quote maps to an exact historical plan version.
update public.payment_intents i
set plan_version_id=(
 select v.id from public.membership_plan_versions v
 where v.plan_id=i.plan_id
   and v.price_usdc_cents=coalesce(i.regular_price_usd_cents,i.final_price_usd_cents)
   and v.effective_at<=i.created_at
 order by v.effective_at desc,v.id desc limit 1
)
where i.plan_version_id is null
  and coalesce(i.regular_price_usd_cents,i.final_price_usd_cents) is not null
  and exists(select 1 from public.membership_plan_versions v
    where v.plan_id=i.plan_id
      and v.price_usdc_cents=coalesce(i.regular_price_usd_cents,i.final_price_usd_cents)
      and v.effective_at<=i.created_at);

do $$ begin
 if exists(
  select 1 from public.payment_intents i
  where (i.status in ('pending','verified_awaiting_approval','manual_review') or exists(
      select 1 from public.crypto_payments c where c.intent_id=i.id
        and c.status in ('verified_awaiting_approval','manual_review')))
    and (i.plan_version_id is null or not exists(
      select 1 from public.membership_plan_versions v where v.id=i.plan_version_id and v.plan_id=i.plan_id))
 ) then
  raise exception 'Open payment intent has no unambiguous captured purchase version; reconcile it before applying this migration';
 end if;
end $$;

-- Plan purchase snapshots remain in membership_plan_versions and are not rewritten.
-- Reward policy versions are deliberately stored in their own table.

-- Database-time activation guard for all insert/approval paths. Expired records
-- are marked expired under the same per-user lock before counting live slots.
create or replace function public.enforce_active_subscription_limit()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_count integer;
begin
 if new.status<>'active' then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended(new.user_id::text,0));
 update public.user_subscriptions set status='expired',updated_at=now()
  where user_id=new.user_id and status='active' and expires_at<=clock_timestamp() and id is distinct from new.id;
 if exists(select 1 from public.user_subscriptions where user_id=new.user_id and plan_id=new.plan_id
    and status='active' and activated_at<=clock_timestamp() and expires_at>clock_timestamp() and id is distinct from new.id) then
   raise exception 'That paid plan tier is already active';
 end if;
 select count(*) into v_count from public.user_subscriptions where user_id=new.user_id
  and status='active' and activated_at<=clock_timestamp() and expires_at>clock_timestamp() and id is distinct from new.id;
 if v_count>=3 then raise exception 'A maximum of three active paid plans is allowed'; end if;
 return new;
end $$;
drop trigger if exists enforce_active_subscription_limit on public.user_subscriptions;
create trigger enforce_active_subscription_limit before insert or update of status,user_id,plan_id
on public.user_subscriptions for each row execute function public.enforce_active_subscription_limit();

create or replace function public.activate_subscription_from_intent(p_intent_id uuid,p_actor_id uuid default null)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare i public.payment_intents%rowtype; v public.membership_plan_versions%rowtype; v_id uuid;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 select * into i from public.payment_intents where id=p_intent_id for update;
 if not found or i.plan_id='free' then raise exception 'Paid plan intent required'; end if;
 if i.plan_version_id is null then raise exception 'Payment quote is missing its captured purchase version'; end if;
 select * into v from public.membership_plan_versions where id=i.plan_version_id and plan_id=i.plan_id;
 if not found then raise exception 'Captured purchase version is unavailable'; end if;
 perform pg_advisory_xact_lock(hashtextextended(i.user_id::text,0));
 update public.user_subscriptions set status='expired',updated_at=now()
  where user_id=i.user_id and status='active' and expires_at<=clock_timestamp();
 if exists(select 1 from public.user_subscriptions where user_id=i.user_id and plan_id=i.plan_id
    and status='active' and activated_at<=clock_timestamp() and expires_at>clock_timestamp()) then
   raise exception 'That paid plan tier is already active';
 end if;
 if (select count(*) from public.user_subscriptions where user_id=i.user_id and status='active'
      and activated_at<=clock_timestamp() and expires_at>clock_timestamp())>=3 then
   raise exception 'A maximum of three active paid plans is allowed';
 end if;
 insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at,plan_version_id,
   price_usdc_cents,daily_chat_limit_snapshot,diamonds_per_chat_snapshot,monthly_diamond_cap_snapshot)
 values(i.user_id,i.plan_id,'active',clock_timestamp(),clock_timestamp()+interval '30 days',v.id,
   v.price_usdc_cents,v.daily_chat_limit,v.diamonds_per_chat,v.monthly_diamond_cap) returning id into v_id;
 return v_id;
end $$;
revoke all on function public.activate_subscription_from_intent(uuid,uuid) from public,anon,authenticated;
grant execute on function public.activate_subscription_from_intent(uuid,uuid) to service_role;

-- Auto-approval keeps verified funds in manual review if no slot is available.
create or replace function public.record_verified_usdc_payment(p_signature text,p_amount bigint,p_token_account text,p_slot bigint,p_block_time timestamptz)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_matches integer; i public.payment_intents%rowtype; v_status text; v_reason text;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if p_signature is null or length(p_signature)<80 or p_amount<=0 or p_slot<=0 then raise exception 'Invalid verified payment'; end if;
 if exists(select 1 from public.crypto_payments where signature=p_signature) then return 'duplicate'; end if;
 select count(*) into v_matches from public.payment_intents x where x.amount_usdc_base_units=p_amount
  and x.receiving_token_account=p_token_account and x.status='pending' and p_block_time between x.created_at and x.expires_at;
 if v_matches=1 then
  select * into i from public.payment_intents x where x.amount_usdc_base_units=p_amount and x.receiving_token_account=p_token_account
   and x.status='pending' and p_block_time between x.created_at and x.expires_at for update;
  perform pg_advisory_xact_lock(hashtextextended(i.user_id::text,0));
  if i.plan_version_id is null or exists(select 1 from public.user_subscriptions s where s.user_id=i.user_id
    and s.plan_id=i.plan_id and s.status='active' and s.activated_at<=clock_timestamp() and s.expires_at>clock_timestamp())
    or (select count(*) from public.user_subscriptions s where s.user_id=i.user_id and s.status='active'
       and s.activated_at<=clock_timestamp() and s.expires_at>clock_timestamp())>=3 then
   v_status:='manual_review'; v_reason:='Verified payment retained because the captured quote or active subscription slot needs review';
   update public.payment_intents set status='manual_review' where id=i.id;
   insert into public.crypto_payments(signature,intent_id,user_id,amount_usdc_base_units,receiving_token_account,slot,block_time,status)
    values(p_signature,i.id,i.user_id,p_amount,p_token_account,p_slot,p_block_time,v_status);
   return v_status;
  end if;
  perform public.activate_subscription_from_intent(i.id,null);
  update public.payment_intents set status='approved',reviewed_at=now() where id=i.id;
  insert into public.crypto_payments(signature,intent_id,user_id,amount_usdc_base_units,receiving_token_account,slot,block_time,status,reviewed_at)
   values(p_signature,i.id,i.user_id,p_amount,p_token_account,p_slot,p_block_time,'approved',now());
  insert into public.payment_review_audit(payment_signature,actor_user_id,action,reason)
   values(p_signature,null,'auto_approve','Automatic activation after exact finalized USDC amount matched the captured request');
  return 'approved';
 end if;
 insert into public.crypto_payments(signature,amount_usdc_base_units,receiving_token_account,slot,block_time,status)
  values(p_signature,p_amount,p_token_account,p_slot,p_block_time,'manual_review');
 return 'manual_review';
end $$;
revoke all on function public.record_verified_usdc_payment(text,bigint,text,bigint,timestamptz) from public,anon,authenticated;
grant execute on function public.record_verified_usdc_payment(text,bigint,text,bigint,timestamptz) to service_role;

create or replace function public.review_usdc_payment(p_actor_id uuid,p_signature text,p_approve boolean,p_reason text)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare c public.crypto_payments%rowtype; i public.payment_intents%rowtype; v_role text;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Review reason required'; end if;
 select role into v_role from public.admin_staff_roles where user_id=p_actor_id;
 if coalesce(v_role,'') not in ('super_admin','moderator') then raise exception 'Staff role required'; end if;
 select * into c from public.crypto_payments where signature=p_signature for update;
 if not found or c.status not in ('verified_awaiting_approval','manual_review') then raise exception 'Payment is not eligible for review'; end if;
 if p_approve and c.intent_id is null then raise exception 'Unmatched payment cannot activate a plan'; end if;
 if c.intent_id is not null then select * into i from public.payment_intents where id=c.intent_id for update; end if;
 if p_approve then
  perform public.activate_subscription_from_intent(i.id,p_actor_id);
  update public.crypto_payments set status='approved',reviewed_at=now(),reviewed_by=p_actor_id where signature=p_signature;
  update public.payment_intents set status='approved',reviewed_at=now(),reviewed_by=p_actor_id where id=i.id;
 else
  update public.crypto_payments set status='rejected',reviewed_at=now(),reviewed_by=p_actor_id where signature=p_signature;
  if c.intent_id is not null then update public.payment_intents set status='rejected',reviewed_at=now(),reviewed_by=p_actor_id where id=i.id; end if;
 end if;
 insert into public.payment_review_audit(payment_signature,actor_user_id,action,reason)
  values(p_signature,p_actor_id,case when p_approve then 'approve' else 'reject' end,btrim(p_reason));
 return case when p_approve then 'approved' else 'rejected' end;
end $$;
revoke all on function public.review_usdc_payment(uuid,text,boolean,text) from public,anon,authenticated;
grant execute on function public.review_usdc_payment(uuid,text,boolean,text) to service_role;

create or replace function public.assign_subscription_reward_bucket(p_user_id uuid,p_chat_request_id uuid,p_utc_date date)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 b record; v_sequence integer; v_amount integer; v_score numeric;
 v_cutover timestamptz; v_free_history bigint; v_paid_history bigint; v_day_start timestamptz;
 v_best_bucket text; v_best_subscription uuid; v_best_policy bigint; v_best_ordinal integer;
 v_best_score numeric; v_best_amount integer;
begin
 select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton=true;
 v_day_start:=p_utc_date::timestamp at time zone 'UTC';
 select coalesce(max(sequence_no),0)::integer+1 into v_sequence from public.subscription_reward_allocations
  where user_id=p_user_id and utc_date=p_utc_date and status in ('reserved','completed') and chat_request_id<>p_chat_request_id;

 select coalesce(sum(reward_diamonds),0) into v_free_history from public.chat_reward_requests
  where user_id=p_user_id and free_reward and status='completed' and completed_at>=clock_timestamp()-interval '30 days'
    and created_at<v_cutover;

 for b in
  with current_policy as (
   select distinct on(plan_id) id,plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap
   from public.membership_reward_policy_versions where effective_at<=clock_timestamp()
   order by plan_id,effective_at desc,id desc
  ), paid as (
   select 'paid'::text bucket_type,s.id subscription_id,r.id policy_version_id,r.daily_chat_slots slots,
    r.daily_diamond_budget budget,r.thirty_day_diamond_cap cap,
    (select count(*)::integer from public.subscription_reward_allocations a where a.user_id=p_user_id and a.utc_date=p_utc_date
      and a.subscription_id=s.id and a.status in ('reserved','completed') and a.chat_request_id<>p_chat_request_id) used,
    s.earned_diamonds::bigint historical_earned,
    -- Completed paid allocations are already included in earned_diamonds.
    -- Only outstanding reservations need to be added to the monthly cap check.
    (select coalesce(sum(a.diamonds),0)::bigint from public.subscription_reward_allocations a where a.user_id=p_user_id
      and a.subscription_id=s.id and a.status='reserved' and a.chat_request_id<>p_chat_request_id) reserved_earned,
    (select coalesce(sum(a.diamonds),0)::bigint from public.subscription_reward_allocations a where a.user_id=p_user_id
      and a.utc_date=p_utc_date and a.subscription_id=s.id and a.status in ('reserved','completed') and a.chat_request_id<>p_chat_request_id) day_earned
   from public.user_subscriptions s join current_policy r on r.plan_id=s.plan_id
   where s.user_id=p_user_id and s.status='active' and s.activated_at<=clock_timestamp() and s.expires_at>clock_timestamp()
  ), free_bucket as (
   select 'free'::text bucket_type,null::uuid subscription_id,r.id policy_version_id,r.daily_chat_slots slots,
    r.daily_diamond_budget budget,r.thirty_day_diamond_cap cap,
    (select count(*)::integer from public.subscription_reward_allocations a where a.user_id=p_user_id and a.utc_date=p_utc_date
      and a.bucket_type='free' and a.status in ('reserved','completed') and a.chat_request_id<>p_chat_request_id) used,
    v_free_history historical_earned,
    (select coalesce(sum(a.diamonds),0)::bigint from public.subscription_reward_allocations a where a.user_id=p_user_id
      and a.bucket_type='free' and a.status in ('reserved','completed') and a.chat_request_id<>p_chat_request_id
      and coalesce(a.completed_at,a.assigned_at)>=clock_timestamp()-interval '30 days') reserved_earned,
    (select coalesce(sum(a.diamonds),0)::bigint from public.subscription_reward_allocations a where a.user_id=p_user_id
      and a.utc_date=p_utc_date and a.bucket_type='free' and a.status in ('reserved','completed') and a.chat_request_id<>p_chat_request_id) day_earned
   from current_policy r where r.plan_id='free'
  ) select * from free_bucket union all select * from paid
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
revoke all on function public.assign_subscription_reward_bucket(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.assign_subscription_reward_bucket(uuid,uuid,date) to service_role;

-- Requests created before cutover continue through the legacy path. New requests
-- reserve exactly one interleaved reward bucket, using DB time and the same lock.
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
  select 10+coalesce(sum(r.daily_chat_slots),0)::integer into v_limit
  from public.user_subscriptions s join lateral (
    select daily_chat_slots from public.membership_reward_policy_versions p where p.plan_id=s.plan_id
      and p.effective_at<=clock_timestamp() order by p.effective_at desc,p.id desc limit 1
  ) r on true where s.user_id=p_user_id and s.status='active' and s.activated_at<=clock_timestamp() and s.expires_at>clock_timestamp();
  select count(*)::integer into v_used from public.chat_reward_requests where user_id=p_user_id and utc_date=p_utc_date
    and created_at>=v_reset and status in ('reserved','completed') and chat_request_id<>p_chat_request_id;
  if v_used>=coalesce(v_limit,10) then raise exception 'Daily chat limit reached'; end if;
 end if;
 if v_req.user_id is not null then
  update public.chat_reward_requests set status='reserved',utc_date=p_utc_date,reward_diamonds=0,free_reward=false,created_at=now(),completed_at=null
   where user_id=p_user_id and chat_request_id=p_chat_request_id;
 else
  insert into public.chat_reward_requests(user_id,chat_request_id,utc_date) values(p_user_id,p_chat_request_id,p_utc_date);
 end if;
 if clock_timestamp()>=v_cutover then
  perform public.assign_subscription_reward_bucket(p_user_id,p_chat_request_id,p_utc_date);
 end if;
 return jsonb_build_object('state','reserved','claimed',true,'dailyLimit',coalesce(v_limit,10),'used',v_used+1);
end $$;
revoke all on function public.reserve_eligible_chat_request(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.reserve_eligible_chat_request(uuid,uuid,date) to service_role;

create or replace function public.release_eligible_chat_request(p_user_id uuid,p_chat_request_id uuid)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user_id::text,0));
 update public.subscription_reward_allocations set status='released'
  where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved';
 update public.chat_reward_requests set status='released'
  where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved';
end $$;
revoke all on function public.release_eligible_chat_request(uuid,uuid) from public,anon,authenticated;
grant execute on function public.release_eligible_chat_request(uuid,uuid) to service_role;

-- Retain the historical Free referral trigger only for pre-cutover reservations.
create or replace function public.record_free_chat_referral_earning()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_cutover timestamptz;
begin
 select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;
 if new.created_at>=v_cutover then return new; end if;
 if not public.record_eligible_chat_earning(new.user_id,new.chat_request_id,new.reward_diamonds,
      'chat:'||new.chat_request_id::text,new.completed_at) then
   raise exception 'Eligible chat earning already exists for this request';
 end if;
 return new;
end $$;

-- Keep the old paid mint path only for requests reserved before cutover. A direct
-- service-role call can never mint an additional post-cutover stacked reward.
do $$ begin
 if to_regprocedure('public.credit_stacked_chat_reward_legacy_internal(uuid,uuid,timestamptz)') is null then
  execute 'alter function public.credit_stacked_chat_reward(uuid,uuid,timestamptz) rename to credit_stacked_chat_reward_legacy_internal';
 end if;
end $$;
revoke all on function public.credit_stacked_chat_reward_legacy_internal(uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
create or replace function public.credit_stacked_chat_reward(p_user_id uuid,p_chat_request_id uuid,p_completed_at timestamptz)
returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_request public.chat_reward_requests%rowtype; v_cutover timestamptz;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;
 select * into v_request from public.chat_reward_requests where user_id=p_user_id and chat_request_id=p_chat_request_id;
 if not found or v_request.created_at>=v_cutover or v_request.status<>'reserved' then
  raise exception 'Legacy paid reward path is closed for this request';
 end if;
 return public.credit_stacked_chat_reward_legacy_internal(p_user_id,p_chat_request_id,p_completed_at);
end $$;
revoke all on function public.credit_stacked_chat_reward(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.credit_stacked_chat_reward(uuid,uuid,timestamptz) to service_role;

-- The new transaction awards one allocation, one wallet delta, and one referral event.
-- Legacy reservations continue using the original snapshot-based reward path.
create or replace function public.complete_eligible_chat_reward(p_user_id uuid,p_chat_request_id uuid,p_completed_at timestamptz)
returns bigint language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 v_request public.chat_reward_requests%rowtype; v_allocation public.subscription_reward_allocations%rowtype;
 v_cutover timestamptz; v_has_paid boolean; v_reward bigint:=0; v_earned bigint:=0; v_rate integer; v_cap integer;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if p_completed_at is null or p_completed_at>now()+interval '1 minute' then raise exception 'Invalid completion time'; end if;
 perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user_id::text,0));
 select * into v_request from public.chat_reward_requests where user_id=p_user_id and chat_request_id=p_chat_request_id for update;
 if not found then raise exception 'Chat quota reservation required'; end if;
 if v_request.status='completed' then return v_request.reward_diamonds; end if;
 if v_request.status<>'reserved' or v_request.utc_date<>(p_completed_at at time zone 'UTC')::date then raise exception 'Valid pending chat reservation required'; end if;
 select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;

 if v_request.created_at<v_cutover then
  select exists(select 1 from public.user_subscriptions s where s.user_id=p_user_id and s.status='active'
    and s.activated_at<=p_completed_at and s.expires_at>p_completed_at) into v_has_paid;
  if v_has_paid then v_reward:=public.credit_stacked_chat_reward(p_user_id,p_chat_request_id,p_completed_at);
  else
   select diamonds_per_chat,monthly_diamond_cap into v_rate,v_cap from public.membership_plans where id='free' and enabled;
   if v_rate is null or v_cap is null then raise exception 'Free chat rewards are unavailable'; end if;
   select coalesce(sum(reward_diamonds),0) into v_earned from public.chat_reward_requests
    where user_id=p_user_id and free_reward and status='completed' and completed_at>p_completed_at-interval '30 days';
   v_reward:=least(v_rate::bigint,greatest(0,v_cap::bigint-v_earned));
   if v_reward>0 then insert into public.diamond_wallets(user_id,available_diamonds) values(p_user_id,v_reward)
    on conflict(user_id) do update set available_diamonds=public.diamond_wallets.available_diamonds+excluded.available_diamonds,updated_at=now(); end if;
  end if;
  update public.chat_reward_requests set status='completed',reward_diamonds=v_reward,free_reward=not v_has_paid,completed_at=p_completed_at
   where user_id=p_user_id and chat_request_id=p_chat_request_id;
 else
  select * into v_allocation from public.subscription_reward_allocations
    where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved' for update;
  if not found then
   update public.chat_reward_requests set status='completed',reward_diamonds=0,free_reward=false,completed_at=p_completed_at
    where user_id=p_user_id and chat_request_id=p_chat_request_id;
  end if;
  if v_allocation.id is not null and v_allocation.bucket_type='paid' and not exists(select 1 from public.user_subscriptions s
    where s.id=v_allocation.subscription_id and s.user_id=p_user_id and s.status='active'
      and s.activated_at<=clock_timestamp() and s.expires_at>clock_timestamp()) then
   update public.subscription_reward_allocations set status='released' where id=v_allocation.id;
   if not public.assign_subscription_reward_bucket(p_user_id,p_chat_request_id,v_request.utc_date) then
    update public.chat_reward_requests set status='completed',reward_diamonds=0,free_reward=false,completed_at=p_completed_at
     where user_id=p_user_id and chat_request_id=p_chat_request_id;
   else
    select * into v_allocation from public.subscription_reward_allocations where chat_request_id=p_chat_request_id for update;
   end if;
  end if;
  if v_allocation.id is not null and exists(select 1 from public.subscription_reward_allocations where id=v_allocation.id and status='reserved') then
   if v_allocation.bucket_type='paid' then
    insert into public.chat_reward_ledger(user_id,chat_request_id,subscription_id,diamonds,completed_at)
      values(p_user_id,p_chat_request_id,v_allocation.subscription_id,v_allocation.diamonds,p_completed_at);
    update public.user_subscriptions set earned_diamonds=earned_diamonds+v_allocation.diamonds,updated_at=now()
      where id=v_allocation.subscription_id;
   end if;
   v_reward:=v_allocation.diamonds;
   insert into public.diamond_wallets(user_id,available_diamonds) values(p_user_id,v_reward)
    on conflict(user_id) do update set available_diamonds=public.diamond_wallets.available_diamonds+excluded.available_diamonds,updated_at=now();
   update public.subscription_reward_allocations set status='completed',completed_at=p_completed_at where id=v_allocation.id;
   update public.chat_reward_requests set status='completed',reward_diamonds=v_reward,
      free_reward=(v_allocation.bucket_type='free'),completed_at=p_completed_at
    where user_id=p_user_id and chat_request_id=p_chat_request_id;
  end if;
  if v_reward>0 and not public.record_eligible_chat_earning(p_user_id,p_chat_request_id,v_reward,
      'chat:'||p_chat_request_id::text,p_completed_at) then
    raise exception 'Eligible chat earning already exists for this request';
  end if;
 end if;
 insert into public.daily_chat_usage(user_id,utc_date,completed_chats) values(p_user_id,v_request.utc_date,1)
 on conflict(user_id,utc_date) do update set completed_chats=public.daily_chat_usage.completed_chats+1,updated_at=now();
 return v_reward;
end $$;
revoke all on function public.complete_eligible_chat_reward(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.complete_eligible_chat_reward(uuid,uuid,timestamptz) to service_role;

create or replace function public.get_authoritative_chat_entitlements(p_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_cutover timestamptz; v_count integer; v_daily integer; v_paid_budget bigint; v_free_earned bigint;
 v_free_new_earned bigint; v_free_today bigint; v_paid_remaining bigint; v_day_start timestamptz;
 v_used integer; v_subscriptions jsonb; v_free_policy record; v_eligible_rate integer;
 v_free_rate integer; v_free_cap integer; v_reset_at timestamptz;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if p_user_id is null then raise exception 'User is required'; end if;
 select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;
 if clock_timestamp()<v_cutover then
  -- Preserve the pre-cutover response contract and snapshot entitlements.
  select count(*)::integer,coalesce(sum(s.daily_chat_limit_snapshot),0)::integer,
   coalesce(sum(least(s.diamonds_per_chat_snapshot,greatest(0,s.monthly_diamond_cap_snapshot-s.earned_diamonds))),0)::bigint,
   coalesce(jsonb_agg(jsonb_build_object('id',s.id,'planId',s.plan_id,'planName',p.name,'activatedAt',s.activated_at,
    'expiresAt',s.expires_at,'earnedDiamonds',s.earned_diamonds,'dailyChatLimit',s.daily_chat_limit_snapshot,
    'diamondsPerEligibleChat',s.diamonds_per_chat_snapshot,'monthlyDiamondCap',s.monthly_diamond_cap_snapshot,
    'remainingDiamondCapacity',greatest(0,s.monthly_diamond_cap_snapshot-s.earned_diamonds),
    'eligibleDiamondRate',least(s.diamonds_per_chat_snapshot,greatest(0,s.monthly_diamond_cap_snapshot-s.earned_diamonds))) order by s.activated_at),'[]'::jsonb)
   into v_count,v_daily,v_eligible_rate,v_subscriptions from public.user_subscriptions s join public.membership_plans p on p.id=s.plan_id
   where s.user_id=p_user_id and s.status='active' and s.activated_at<=now() and s.expires_at>now();
  if v_count=0 then
   select daily_chat_limit,diamonds_per_chat,monthly_diamond_cap into v_daily,v_free_rate,v_free_cap from public.membership_plans where id='free' and enabled;
   select coalesce(sum(reward_diamonds),0) into v_free_earned from public.chat_reward_requests where user_id=p_user_id
    and free_reward and status='completed' and completed_at>now()-interval '30 days';
   v_eligible_rate:=least(v_free_rate::bigint,greatest(0,v_free_cap::bigint-v_free_earned))::integer;
  end if;
  select coalesce((select max(reset_at) from public.admin_chat_quota_resets where user_id=p_user_id
    and utc_date=(now() at time zone 'UTC')::date),date_trunc('day',now() at time zone 'UTC') at time zone 'UTC') into v_reset_at;
  select count(*)::integer into v_used from public.chat_reward_requests where user_id=p_user_id
   and utc_date=(now() at time zone 'UTC')::date and created_at>=v_reset_at and status in ('reserved','completed');
  return jsonb_build_object('activeSubscriptions',coalesce(v_subscriptions,'[]'::jsonb),'activeSubscriptionCount',coalesce(v_count,0),
   'dailyChatLimit',coalesce(v_daily,0),'eligibleDiamondsPerChat',coalesce(v_eligible_rate,0),
   'dailyChats',coalesce(v_used,0),'dailyResetAt',v_reset_at,'isFreeFallback',coalesce(v_count,0)=0,
   'policyActive',false,'policyEffectiveAt',v_cutover);
 end if;
 select * into strict v_free_policy from public.membership_reward_policy_versions where plan_id='free' and effective_at<=now()
  order by effective_at desc,id desc limit 1;
 v_day_start:=(now() at time zone 'UTC')::date::timestamp at time zone 'UTC';
 select count(*)::integer,coalesce(sum(r.daily_chat_slots),0)::integer,coalesce(sum(r.daily_diamond_budget),0)::bigint,
  coalesce(jsonb_agg(jsonb_build_object('id',s.id,'planId',s.plan_id,'planName',p.name,'activatedAt',s.activated_at,
   'expiresAt',s.expires_at,'earnedDiamonds',s.earned_diamonds,'dailyChatLimit',r.daily_chat_slots,
   'dailyDiamondBudget',r.daily_diamond_budget,'monthlyDiamondCap',r.thirty_day_diamond_cap,
   'remainingDiamondCapacity',greatest(0,r.thirty_day_diamond_cap-s.earned_diamonds)) order by s.activated_at,s.id),'[]'::jsonb)
 into v_count,v_daily,v_paid_budget,v_subscriptions from public.user_subscriptions s join public.membership_plans p on p.id=s.plan_id and p.enabled
 join lateral(select * from public.membership_reward_policy_versions q where q.plan_id=s.plan_id and q.effective_at<=now()
   order by q.effective_at desc,q.id desc limit 1) r on true
 where s.user_id=p_user_id and s.status='active' and s.activated_at<=now() and s.expires_at>now();
 select coalesce(sum(reward_diamonds),0) into v_free_earned from public.chat_reward_requests
  where user_id=p_user_id and free_reward and status='completed' and completed_at>now()-interval '30 days' and created_at<v_cutover;
 select coalesce(sum(diamonds),0) into v_free_new_earned from public.subscription_reward_allocations
  where user_id=p_user_id and bucket_type='free' and status in ('reserved','completed')
   and coalesce(completed_at,assigned_at)>now()-interval '30 days';
 select coalesce(sum(diamonds),0) into v_free_today from public.subscription_reward_allocations
  where user_id=p_user_id and utc_date=(now() at time zone 'UTC')::date and bucket_type='free' and status in ('reserved','completed');
 select coalesce(sum(least(greatest(0,r.daily_diamond_budget-coalesce(day_alloc.diamonds,0)),
   greatest(0,r.thirty_day_diamond_cap-s.earned_diamonds-coalesce(all_alloc.diamonds,0)))),0)::bigint into v_paid_remaining
  from public.user_subscriptions s join public.membership_plans p on p.id=s.plan_id and p.enabled
  join lateral(select * from public.membership_reward_policy_versions q where q.plan_id=s.plan_id and q.effective_at<=now()
    order by q.effective_at desc,q.id desc limit 1) r on true
  left join lateral(select sum(a.diamonds)::bigint diamonds from public.subscription_reward_allocations a where a.user_id=p_user_id
    and a.subscription_id=s.id and a.utc_date=(now() at time zone 'UTC')::date and a.status in ('reserved','completed')) day_alloc on true
  -- earned_diamonds includes completed paid allocations; count reservations only
  -- as additional committed capacity to avoid subtracting completed rewards twice.
  left join lateral(select sum(a.diamonds)::bigint diamonds from public.subscription_reward_allocations a where a.user_id=p_user_id
    and a.subscription_id=s.id and a.status='reserved') all_alloc on true
  where s.user_id=p_user_id and s.status='active' and s.activated_at<=now() and s.expires_at>now();
 select coalesce((select max(reset_at) from public.admin_chat_quota_resets where user_id=p_user_id
   and utc_date=(now() at time zone 'UTC')::date),v_day_start) into v_reset_at;
 select count(*)::integer into v_used from public.chat_reward_requests where user_id=p_user_id
  and utc_date=(now() at time zone 'UTC')::date and created_at>=v_reset_at and status in ('reserved','completed');
 return jsonb_build_object('activeSubscriptions',coalesce(v_subscriptions,'[]'::jsonb),'activeSubscriptionCount',coalesce(v_count,0),
  'dailyChatLimit',v_free_policy.daily_chat_slots+coalesce(v_daily,0),
  'eligibleDiamondsPerChat',0,'dailyDiamondPotential',
    least(greatest(0,v_free_policy.daily_diamond_budget-v_free_today),greatest(0,v_free_policy.thirty_day_diamond_cap-v_free_earned-v_free_new_earned))
    +coalesce(v_paid_remaining,0),
  'dailyChats',coalesce(v_used,0),'dailyResetAt',v_reset_at,'isFreeFallback',coalesce(v_count,0)=0,'policyActive',true,'policyEffectiveAt',v_cutover,
  'freeDailyChatLimit',v_free_policy.daily_chat_slots,'freeDailyDiamondBudget',v_free_policy.daily_diamond_budget,
  'freeRemainingThirtyDayCapacity',greatest(0,v_free_policy.thirty_day_diamond_cap-v_free_earned-v_free_new_earned));
end $$;
revoke all on function public.get_authoritative_chat_entitlements(uuid) from public,anon,authenticated;
grant execute on function public.get_authoritative_chat_entitlements(uuid) to service_role;

-- The initial rollout is deliberately not time-triggered by applying this
-- migration. A super-admin must choose and audit its UTC activation time.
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
 return p_effective_at;
end $$;
revoke all on function public.admin_schedule_initial_reward_policy_activation(uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.admin_schedule_initial_reward_policy_activation(uuid,timestamptz,text) to service_role;

-- Publish all tiers atomically at one future UTC midnight. Policy versions never update in place.
create or replace function public.admin_publish_subscription_reward_policy(p_actor uuid,p_policies jsonb,p_reason text)
returns timestamptz language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_role text; v_effective timestamptz; v_activation timestamptz; v_count integer;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 select role into v_role from public.admin_staff_roles where user_id=p_actor;
 if coalesce(v_role,'')<>'super_admin' then raise exception 'Super admin required'; end if;
 if length(btrim(coalesce(p_reason,'')))<8 or p_policies is null or jsonb_typeof(p_policies)<>'array' then raise exception 'Invalid policy or audit reason'; end if;
 perform pg_advisory_xact_lock(hashtextextended('subscription-reward-policy-admin',0));
 select count(distinct x.plan_id) into v_count from jsonb_to_recordset(p_policies)
   as x("planId" text,"dailyChatSlots" integer,"dailyDiamondBudget" integer,"thirtyDayDiamondCap" integer);
 if v_count<>6 or jsonb_array_length(p_policies)<>6 or exists(select 1 from jsonb_to_recordset(p_policies)
   as x("planId" text,"dailyChatSlots" integer,"dailyDiamondBudget" integer,"thirtyDayDiamondCap" integer)
   where x."planId" not in ('free','starter','basic','pro','business','elite')
    or x."dailyChatSlots"<0 or x."dailyChatSlots">10000 or x."dailyDiamondBudget"<0 or x."dailyDiamondBudget">1000000 or x."thirtyDayDiamondCap"<0 or x."thirtyDayDiamondCap">30000000
    or (x."planId"='free' and (x."dailyChatSlots",x."dailyDiamondBudget",x."thirtyDayDiamondCap")<>(10,10,300))
    or (x."planId"<>'free' and (x."dailyChatSlots"=0 or x."dailyDiamondBudget"=0
       or x."thirtyDayDiamondCap"<>x."dailyDiamondBudget"*30))) then raise exception 'Reward policy values are invalid'; end if;
 if exists(select 1 from jsonb_to_recordset(p_policies)
   as x("planId" text,"dailyChatSlots" integer,"dailyDiamondBudget" integer,"thirtyDayDiamondCap" integer)
   where x."planId" not in ('free','starter','basic','pro','business','elite')) then raise exception 'Unknown reward plan'; end if;
 select effective_at into strict v_activation from public.subscription_reward_policy_activation where singleton=true;
 if v_activation=public.subscription_reward_activation_sentinel() then
  raise exception 'Schedule the initial reward policy activation before publishing changes';
 end if;
 v_effective:=greatest((date_trunc('day',timezone('UTC',clock_timestamp()))+interval '1 day') at time zone 'UTC',
   v_activation+interval '1 day');
 while exists(select 1 from public.membership_reward_policy_versions where effective_at=v_effective) loop
  v_effective:=v_effective+interval '1 day';
 end loop;
 insert into public.membership_reward_policy_versions(plan_id,daily_chat_slots,daily_diamond_budget,
   thirty_day_diamond_cap,effective_at,created_by,change_reason)
 select x."planId",x."dailyChatSlots",x."dailyDiamondBudget",x."thirtyDayDiamondCap",v_effective,p_actor,btrim(p_reason)
 from jsonb_to_recordset(p_policies)
   as x("planId" text,"dailyChatSlots" integer,"dailyDiamondBudget" integer,"thirtyDayDiamondCap" integer);
 return v_effective;
end $$;
revoke all on function public.admin_publish_subscription_reward_policy(uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.admin_publish_subscription_reward_policy(uuid,jsonb,text) to service_role;

commit;
