begin;

-- The restriction is inactive until a trusted backend explicitly activates it.
create table public.free_chat_reward_policy_control (
  singleton boolean primary key default true check (singleton),
  policy_version integer not null default 1 check (policy_version > 0),
  effective_at timestamptz,
  enabled boolean not null default false,
  updated_at timestamptz not null default clock_timestamp(),
  check (not enabled or effective_at is not null)
);
insert into public.free_chat_reward_policy_control(singleton) values(true);
alter table public.free_chat_reward_policy_control enable row level security;
revoke all on public.free_chat_reward_policy_control from public,anon,authenticated,service_role;

create table public.free_chat_reward_policy_audit (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  policy_version integer not null,
  effective_at timestamptz not null,
  previous_enabled boolean not null,
  enabled boolean not null,
  reason text not null check (length(btrim(reason)) >= 8),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.free_chat_reward_policy_audit enable row level security;
revoke all on public.free_chat_reward_policy_audit from public,anon,authenticated,service_role;

create table public.free_chat_reward_withdrawal_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  withdrawal_id uuid not null references public.withdrawals(id) on delete restrict,
  policy_version integer not null,
  event_type text not null check (event_type = 'qualifying_withdrawal'),
  event_at timestamptz not null,
  membership_snapshot jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (withdrawal_id,event_type)
);
create index free_chat_reward_withdrawal_events_user
  on public.free_chat_reward_withdrawal_events(user_id,event_at desc)
  where event_type='qualifying_withdrawal';
alter table public.free_chat_reward_withdrawal_events enable row level security;
revoke all on public.free_chat_reward_withdrawal_events from public,anon,authenticated,service_role;

-- Preserve per-purchase identity and explicitly associate concurrent plans with
-- one entitlement cycle. Existing active stacks are grouped without changing
-- their dates, balances, rewards, or payment history.
create table public.membership_gift_issuances (
  id uuid primary key default gen_random_uuid(),
  idempotency_key uuid not null unique,
  issuer_user_id uuid not null references auth.users(id) on delete restrict,
  recipient_user_id uuid not null references auth.users(id) on delete restrict,
  plan_id text not null references public.membership_plans(id) check (plan_id <> 'free'),
  reason text not null check (length(btrim(reason)) >= 8),
  issued_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id) on delete restrict,
  revoke_reason text,
  check ((revoked_at is null) = (revoked_by is null)),
  check ((revoked_at is null) = (revoke_reason is null)),
  check (revoked_at is null or length(btrim(revoke_reason)) >= 8)
);
alter table public.membership_gift_issuances enable row level security;
revoke all on public.membership_gift_issuances from public,anon,authenticated,service_role;

alter table public.user_subscriptions
  add column membership_cycle_id uuid,
  add column membership_origin text not null default 'legacy'
    check (membership_origin in ('legacy','paid_purchase','diamond_spin','gifted')),
  add column source_payment_intent_id uuid references public.payment_intents(id) on delete restrict,
  add column source_gift_id uuid references public.membership_gift_issuances(id) on delete restrict,
  add constraint user_subscription_origin_source_check check (
    (membership_origin <> 'paid_purchase' or source_payment_intent_id is not null) and
    (membership_origin <> 'gifted' or source_gift_id is not null) and
    not (source_payment_intent_id is not null and source_gift_id is not null)
  );
create unique index user_subscriptions_payment_intent_unique
  on public.user_subscriptions(source_payment_intent_id) where source_payment_intent_id is not null;
create unique index user_subscriptions_gift_unique
  on public.user_subscriptions(source_gift_id) where source_gift_id is not null;
create index user_subscriptions_cycle on public.user_subscriptions(membership_cycle_id,user_id);

do $$
begin
  if to_regclass('game_private.diamond_spin_gold_rewards') is not null then
    execute $q$
      update public.user_subscriptions s set membership_origin='diamond_spin'
      where exists(select 1 from game_private.diamond_spin_gold_rewards g where g.subscription_id=s.id)
    $q$;
  end if;
  with cycles as (
    select user_id,gen_random_uuid() cycle_id
    from public.user_subscriptions
    where status='active'
      and activated_at<=clock_timestamp() and expires_at>clock_timestamp()
    group by user_id
  )
  update public.user_subscriptions s set membership_cycle_id=c.cycle_id
  from cycles c
  where s.user_id=c.user_id and s.status='active'
    and s.activated_at<=clock_timestamp() and s.expires_at>clock_timestamp();
end $$;

create table public.membership_entitlement_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  membership_cycle_id uuid not null,
  subscription_id uuid references public.user_subscriptions(id) on delete set null,
  event_type text not null check (event_type in (
    'subscription_activated','diamond_spin_grant','subscription_expired',
    'gift_revoked','complimentary_granted','complimentary_superseded'
  )),
  source_kind text not null check (source_kind in ('payment_intent','diamond_spin','gift','subscription','membership_cycle','complimentary_entitlement')),
  source_reference uuid,
  previous_state jsonb,
  entitlement_state jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default clock_timestamp()
);
create unique index membership_entitlement_events_source_unique
  on public.membership_entitlement_events(event_type,source_kind,source_reference)
  where source_reference is not null;
create index membership_entitlement_events_cycle
  on public.membership_entitlement_events(membership_cycle_id,occurred_at);
alter table public.membership_entitlement_events enable row level security;
revoke all on public.membership_entitlement_events from public,anon,authenticated,service_role;

create table public.complimentary_free_plan_entitlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  membership_cycle_id uuid not null unique,
  source_subscription_ids uuid[] not null check (cardinality(source_subscription_ids)>0),
  qualifying_plan_id text not null references public.membership_plans(id),
  duration_days integer not null check (duration_days in (30,60,90,120,150)),
  starts_at timestamptz not null,
  expires_at timestamptz not null,
  superseded_at timestamptz,
  superseded_by_subscription_id uuid references public.user_subscriptions(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  check (expires_at = starts_at + duration_days * interval '24 hours'),
  check ((superseded_at is null) = (superseded_by_subscription_id is null))
);
create index complimentary_free_plan_entitlements_active
  on public.complimentary_free_plan_entitlements(user_id,starts_at,expires_at)
  where superseded_at is null;
alter table public.complimentary_free_plan_entitlements enable row level security;
revoke all on public.complimentary_free_plan_entitlements from public,anon,authenticated,service_role;

create or replace function public.free_chat_membership_snapshot(p_user_id uuid,p_at timestamptz)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
  select jsonb_build_object(
    'capturedAt',p_at,
    'freeTier',count(*)=0,
    'activeMemberships',coalesce(jsonb_agg(jsonb_build_object(
      'subscriptionId',s.id,'planId',s.plan_id,'cycleId',s.membership_cycle_id,
      'origin',s.membership_origin,'activatedAt',s.activated_at,'expiresAt',s.expires_at
    ) order by s.plan_id,s.id),'[]'::jsonb)
  )
  from public.user_subscriptions s
  where s.user_id=p_user_id and s.status='active'
    and s.activated_at<=p_at and p_at<s.expires_at
$$;
revoke all on function public.free_chat_membership_snapshot(uuid,timestamptz) from public,anon,authenticated,service_role;

create or replace function public.free_chat_reward_is_restricted(p_user_id uuid,p_at timestamptz)
returns boolean language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_control public.free_chat_reward_policy_control%rowtype;
begin
  select * into strict v_control from public.free_chat_reward_policy_control where singleton;
  if not v_control.enabled or v_control.effective_at is null or p_at<v_control.effective_at then return false; end if;
  if exists(select 1 from public.user_subscriptions s where s.user_id=p_user_id and s.status='active'
       and s.activated_at<=p_at and p_at<s.expires_at) then return false; end if;
  return exists(
    select 1 from public.free_chat_reward_withdrawal_events e
    join public.withdrawals w on w.id=e.withdrawal_id
    where e.user_id=p_user_id and e.event_type='qualifying_withdrawal'
      and e.policy_version=v_control.policy_version and e.event_at<=p_at
      and w.completed_at<=p_at
  );
end $$;
revoke all on function public.free_chat_reward_is_restricted(uuid,timestamptz) from public,anon,authenticated,service_role;

create function public.configure_free_chat_reward_policy(
  p_actor_user_id uuid,p_enabled boolean,p_effective_at timestamptz,p_reason text
) returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_control public.free_chat_reward_policy_control%rowtype;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  if p_actor_user_id is null or not exists(select 1 from public.admin_staff_roles where user_id=p_actor_user_id and role='super_admin') then
    raise exception 'Super Admin required';
  end if;
  if length(btrim(coalesce(p_reason,'')))<8 then raise exception 'A reason of at least 8 characters is required'; end if;
  select * into strict v_control from public.free_chat_reward_policy_control where singleton for update;
  if v_control.effective_at is null then
    if not p_enabled or p_effective_at is null or p_effective_at<clock_timestamp() then
      raise exception 'Initial activation requires a non-backdated effective timestamp';
    end if;
    update public.free_chat_reward_policy_control set effective_at=p_effective_at,enabled=true,updated_at=clock_timestamp()
      where singleton;
  else
    if p_effective_at is not null and p_effective_at is distinct from v_control.effective_at then
      raise exception 'The recorded policy activation timestamp is immutable';
    end if;
    update public.free_chat_reward_policy_control set enabled=p_enabled,updated_at=clock_timestamp()
      where singleton;
  end if;
  insert into public.free_chat_reward_policy_audit(actor_user_id,policy_version,effective_at,previous_enabled,enabled,reason)
  values(p_actor_user_id,v_control.policy_version,coalesce(v_control.effective_at,p_effective_at),v_control.enabled,p_enabled,btrim(p_reason));
end $$;
revoke all on function public.configure_free_chat_reward_policy(uuid,boolean,timestamptz,text) from public,anon,authenticated;
grant execute on function public.configure_free_chat_reward_policy(uuid,boolean,timestamptz,text) to service_role;

create or replace function public.record_free_chat_withdrawal_policy_event()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_control public.free_chat_reward_policy_control%rowtype;
begin
  select * into strict v_control from public.free_chat_reward_policy_control where singleton;
  if new.status='completed' and old.status is distinct from 'completed' then
    if v_control.enabled
       and new.chat_reward_policy_version_snapshot=v_control.policy_version
       and v_control.effective_at is not null
       and new.submitted_at>=v_control.effective_at and new.completed_at>=v_control.effective_at
       and coalesce((new.chat_reward_membership_snapshot->>'freeTier')::boolean,false) then
      insert into public.free_chat_reward_withdrawal_events(user_id,withdrawal_id,policy_version,event_type,event_at,membership_snapshot)
      values(new.user_id,new.id,v_control.policy_version,'qualifying_withdrawal',new.completed_at,new.chat_reward_membership_snapshot)
      on conflict(withdrawal_id,event_type) do nothing;
    end if;
  end if;
  return new;
end $$;

alter table public.withdrawals
  add column chat_reward_policy_version_snapshot integer,
  add column chat_reward_membership_snapshot jsonb;

drop trigger if exists withdrawals_free_chat_reward_event on public.withdrawals;
create trigger withdrawals_free_chat_reward_event
after update of status on public.withdrawals
for each row execute function public.record_free_chat_withdrawal_policy_event();

create or replace function public.prevent_withdrawal_chat_snapshot_rewrite()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.chat_reward_policy_version_snapshot is distinct from old.chat_reward_policy_version_snapshot
     or new.chat_reward_membership_snapshot is distinct from old.chat_reward_membership_snapshot then
    raise exception 'Withdrawal chat eligibility snapshot is immutable';
  end if;
  return new;
end $$;
drop trigger if exists withdrawals_chat_snapshot_immutable on public.withdrawals;
create trigger withdrawals_chat_snapshot_immutable
before update on public.withdrawals
for each row execute function public.prevent_withdrawal_chat_snapshot_rewrite();

-- The SQL definition below preserves the existing withdrawal validation,
-- reservation, fee, payout, and audit behavior while capturing server-owned
-- eligibility facts in the same transaction as request creation.
create or replace function public.submit_withdrawal(
  p_user_id uuid,p_destination_wallet text,p_destination_token_account text,
  p_requested_diamonds bigint,p_idempotency_key uuid
) returns uuid language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare
  v_settings public.withdrawal_settings%rowtype; v_wallet public.diamond_wallets%rowtype;
  v_existing uuid; v_submitted_at timestamptz:=now(); v_daily bigint; v_gross bigint; v_fee bigint; v_net bigint; v_id uuid;
  v_control public.free_chat_reward_policy_control%rowtype; v_policy_version integer;
  v_membership_snapshot jsonb;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null or p_idempotency_key is null then raise exception 'User and idempotency key required'; end if;
  if public.admin_user_is_restricted(p_user_id) then raise exception 'Account activity is restricted'; end if;
  if coalesce((select (setting_value->>'enabled')::boolean from public.admin_platform_settings where setting_key='maintenance'),false) then raise exception 'AI EARN maintenance mode is enabled'; end if;
  if p_destination_wallet !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' or p_destination_token_account !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' then
    raise exception 'Server-validated Solana wallet and token account required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended('withdrawal:'||p_user_id::text,0));
  select id into v_existing from public.withdrawals where user_id=p_user_id and idempotency_key=p_idempotency_key;
  if v_existing is not null then return v_existing; end if;
  v_submitted_at:=clock_timestamp();
  select * into strict v_settings from public.withdrawal_settings where id=1 for share;
  if not v_settings.withdrawals_enabled then raise exception 'Withdrawals are disabled'; end if;
  if p_requested_diamonds is null or p_requested_diamonds<v_settings.min_withdrawal_diamonds then raise exception 'Withdrawal below minimum'; end if;
  if p_requested_diamonds>v_settings.max_daily_withdrawal_diamonds then raise exception 'Daily withdrawal limit exceeded'; end if;
  select coalesce(sum(requested_diamonds),0) into v_daily from public.withdrawals where user_id=p_user_id
    and submitted_at>=date_trunc('day',v_submitted_at at time zone 'UTC') at time zone 'UTC'
    and submitted_at<(date_trunc('day',v_submitted_at at time zone 'UTC')+interval '1 day') at time zone 'UTC';
  if v_daily+p_requested_diamonds>v_settings.max_daily_withdrawal_diamonds then raise exception 'Daily withdrawal limit exceeded'; end if;
  select * into v_wallet from public.diamond_wallets where user_id=p_user_id for update;
  if not found or v_wallet.available_diamonds<p_requested_diamonds then raise exception 'Insufficient available diamonds'; end if;
  v_gross:=floor(p_requested_diamonds::numeric*1000000/v_settings.diamonds_per_usdc)::bigint;
  v_fee:=floor(v_gross::numeric*v_settings.withdrawal_fee_bps/10000)::bigint; v_net:=v_gross-v_fee;
  if v_gross<=0 or v_net<=0 then raise exception 'Net USDC payout must be positive'; end if;
  v_membership_snapshot:=public.free_chat_membership_snapshot(p_user_id,v_submitted_at);
  select * into strict v_control from public.free_chat_reward_policy_control where singleton;
  if v_control.enabled and v_control.effective_at<=v_submitted_at then v_policy_version:=v_control.policy_version; end if;
  insert into public.withdrawals(
    user_id,idempotency_key,destination_wallet,destination_token_account,requested_diamonds,
    gross_usdc_base_units,fee_usdc_base_units,net_usdc_base_units,diamonds_per_usdc_snapshot,
    fee_bps_snapshot,processing_notice_hours_snapshot,network_snapshot,usdc_mint_snapshot,submitted_at,
    chat_reward_policy_version_snapshot,chat_reward_membership_snapshot
  ) values (
    p_user_id,p_idempotency_key,p_destination_wallet,p_destination_token_account,p_requested_diamonds,
    v_gross,v_fee,v_net,v_settings.diamonds_per_usdc,v_settings.withdrawal_fee_bps,
    v_settings.processing_notice_hours,v_settings.network,v_settings.usdc_mint,v_submitted_at,
    v_policy_version,v_membership_snapshot
  ) returning id into v_id;
  update public.diamond_wallets set available_diamonds=available_diamonds-p_requested_diamonds,
    reserved_diamonds=reserved_diamonds+p_requested_diamonds,updated_at=now() where user_id=p_user_id;
  insert into public.withdrawal_wallet_ledger(user_id,withdrawal_id,event_type,available_delta,reserved_delta,burned_delta)
    values(p_user_id,v_id,'withdrawal_reserve',-p_requested_diamonds,p_requested_diamonds,0);
  return v_id;
end $$;
revoke all on function public.submit_withdrawal(uuid,text,text,bigint,uuid) from public,anon,authenticated;
grant execute on function public.submit_withdrawal(uuid,text,text,bigint,uuid) to service_role;

create or replace function public.prepare_membership_cycle()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_cycle uuid; v_count integer;
begin
  if tg_op='UPDATE' and (
    new.user_id is distinct from old.user_id or
    new.membership_cycle_id is distinct from old.membership_cycle_id or
    new.membership_origin is distinct from old.membership_origin or
    new.source_payment_intent_id is distinct from old.source_payment_intent_id or
    new.source_gift_id is distinct from old.source_gift_id
  ) then raise exception 'Membership source and cycle provenance is immutable'; end if;
  if tg_op='UPDATE' and old.membership_origin='gifted' and old.status<>'active' and new.status='active' then
    raise exception 'Expired or revoked gift subscriptions cannot be reactivated';
  end if;
  if new.status<>'active' then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text,0));
  select count(distinct membership_cycle_id),min(membership_cycle_id::text)::uuid
    into v_count,v_cycle from public.user_subscriptions
    where user_id=new.user_id and status='active' and activated_at<=clock_timestamp()
      and expires_at>clock_timestamp() and membership_cycle_id is not null and id<>new.id;
  if v_count>1 then raise exception 'Active memberships have conflicting cycle provenance'; end if;
  if new.membership_cycle_id is null then new.membership_cycle_id:=coalesce(v_cycle,gen_random_uuid());
  elsif v_cycle is not null and new.membership_cycle_id<>v_cycle then
    raise exception 'New membership must join the active membership cycle';
  end if;
  if new.membership_origin='paid_purchase' and new.source_payment_intent_id is null then
    raise exception 'Paid membership requires its originating payment intent';
  end if;
  if new.membership_origin='gifted' and new.source_gift_id is null then
    raise exception 'Gifted membership requires its originating gift';
  end if;
  if new.membership_origin='gifted' and exists(select 1 from public.membership_gift_issuances
      where id=new.source_gift_id and revoked_at is not null) then
    raise exception 'Revoked gift subscriptions cannot be active';
  end if;
  return new;
end $$;
drop trigger if exists user_subscriptions_prepare_cycle on public.user_subscriptions;
create trigger user_subscriptions_prepare_cycle before insert or update of status,user_id,membership_cycle_id,membership_origin,source_payment_intent_id,source_gift_id
on public.user_subscriptions for each row execute function public.prepare_membership_cycle();

create or replace function public.record_membership_subscription_insert()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_kind text; v_ref uuid;
begin
  v_kind:=case new.membership_origin
    when 'paid_purchase' then 'payment_intent'
    when 'diamond_spin' then 'diamond_spin'
    when 'gifted' then 'gift'
    else 'subscription' end;
  v_ref:=case new.membership_origin
    when 'paid_purchase' then new.source_payment_intent_id
    when 'gifted' then new.source_gift_id
    else new.id end;
  insert into public.membership_entitlement_events(user_id,membership_cycle_id,subscription_id,event_type,source_kind,source_reference,entitlement_state)
  values(new.user_id,new.membership_cycle_id,new.id,'subscription_activated',v_kind,v_ref,
    jsonb_build_object('planId',new.plan_id,'origin',new.membership_origin,'activatedAt',new.activated_at,'expiresAt',new.expires_at,
      'gift',case when new.source_gift_id is null then null else (
        select jsonb_build_object('issuerUserId',g.issuer_user_id,'recipientUserId',g.recipient_user_id,
          'issuedAt',g.issued_at,'reason',g.reason) from public.membership_gift_issuances g where g.id=new.source_gift_id
      ) end))
  on conflict do nothing;
  return new;
end $$;
drop trigger if exists user_subscriptions_record_insert on public.user_subscriptions;
create trigger user_subscriptions_record_insert after insert on public.user_subscriptions
for each row execute function public.record_membership_subscription_insert();

create or replace function public.supersede_complimentary_membership_entitlement()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare g record;
begin
  if new.status<>'active' then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text,0));
  for g in update public.complimentary_free_plan_entitlements c
    set superseded_at=clock_timestamp(),superseded_by_subscription_id=new.id
    where c.user_id=new.user_id and c.superseded_at is null
      and c.starts_at<=clock_timestamp() and clock_timestamp()<c.expires_at
    returning c.id,c.membership_cycle_id,c.qualifying_plan_id,c.expires_at
  loop
    insert into public.membership_entitlement_events(user_id,membership_cycle_id,subscription_id,event_type,source_kind,source_reference,entitlement_state)
    values(new.user_id,g.membership_cycle_id,new.id,'complimentary_superseded','complimentary_entitlement',g.id,
      jsonb_build_object('qualifyingPlanId',g.qualifying_plan_id,'expiresAt',g.expires_at,'supersededAt',clock_timestamp()))
    on conflict do nothing;
  end loop;
  return new;
end $$;
drop trigger if exists user_subscriptions_supersede_complimentary on public.user_subscriptions;
create trigger user_subscriptions_supersede_complimentary after insert or update of status,activated_at,expires_at on public.user_subscriptions
for each row execute function public.supersede_complimentary_membership_entitlement();

create or replace function public.grant_complimentary_free_plan_for_cycle(p_cycle_id uuid)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_user uuid; v_starts timestamptz; v_tier text; v_duration integer; v_sources uuid[]; v_id uuid;
begin
  select user_id into v_user from public.user_subscriptions where membership_cycle_id=p_cycle_id order by user_id limit 1;
  if v_user is null then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text,0));
  -- Direct grant calls first use the existing expiration lifecycle. Calls made
  -- from an expiration trigger already have one row in that lifecycle; avoid
  -- issuing a nested update against rows the outer statement may be processing.
  if pg_trigger_depth()=0 then
    update public.user_subscriptions set status='expired',updated_at=clock_timestamp()
      where user_id=v_user and status='active' and expires_at<=clock_timestamp();
  end if;
  if exists(select 1 from public.user_subscriptions where user_id=v_user and status='active'
      and activated_at<=clock_timestamp() and expires_at>clock_timestamp()) then return null; end if;
  if exists(select 1 from public.user_subscriptions where membership_cycle_id=p_cycle_id
      and status='active' and expires_at>clock_timestamp()) then return null; end if;
  if exists(select 1 from public.complimentary_free_plan_entitlements where user_id=v_user
      and superseded_at is null and starts_at<=clock_timestamp() and expires_at>clock_timestamp()) then return null; end if;
  select max(expires_at),array_agg(id order by plan_id,id),
    (array_agg(plan_id order by case plan_id when 'starter' then 1 when 'basic' then 2 when 'pro' then 3 when 'business' then 4 when 'elite' then 5 else 0 end desc,id desc))[1]
    into v_starts,v_sources,v_tier
    from public.user_subscriptions where membership_cycle_id=p_cycle_id
      and plan_id in ('starter','basic','pro','business','elite')
      and status<>'cancelled' and activated_at<=clock_timestamp() and expires_at<=clock_timestamp();
  if v_tier is null or v_starts is null or v_starts>clock_timestamp() then return null; end if;
  v_duration:=case v_tier when 'starter' then 30 when 'basic' then 60 when 'pro' then 90 when 'business' then 120 when 'elite' then 150 end;
  insert into public.complimentary_free_plan_entitlements(
    user_id,membership_cycle_id,source_subscription_ids,qualifying_plan_id,duration_days,starts_at,expires_at
  ) values(v_user,p_cycle_id,v_sources,v_tier,v_duration,v_starts,v_starts+v_duration*interval '24 hours')
  on conflict(membership_cycle_id) do nothing returning id into v_id;
  if v_id is not null then
    insert into public.membership_entitlement_events(user_id,membership_cycle_id,event_type,source_kind,source_reference,entitlement_state)
    values(v_user,p_cycle_id,'complimentary_granted','membership_cycle',p_cycle_id,
      jsonb_build_object('planId',v_tier,'durationDays',v_duration,'startsAt',v_starts,'expiresAt',v_starts+v_duration*interval '24 hours','sourceSubscriptionIds',to_jsonb(v_sources)))
    on conflict do nothing;
  end if;
  return v_id;
end $$;
revoke all on function public.grant_complimentary_free_plan_for_cycle(uuid) from public,anon,authenticated,service_role;

create or replace function public.record_membership_expiration()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if old.status='active' and new.status='expired' and new.membership_cycle_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(new.user_id::text,0));
    insert into public.membership_entitlement_events(user_id,membership_cycle_id,subscription_id,event_type,source_kind,source_reference,entitlement_state)
    values(new.user_id,new.membership_cycle_id,new.id,'subscription_expired','subscription',new.id,
      jsonb_build_object('planId',new.plan_id,'expiresAt',new.expires_at,'origin',new.membership_origin))
    on conflict do nothing;
    if new.expires_at<=clock_timestamp() and pg_trigger_depth()=1 then
      perform public.grant_complimentary_free_plan_for_cycle(new.membership_cycle_id);
    end if;
  end if;
  return new;
end $$;
drop trigger if exists user_subscriptions_record_expiration on public.user_subscriptions;
create trigger user_subscriptions_record_expiration after update of status on public.user_subscriptions
for each row execute function public.record_membership_expiration();

-- Payment-backed plans retain the existing 30-day timestamp calculation and
-- all existing payment validation. The new link only adds durable provenance.
create or replace function public.activate_subscription_from_intent(p_intent_id uuid,p_actor_id uuid default null)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare i public.payment_intents%rowtype; v public.membership_plan_versions%rowtype; v_id uuid;
  v_activated_at timestamptz; v_expires_at timestamptz;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  select * into i from public.payment_intents where id=p_intent_id for update;
  if not found or i.plan_id='free' then raise exception 'Paid plan intent required'; end if;
  if i.plan_version_id is null then raise exception 'Payment quote is missing its captured purchase version'; end if;
  select id into v_id from public.user_subscriptions where source_payment_intent_id=i.id;
  if found then return v_id; end if;
  select * into v from public.membership_plan_versions where id=i.plan_version_id and plan_id=i.plan_id;
  if not found then raise exception 'Captured purchase version is unavailable'; end if;
  perform pg_advisory_xact_lock(hashtextextended(i.user_id::text,0));
  update public.user_subscriptions set status='expired',updated_at=clock_timestamp()
    where user_id=i.user_id and status='active' and expires_at<=clock_timestamp();
  if exists(select 1 from public.user_subscriptions where user_id=i.user_id and plan_id=i.plan_id
      and status='active' and activated_at<=clock_timestamp() and expires_at>clock_timestamp()) then
    raise exception 'That paid plan tier is already active';
  end if;
  if (select count(*) from public.user_subscriptions where user_id=i.user_id and status='active'
      and activated_at<=clock_timestamp() and expires_at>clock_timestamp())>=3 then
    raise exception 'A maximum of three active paid plans is allowed';
  end if;
  v_activated_at:=clock_timestamp();
  v_expires_at:=v_activated_at+interval '30 days';
  insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at,plan_version_id,
    price_usdc_cents,daily_chat_limit_snapshot,diamonds_per_chat_snapshot,monthly_diamond_cap_snapshot,
    membership_origin,source_payment_intent_id)
  values(i.user_id,i.plan_id,'active',v_activated_at,v_expires_at,v.id,
    v.price_usdc_cents,v.daily_chat_limit,v.diamonds_per_chat,v.monthly_diamond_cap,'paid_purchase',i.id)
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.activate_subscription_from_intent(uuid,uuid) from public,anon,authenticated;
grant execute on function public.activate_subscription_from_intent(uuid,uuid) to service_role;

create or replace function public.expire_due_subscriptions()
returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_user uuid; v_count integer:=0; v_changed integer;
begin
  for v_user in select distinct user_id from public.user_subscriptions
    where status='active' and expires_at<=clock_timestamp() order by user_id
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_user::text,0));
    update public.user_subscriptions set status='expired',updated_at=clock_timestamp()
      where user_id=v_user and status='active' and expires_at<=clock_timestamp();
    get diagnostics v_changed=row_count;
    v_count:=v_count+v_changed;
  end loop;
  return v_count;
end $$;
revoke all on function public.expire_due_subscriptions() from public,anon,authenticated;
grant execute on function public.expire_due_subscriptions() to service_role;

-- Gifted memberships use the same user_subscriptions entitlement rows as
-- purchases and Diamond Spin. Issuance is server-only, admin-audited, and
-- idempotent by the trusted caller's request key.
create function public.admin_issue_gifted_subscription(
  p_actor_user_id uuid,p_recipient_user_id uuid,p_plan_id text,p_reason text,p_idempotency_key uuid
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_gift public.membership_gift_issuances%rowtype;
  v_version public.membership_plan_versions%rowtype;
  v_subscription public.user_subscriptions%rowtype;
  v_gift_id uuid; v_started timestamptz; v_expires timestamptz;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  if p_actor_user_id is null or p_recipient_user_id is null or p_idempotency_key is null then
    raise exception 'Actor, recipient and idempotency key are required';
  end if;
  if p_plan_id not in ('starter','basic','pro','business','elite') then raise exception 'Invalid gift plan'; end if;
  if length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Gift reason must contain at least 8 characters'; end if;
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor_user_id and role='super_admin') then
    raise exception 'Super administrator required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('membership-gift:'||p_idempotency_key::text,0));
  select * into v_gift from public.membership_gift_issuances where idempotency_key=p_idempotency_key for update;
  if found then
    if v_gift.issuer_user_id<>p_actor_user_id or v_gift.recipient_user_id<>p_recipient_user_id
       or v_gift.plan_id<>p_plan_id or v_gift.reason<>btrim(p_reason) then
      raise exception 'Gift idempotency key conflict';
    end if;
    select * into v_subscription from public.user_subscriptions where source_gift_id=v_gift.id;
    if not found then raise exception 'Gift issuance is incomplete'; end if;
    return jsonb_build_object('giftId',v_gift.id,'subscriptionId',v_subscription.id,
      'membershipCycleId',v_subscription.membership_cycle_id,'expiresAt',v_subscription.expires_at,
      'state',case when v_gift.revoked_at is not null then 'revoked'
        when v_subscription.status='active' and v_subscription.expires_at>clock_timestamp() then 'active'
        else 'expired' end);
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_recipient_user_id::text,0));
  update public.user_subscriptions set status='expired',updated_at=clock_timestamp()
    where user_id=p_recipient_user_id and status='active' and expires_at<=clock_timestamp();
  if not exists(select 1 from public.membership_plans where id=p_plan_id and enabled) then
    raise exception 'Gift plan is unavailable';
  end if;
  if exists(select 1 from public.user_subscriptions where user_id=p_recipient_user_id and plan_id=p_plan_id
      and status='active' and activated_at<=clock_timestamp() and expires_at>clock_timestamp()) then
    raise exception 'That membership tier is already active';
  end if;
  if (select count(*) from public.user_subscriptions where user_id=p_recipient_user_id and status='active'
      and activated_at<=clock_timestamp() and expires_at>clock_timestamp())>=3 then
    raise exception 'A maximum of three active memberships is allowed';
  end if;
  select * into v_version from public.membership_plan_versions where plan_id=p_plan_id
    and effective_at<=clock_timestamp() order by effective_at desc,id desc limit 1;
  if not found then raise exception 'Current membership plan version is unavailable'; end if;

  insert into public.membership_gift_issuances(idempotency_key,issuer_user_id,recipient_user_id,plan_id,reason)
    values(p_idempotency_key,p_actor_user_id,p_recipient_user_id,p_plan_id,btrim(p_reason))
    on conflict(idempotency_key) do nothing returning id into v_gift_id;
  if v_gift_id is null then raise exception 'Gift idempotency key was concurrently claimed'; end if;
  v_started:=clock_timestamp(); v_expires:=v_started+interval '30 days';
  insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at,plan_version_id,
    price_usdc_cents,daily_chat_limit_snapshot,diamonds_per_chat_snapshot,monthly_diamond_cap_snapshot,
    membership_origin,source_gift_id)
  values(p_recipient_user_id,p_plan_id,'active',v_started,v_expires,v_version.id,
    v_version.price_usdc_cents,v_version.daily_chat_limit,v_version.diamonds_per_chat,v_version.monthly_diamond_cap,
    'gifted',v_gift_id)
  returning * into v_subscription;
  return jsonb_build_object('giftId',v_gift_id,'subscriptionId',v_subscription.id,
    'membershipCycleId',v_subscription.membership_cycle_id,'expiresAt',v_subscription.expires_at,'state','active');
end $$;
revoke all on function public.admin_issue_gifted_subscription(uuid,uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.admin_issue_gifted_subscription(uuid,uuid,text,text,uuid) to service_role;

create function public.admin_revoke_gifted_subscription(
  p_actor_user_id uuid,p_gift_id uuid,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_gift public.membership_gift_issuances%rowtype; v_subscription public.user_subscriptions%rowtype;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  if p_actor_user_id is null or p_gift_id is null then raise exception 'Actor and gift are required'; end if;
  if length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Revocation reason must contain at least 8 characters'; end if;
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor_user_id and role='super_admin') then
    raise exception 'Super administrator required';
  end if;
  select * into v_gift from public.membership_gift_issuances where id=p_gift_id;
  if not found then raise exception 'Gift not found'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_gift.recipient_user_id::text,0));
  select * into strict v_gift from public.membership_gift_issuances where id=p_gift_id for update;
  if v_gift.revoked_at is not null then
    select * into v_subscription from public.user_subscriptions where source_gift_id=v_gift.id;
    return jsonb_build_object('giftId',v_gift.id,'subscriptionId',v_subscription.id,'state','revoked');
  end if;
  select * into strict v_subscription from public.user_subscriptions where source_gift_id=v_gift.id for update;
  if v_subscription.status<>'active' or v_subscription.activated_at>clock_timestamp()
     or v_subscription.expires_at<=clock_timestamp() then raise exception 'Gift is not currently active'; end if;
  update public.user_subscriptions set status='cancelled',updated_at=clock_timestamp() where id=v_subscription.id;
  update public.membership_gift_issuances set revoked_at=clock_timestamp(),revoked_by=p_actor_user_id,
    revoke_reason=btrim(p_reason) where id=v_gift.id;
  insert into public.membership_entitlement_events(user_id,membership_cycle_id,subscription_id,event_type,source_kind,source_reference,previous_state,entitlement_state)
  values(v_gift.recipient_user_id,v_subscription.membership_cycle_id,v_subscription.id,'gift_revoked','gift',v_gift.id,
    jsonb_build_object('status',v_subscription.status,'expiresAt',v_subscription.expires_at),
    jsonb_build_object('revokedBy',p_actor_user_id,'reason',btrim(p_reason),'revokedAt',clock_timestamp()))
  on conflict do nothing;
  return jsonb_build_object('giftId',v_gift.id,'subscriptionId',v_subscription.id,'state','revoked');
end $$;
revoke all on function public.admin_revoke_gifted_subscription(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.admin_revoke_gifted_subscription(uuid,uuid,text) to service_role;

-- Diamond Spin's existing Starter grant remains the same entitlement. Its
-- previous row state is now recorded before the existing renewal mutation.
create or replace function game_private.diamond_spin_grant_gold(p_user uuid,p_id uuid)
returns jsonb language plpgsql set search_path=pg_catalog,public,game_private set timezone='UTC' as $$
<<gold_grant>>
declare reward game_private.diamond_spin_gold_rewards%rowtype; starter public.user_subscriptions%rowtype;
  started timestamptz; subscription_id uuid; v_cycle uuid; v_before jsonb; v_after jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  update public.user_subscriptions set status='expired',updated_at=clock_timestamp()
    where user_id=p_user and status='active' and expires_at<=clock_timestamp();
  select * into reward from game_private.diamond_spin_gold_rewards where spin_id=p_id and user_id=p_user for update;
  if not found then raise exception 'Gold reward unavailable'; end if;
  if reward.granted_at is not null then return jsonb_build_object('state','active','expiresAt',reward.expires_at); end if;
  started:=clock_timestamp();
  select * into starter from public.user_subscriptions where user_id=p_user and plan_id='starter' and status='active'
    and activated_at<=started and expires_at>started for update;
  if found then
    v_before:=to_jsonb(starter);
    update public.user_subscriptions set activated_at=started,expires_at=started+interval '720 hours',
      earned_diamonds=0,updated_at=started where id=starter.id;
    subscription_id:=starter.id; v_cycle:=starter.membership_cycle_id;
  elsif (select count(*) from public.user_subscriptions where user_id=p_user and plan_id<>'free'
      and status='active' and activated_at<=started and expires_at>started)<3 then
    insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at,membership_origin)
      values(p_user,'starter','active',started,started+interval '720 hours','diamond_spin') returning id,membership_cycle_id into subscription_id,v_cycle;
  else
    return jsonb_build_object('state','pending');
  end if;
  select to_jsonb(s) into v_after from public.user_subscriptions s where s.id=subscription_id;
  insert into public.membership_entitlement_events(user_id,membership_cycle_id,subscription_id,event_type,source_kind,source_reference,previous_state,entitlement_state,occurred_at)
  values(p_user,v_cycle,subscription_id,'diamond_spin_grant','diamond_spin',p_id,v_before,
    jsonb_build_object('subscription',v_after,'expiresAt',started+interval '720 hours'),started)
  on conflict do nothing;
  update game_private.diamond_spin_gold_rewards set subscription_id=gold_grant.subscription_id,
    previous_subscription=case when starter.id is not null then to_jsonb(starter) end,
    granted_at=started,expires_at=started+interval '720 hours' where spin_id=p_id;
  return jsonb_build_object('state','active','expiresAt',started+interval '720 hours');
end
$$;

alter table public.chat_reward_requests add column chat_access_only boolean not null default false;

-- Access-only reservations still consume the user's normal daily chat slot, but
-- never hold a reward allocation. Exclude them from legacy pending reward math.
create or replace function public.legacy_full_chat_reward_slots(p_user_id uuid,p_at timestamptz,p_exclude_request uuid default null)
returns integer language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare s record; v_paid_count integer; v_rate integer; v_reserved integer; v_daily_earned bigint;
  v_rolling_remaining bigint; v_daily_remaining bigint; v_slots integer; v_result integer;
  v_day_start timestamptz; v_reset_at timestamptz; v_free_rate integer; v_free_cap integer; v_free_daily integer;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  v_reset_at:=date_trunc('day',p_at at time zone 'UTC') at time zone 'UTC'; v_day_start:=v_reset_at;
  select count(*)::integer into v_paid_count from public.user_subscriptions s
    where s.user_id=p_user_id and s.status='active' and s.activated_at<=p_at and s.expires_at>p_at;
  select count(*)::integer into v_reserved from public.chat_reward_requests
    where user_id=p_user_id and status='reserved' and not chat_access_only and created_at>=v_day_start
      and created_at>p_at-interval '2 minutes' and chat_request_id is distinct from p_exclude_request;
  if v_paid_count>0 then
    v_result:=2147483647;
    for s in select id,daily_chat_limit_snapshot,diamonds_per_chat_snapshot,monthly_diamond_cap_snapshot,earned_diamonds
      from public.user_subscriptions where user_id=p_user_id and status='active' and activated_at<=p_at and expires_at>p_at loop
      v_rate:=s.diamonds_per_chat_snapshot; if v_rate<=0 then return 0; end if;
      select coalesce(sum(diamonds),0)::bigint into v_daily_earned from public.chat_reward_ledger
        where subscription_id=s.id and completed_at>=v_day_start and completed_at<p_at;
      v_rolling_remaining:=greatest(0,s.monthly_diamond_cap_snapshot::bigint-s.earned_diamonds::bigint-v_reserved::bigint*v_rate);
      v_daily_remaining:=greatest(0,s.daily_chat_limit_snapshot::bigint*v_rate-v_daily_earned-v_reserved::bigint*v_rate);
      v_slots:=least((v_rolling_remaining/v_rate)::integer,(v_daily_remaining/v_rate)::integer);
      v_result:=least(v_result,v_slots);
    end loop;
    return greatest(0,coalesce(v_result,0));
  end if;
  select daily_chat_limit,diamonds_per_chat,monthly_diamond_cap into v_free_daily,v_free_rate,v_free_cap
    from public.membership_plans where id='free' and enabled;
  if coalesce(v_free_rate,0)<=0 then return 0; end if;
  select coalesce(sum(reward_diamonds),0)::bigint into v_rolling_remaining from public.chat_reward_requests
    where user_id=p_user_id and free_reward and status='completed' and completed_at>p_at-interval '30 days';
  v_rolling_remaining:=greatest(0,v_free_cap::bigint-v_rolling_remaining-v_reserved::bigint*v_free_rate);
  select coalesce(sum(reward_diamonds),0)::bigint into v_daily_earned from public.chat_reward_requests
    where user_id=p_user_id and free_reward and status='completed' and completed_at>=v_day_start and completed_at<p_at;
  v_daily_remaining:=greatest(0,v_free_daily::bigint*v_free_rate-v_daily_earned-v_reserved::bigint*v_free_rate);
  return least((v_rolling_remaining/v_free_rate)::integer,(v_daily_remaining/v_free_rate)::integer);
end $$;

alter function public.reserve_eligible_chat_request(uuid,uuid,date)
  rename to reserve_eligible_chat_request_before_free_withdrawal_restriction;
revoke all on function public.reserve_eligible_chat_request_before_free_withdrawal_restriction(uuid,uuid,date)
  from public,anon,authenticated,service_role;
create function public.reserve_eligible_chat_request(p_user_id uuid,p_chat_request_id uuid,p_utc_date date)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_result jsonb; v_restricted boolean;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null or p_chat_request_id is null or p_utc_date is null then raise exception 'Invalid chat request'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user_id::text,0));
  v_restricted:=public.free_chat_reward_is_restricted(p_user_id,clock_timestamp());
  if v_restricted then
    v_result:=public.reserve_eligible_chat_request_before_combined_entitlement(p_user_id,p_chat_request_id,p_utc_date);
  else
    v_result:=public.reserve_eligible_chat_request_before_free_withdrawal_restriction(p_user_id,p_chat_request_id,p_utc_date);
  end if;
  if v_result->>'state'='reserved' then
    update public.chat_reward_requests set chat_access_only=v_restricted
      where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved';
    if v_restricted then
      update public.subscription_reward_allocations set status='released'
        where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved';
      return v_result||jsonb_build_object('rewardEligible',false,'rewardDiamonds',0,'chatRewardRestricted',true);
    end if;
    return v_result||jsonb_build_object('chatRewardRestricted',false);
  end if;
  return v_result||jsonb_build_object('chatRewardRestricted',v_restricted);
end $$;
revoke all on function public.reserve_eligible_chat_request(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.reserve_eligible_chat_request(uuid,uuid,date) to service_role;

alter function public.complete_eligible_chat_reward(uuid,uuid,timestamptz)
  rename to complete_eligible_chat_reward_before_free_withdrawal_restriction;
revoke all on function public.complete_eligible_chat_reward_before_free_withdrawal_restriction(uuid,uuid,timestamptz)
  from public,anon,authenticated,service_role;
create function public.complete_eligible_chat_reward(p_user_id uuid,p_chat_request_id uuid,p_completed_at timestamptz)
returns bigint language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_request public.chat_reward_requests%rowtype; v_diamonds bigint; v_restricted boolean;
  v_cutover timestamptz; v_allocation public.subscription_reward_allocations%rowtype; v_can_reward boolean:=true;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null or p_chat_request_id is null then raise exception 'Invalid chat request'; end if;
  if p_completed_at is null or p_completed_at>clock_timestamp()+interval '1 minute' then raise exception 'Invalid completion timestamp'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user_id::text,0));
  select * into v_request from public.chat_reward_requests where user_id=p_user_id and chat_request_id=p_chat_request_id for update;
  if not found then raise exception 'Chat quota reservation required'; end if;
  if v_request.status='completed' then return v_request.reward_diamonds; end if;
  if v_request.status<>'reserved' then raise exception 'Active chat quota reservation required'; end if;
  v_restricted:=public.free_chat_reward_is_restricted(p_user_id,p_completed_at);
  if v_restricted then v_can_reward:=false; end if;

  if v_can_reward and v_request.chat_access_only then
    select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;
    if v_request.created_at>=v_cutover then
      perform public.assign_subscription_reward_bucket(p_user_id,p_chat_request_id,v_request.utc_date);
      select * into v_allocation from public.subscription_reward_allocations
        where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved' and diamonds>0
        order by assigned_at desc limit 1;
      v_can_reward:=found and public.combined_reward_allocation_is_full(p_user_id,p_chat_request_id,v_request.utc_date);
    else
      v_can_reward:=public.legacy_full_chat_reward_slots(p_user_id,p_completed_at,p_chat_request_id)>0;
    end if;
  end if;

  if not v_can_reward then
    update public.subscription_reward_allocations set status='released'
      where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved';
    update public.chat_reward_requests set status='completed',reward_diamonds=0,free_reward=false,
      chat_access_only=true,completed_at=p_completed_at
      where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved';
    insert into public.daily_chat_usage(user_id,utc_date,completed_chats) values(p_user_id,v_request.utc_date,1)
      on conflict(user_id,utc_date) do update set completed_chats=public.daily_chat_usage.completed_chats+1,updated_at=now();
    return 0;
  end if;

  update public.chat_reward_requests set chat_access_only=false
    where user_id=p_user_id and chat_request_id=p_chat_request_id;
  v_diamonds:=public.complete_eligible_chat_reward_before_free_withdrawal_restriction(p_user_id,p_chat_request_id,p_completed_at);
  return v_diamonds;
end $$;
revoke all on function public.complete_eligible_chat_reward(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.complete_eligible_chat_reward(uuid,uuid,timestamptz) to service_role;

alter function public.get_authoritative_chat_entitlements(uuid)
  rename to get_authoritative_chat_entitlements_before_free_withdrawal_restriction;
revoke all on function public.get_authoritative_chat_entitlements_before_free_withdrawal_restriction(uuid)
  from public,anon,authenticated,service_role;
create function public.get_authoritative_chat_entitlements(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_result jsonb; v_now timestamptz; v_restricted boolean; v_daily integer; v_used integer; v_comp jsonb;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null then raise exception 'User is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,0));
  update public.user_subscriptions set status='expired',updated_at=clock_timestamp()
    where user_id=p_user_id and status='active' and expires_at<=clock_timestamp();
  v_result:=public.get_authoritative_chat_entitlements_before_free_withdrawal_restriction(p_user_id);
  v_now:=coalesce((v_result->>'serverTime')::timestamptz,clock_timestamp());
  v_restricted:=public.free_chat_reward_is_restricted(p_user_id,v_now);
  if v_restricted then
    v_daily:=greatest(0,coalesce((v_result->>'dailyChatLimit')::integer,0));
    v_used:=greatest(0,coalesce((v_result->>'dailyChats')::integer,0));
    v_result:=v_result||jsonb_build_object(
      'eligibleDiamondsPerChat',0,'remainingRewardSlots',0,'dailyDiamondPotential',0,
      'combinedChatRemaining',greatest(0,v_daily-v_used),'combinedChatLimit',v_daily
    );
  end if;
  select jsonb_build_object('id',c.id,'planId',c.qualifying_plan_id,'startsAt',c.starts_at,'expiresAt',c.expires_at)
    into v_comp from public.complimentary_free_plan_entitlements c
    where c.user_id=p_user_id and c.superseded_at is null and c.starts_at<=v_now and v_now<c.expires_at
    order by c.starts_at desc limit 1;
  return v_result||jsonb_build_object('chatRewardRestricted',v_restricted,
    'complimentaryFreePlanEntitlement',coalesce(v_comp,'null'::jsonb));
end $$;
revoke all on function public.get_authoritative_chat_entitlements(uuid) from public,anon,authenticated;
grant execute on function public.get_authoritative_chat_entitlements(uuid) to service_role;

notify pgrst,'reload schema';
commit;
