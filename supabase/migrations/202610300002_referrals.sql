-- Requires 202610300001_stack_subscription_rewards.sql and Supabase Auth.
-- Account creation generates a code; verified users commit attribution separately.
create extension if not exists pgcrypto;

create table if not exists public.referral_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  referral_code text not null,
  referral_code_normalized text generated always as (upper(btrim(referral_code))) stored,
  created_at timestamptz not null default now(),
  constraint referral_profiles_code_format check (referral_code_normalized ~ '^EARN[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$')
);
create unique index if not exists referral_profiles_code_normalized_unique
  on public.referral_profiles (referral_code_normalized);

create table if not exists public.referral_relationships (
  id uuid primary key default gen_random_uuid(),
  referrer_user_id uuid not null references auth.users(id) on delete restrict,
  referred_user_id uuid not null references auth.users(id) on delete restrict,
  referral_code_used text not null,
  attributed_at timestamptz not null default now(),
  status text not null default 'active' check (status in ('active', 'invalidated')),
  invalidated_at timestamptz,
  invalidation_reason text,
  created_at timestamptz not null default now(),
  constraint referral_relationship_no_self check (referrer_user_id <> referred_user_id),
  constraint referral_relationship_one_referrer unique (referred_user_id),
  constraint referral_relationship_invalidation check (
    (status = 'active' and invalidated_at is null and invalidation_reason is null) or
    (status = 'invalidated' and invalidated_at is not null and nullif(btrim(invalidation_reason), '') is not null)
  )
);
create index if not exists referral_relationships_referrer_created
  on public.referral_relationships (referrer_user_id, attributed_at desc);
create index if not exists referral_relationships_referred
  on public.referral_relationships (referred_user_id);

create table if not exists public.eligible_chat_earning_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete restrict,
  chat_request_id uuid not null unique,
  eligible_diamonds bigint not null check (eligible_diamonds > 0),
  reward_reference text not null,
  earned_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists eligible_chat_earning_events_user_earned
  on public.eligible_chat_earning_events (user_id, earned_at desc);

create table if not exists public.referral_daily_settlements (
  id uuid primary key default gen_random_uuid(),
  referrer_user_id uuid not null references auth.users(id) on delete restrict,
  settlement_date_utc date not null,
  total_eligible_source_diamonds bigint not null default 0 check (total_eligible_source_diamonds >= 0),
  total_commission_fractional_units bigint not null default 0 check (total_commission_fractional_units >= 0),
  whole_diamonds_credited bigint not null default 0 check (whole_diamonds_credited >= 0),
  fractional_units_carried_forward smallint not null default 0 check (fractional_units_carried_forward between 0 and 9),
  status text not null default 'processing' check (status in ('processing', 'complete', 'failed')),
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (referrer_user_id, settlement_date_utc)
);

create table if not exists public.referral_commission_events (
  id uuid primary key default gen_random_uuid(),
  referrer_user_id uuid not null references auth.users(id) on delete restrict,
  referred_user_id uuid not null references auth.users(id) on delete restrict,
  source_chat_request_id uuid not null unique references public.eligible_chat_earning_events(chat_request_id) on delete restrict,
  source_reward_reference text not null,
  eligible_source_diamonds bigint not null check (eligible_source_diamonds > 0),
  commission_rate_bps integer not null default 1000 check (commission_rate_bps = 1000),
  commission_amount_fractional_units bigint not null check (commission_amount_fractional_units > 0),
  earned_at timestamptz not null,
  settlement_status text not null default 'pending' check (settlement_status in ('pending', 'settled')),
  settlement_id uuid references public.referral_daily_settlements(id) on delete restrict,
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  constraint referral_commission_direct_only check (referrer_user_id <> referred_user_id),
  constraint referral_commission_settlement_state check (
    (settlement_status = 'pending' and settlement_id is null and settled_at is null) or
    (settlement_status = 'settled' and settlement_id is not null and settled_at is not null)
  )
);
create index if not exists referral_commission_pending_by_referrer
  on public.referral_commission_events (referrer_user_id, earned_at) where settlement_status = 'pending';
create index if not exists referral_commission_by_referred
  on public.referral_commission_events (referred_user_id, earned_at desc);

create table if not exists public.referral_reward_ledger (
  id uuid primary key default gen_random_uuid(),
  referrer_user_id uuid not null references auth.users(id) on delete restrict,
  settlement_id uuid not null references public.referral_daily_settlements(id) on delete restrict,
  diamonds bigint not null check (diamonds > 0),
  event_type text not null check (event_type in ('REFERRAL_COMMISSION', 'ADMIN_ADJUSTMENT', 'FRAUD_REVERSAL')),
  adjustment_reference text,
  created_at timestamptz not null default now(),
  unique (settlement_id)
);
create index if not exists referral_reward_ledger_user_created
  on public.referral_reward_ledger (referrer_user_id, created_at desc);

-- Create immutable, human-readable codes with 40 bits of cryptographic entropy.
create or replace function public.generate_referral_code()
returns text language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  bytes bytea;
  suffix text;
  i integer;
begin
  bytes := gen_random_bytes(8);
  suffix := '';
  for i in 0..7 loop
    suffix := suffix || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1);
  end loop;
  return 'EARN' || suffix;
end $$;
revoke all on function public.generate_referral_code() from public, anon, authenticated;

create or replace function public.create_referral_profile_for_user()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  attempt integer;
begin
  for attempt in 1..8 loop
    begin
      insert into public.referral_profiles (user_id, referral_code)
      values (new.id, public.generate_referral_code());
      return new;
    exception when unique_violation then
      if attempt = 8 then raise; end if;
    end;
  end loop;
  return new;
end $$;
drop trigger if exists create_referral_profile_after_signup on auth.users;
create trigger create_referral_profile_after_signup
after insert on auth.users for each row execute function public.create_referral_profile_for_user();

-- Idempotent backfill; existing profiles and codes are never replaced.
do $$
declare
  account record;
  attempt integer;
begin
  for account in select users.id from auth.users users
    left join public.referral_profiles profiles on profiles.user_id = users.id
    where profiles.user_id is null
  loop
    for attempt in 1..8 loop
      begin
        insert into public.referral_profiles (user_id, referral_code)
        values (account.id, public.generate_referral_code())
        on conflict (user_id) do nothing;
        exit;
      exception when unique_violation then
        if attempt = 8 then raise; end if;
      end;
    end loop;
  end loop;
end $$;

alter table public.referral_profiles enable row level security;
alter table public.referral_relationships enable row level security;
alter table public.eligible_chat_earning_events enable row level security;
alter table public.referral_daily_settlements enable row level security;
alter table public.referral_commission_events enable row level security;
alter table public.referral_reward_ledger enable row level security;

create policy "users read own referral code" on public.referral_profiles
  for select using (auth.uid() = user_id);
create policy "users read their referral relationships" on public.referral_relationships
  for select using (auth.uid() = referrer_user_id);
create policy "users read own referral earnings" on public.referral_commission_events
  for select using (auth.uid() = referrer_user_id);
create policy "users read own referral settlements" on public.referral_daily_settlements
  for select using (auth.uid() = referrer_user_id);
create policy "users read own referral reward ledger" on public.referral_reward_ledger
  for select using (auth.uid() = referrer_user_id);
-- No end-user policies allow inserting, updating, or deleting referral accounting rows.

create or replace function public.commit_referral_attribution(p_referral_code text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_referred uuid := auth.uid();
  v_referrer uuid;
  v_confirmed_at timestamptz;
  v_limit integer;
  v_unlimited boolean := false;
  v_count bigint;
  v_existing uuid;
  v_code text := upper(btrim(coalesce(p_referral_code, '')));
begin
  if v_referred is null then return jsonb_build_object('attributed', false, 'reason', 'AUTH_REQUIRED'); end if;
  if v_code = '' then return jsonb_build_object('attributed', false, 'reason', 'NO_CODE'); end if;
  if v_code !~ '^EARN[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$' then
    return jsonb_build_object('attributed', false, 'reason', 'INVALID_CODE');
  end if;
  select email_confirmed_at into v_confirmed_at from auth.users where id = v_referred;
  if v_confirmed_at is null then return jsonb_build_object('attributed', false, 'reason', 'ACCOUNT_NOT_VERIFIED'); end if;
  select user_id into v_referrer from public.referral_profiles where referral_code_normalized = v_code;
  if v_referrer is null then return jsonb_build_object('attributed', false, 'reason', 'INVALID_CODE'); end if;
  if v_referrer = v_referred then return jsonb_build_object('attributed', false, 'reason', 'SELF_REFERRAL'); end if;

  perform pg_advisory_xact_lock(hashtextextended(v_referrer::text, 0));
  select referrer_user_id into v_existing from public.referral_relationships where referred_user_id = v_referred;
  if v_existing is not null then
    return jsonb_build_object('attributed', false, 'reason', case when v_existing = v_referrer then 'ALREADY_ATTRIBUTED' else 'ATTRIBUTION_LOCKED' end);
  end if;

  select coalesce(bool_or(plan_id in ('pro', 'business', 'elite')), false),
         coalesce(max(case plan_id when 'starter' then 20 when 'basic' then 50 else 0 end), 0)
    into v_unlimited, v_limit
  from public.user_subscriptions
  where user_id = v_referrer and status = 'active' and activated_at <= now() and now() < expires_at;
  if not v_unlimited and v_limit = 0 then v_limit := 5; end if;
  select count(*) into v_count from public.referral_relationships
    where referrer_user_id = v_referrer and status = 'active';
  if not v_unlimited and v_count >= v_limit then
    return jsonb_build_object('attributed', false, 'reason', 'REFERRER_LIMIT_REACHED');
  end if;

  insert into public.referral_relationships (referrer_user_id, referred_user_id, referral_code_used, attributed_at)
  values (v_referrer, v_referred, v_code, now());
  return jsonb_build_object('attributed', true, 'reason', 'ATTRIBUTED');
end $$;
revoke all on function public.commit_referral_attribution(text) from public, anon;
grant execute on function public.commit_referral_attribution(text) to authenticated;

-- Called only from the successful chat reward transaction, after the referred user's
-- entire stacked chat award has been committed. This creates one top-level event.
create or replace function public.record_eligible_chat_earning(
  p_user_id uuid,
  p_chat_request_id uuid,
  p_eligible_diamonds bigint,
  p_reward_reference text,
  p_earned_at timestamptz
) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_event_id uuid;
  v_referrer uuid;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_eligible_diamonds <= 0 or nullif(btrim(p_reward_reference), '') is null then
    raise exception 'A positive committed chat earning and reward reference are required';
  end if;
  insert into public.eligible_chat_earning_events (user_id, chat_request_id, eligible_diamonds, reward_reference, earned_at)
  values (p_user_id, p_chat_request_id, p_eligible_diamonds, p_reward_reference, p_earned_at)
  on conflict (chat_request_id) do nothing
  returning id into v_event_id;
  if v_event_id is null then return false; end if;

  select referrer_user_id into v_referrer from public.referral_relationships
  where referred_user_id = p_user_id and status = 'active';
  if v_referrer is not null then
    insert into public.referral_commission_events (
      referrer_user_id, referred_user_id, source_chat_request_id, source_reward_reference,
      eligible_source_diamonds, commission_rate_bps, commission_amount_fractional_units, earned_at
    ) values (
      v_referrer, p_user_id, p_chat_request_id, p_reward_reference,
      p_eligible_diamonds, 1000, p_eligible_diamonds, p_earned_at
    );
  end if;
  return true;
end $$;
revoke all on function public.record_eligible_chat_earning(uuid, uuid, bigint, text, timestamptz) from public, anon, authenticated;
grant execute on function public.record_eligible_chat_earning(uuid, uuid, bigint, text, timestamptz) to service_role;

create or replace function public.settle_referral_rewards(p_settlement_date date default (timezone('utc', now())::date - 1))
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_referrer uuid;
  v_pending bigint;
  v_pending_source bigint;
  v_carry bigint;
  v_total bigint;
  v_whole bigint;
  v_remainder bigint;
  v_id uuid;
  v_done integer := 0;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_settlement_date >= timezone('utc', now())::date then raise exception 'Only completed UTC days may be settled'; end if;

  for v_referrer in
    select distinct candidates.referrer_user_id from (
      select events.referrer_user_id from public.referral_commission_events events
      where events.settlement_status = 'pending'
        and events.earned_at < ((p_settlement_date + 1)::timestamp at time zone 'UTC')
      union
      select prior.referrer_user_id from public.referral_daily_settlements prior
      where prior.fractional_units_carried_forward > 0
    ) candidates order by candidates.referrer_user_id
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_referrer::text || ':' || p_settlement_date::text, 0));
    if exists (select 1 from public.referral_daily_settlements where referrer_user_id = v_referrer and settlement_date_utc = p_settlement_date and status = 'complete') then
      continue;
    end if;
    select coalesce(sum(commission_amount_fractional_units), 0),
           coalesce(sum(eligible_source_diamonds), 0)
      into v_pending, v_pending_source
    from public.referral_commission_events
    where referrer_user_id = v_referrer and settlement_status = 'pending'
      and earned_at < ((p_settlement_date + 1)::timestamp at time zone 'UTC');
    select coalesce((select fractional_units_carried_forward from public.referral_daily_settlements
      where referrer_user_id = v_referrer and settlement_date_utc < p_settlement_date
      order by settlement_date_utc desc limit 1), 0) into v_carry;
    v_total := v_pending + v_carry;
    if v_total = 0 then continue; end if;
    v_whole := v_total / 10;
    v_remainder := v_total % 10;

    insert into public.referral_daily_settlements (
      referrer_user_id, settlement_date_utc, total_eligible_source_diamonds,
      total_commission_fractional_units, whole_diamonds_credited,
      fractional_units_carried_forward, status, processed_at
    ) values (v_referrer, p_settlement_date, v_pending_source, v_total, v_whole, v_remainder, 'processing', now())
    on conflict (referrer_user_id, settlement_date_utc) do nothing
    returning id into v_id;
    if v_id is null then continue; end if;

    update public.referral_commission_events
      set settlement_status = 'settled', settlement_id = v_id, settled_at = now()
      where referrer_user_id = v_referrer and settlement_status = 'pending'
        and earned_at < ((p_settlement_date + 1)::timestamp at time zone 'UTC');
    if v_whole > 0 then
      insert into public.diamond_wallets (user_id, available_diamonds)
      values (v_referrer, v_whole)
      on conflict (user_id) do update set
        available_diamonds = public.diamond_wallets.available_diamonds + excluded.available_diamonds,
        updated_at = now();
      insert into public.referral_reward_ledger (referrer_user_id, settlement_id, diamonds, event_type)
      values (v_referrer, v_id, v_whole, 'REFERRAL_COMMISSION');
    end if;
    update public.referral_daily_settlements set status = 'complete', processed_at = now() where id = v_id;
    v_done := v_done + 1;
  end loop;
  return v_done;
end $$;
revoke all on function public.settle_referral_rewards(date) from public, anon, authenticated;
grant execute on function public.settle_referral_rewards(date) to service_role;

-- Safe dashboard read: masked identity only, no email, wallet, or private user data.
create or replace function public.get_referral_dashboard()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_code text;
  v_limit integer;
  v_unlimited boolean := false;
  v_count bigint;
  v_pending bigint;
  v_credited bigint;
  v_earned bigint;
  v_referrals jsonb;
  v_settlements jsonb;
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  select referral_code into v_code from public.referral_profiles where user_id = v_user;
  select coalesce(bool_or(plan_id in ('pro', 'business', 'elite')), false),
         coalesce(max(case plan_id when 'starter' then 20 when 'basic' then 50 else 0 end), 0)
    into v_unlimited, v_limit from public.user_subscriptions
    where user_id = v_user and status = 'active' and activated_at <= now() and now() < expires_at;
  if not v_unlimited and v_limit = 0 then v_limit := 5; end if;
  select count(*) into v_count from public.referral_relationships where referrer_user_id = v_user and status = 'active';
  select coalesce(sum(commission_amount_fractional_units) filter (where settlement_status = 'pending'), 0),
         coalesce(sum(commission_amount_fractional_units), 0)
    into v_pending, v_earned from public.referral_commission_events where referrer_user_id = v_user;
  select coalesce(sum(diamonds), 0) into v_credited from public.referral_reward_ledger where referrer_user_id = v_user;
  select coalesce(jsonb_agg(jsonb_build_object(
    'displayName', 'Member ' || left(referral.referred_user_id::text, 8),
    'joinedAt', referral.attributed_at,
    'earningRecently', exists(select 1 from public.eligible_chat_earning_events earnings
      where earnings.user_id = referral.referred_user_id and earnings.earned_at >= now() - interval '30 days'),
    'commissionFractionalUnits', coalesce((select sum(events.commission_amount_fractional_units) from public.referral_commission_events events
      where events.referrer_user_id = v_user and events.referred_user_id = referral.referred_user_id), 0)
  ) order by referral.attributed_at desc), '[]'::jsonb)
  into v_referrals from public.referral_relationships referral
  where referral.referrer_user_id = v_user and referral.status = 'active';
  select coalesce(jsonb_agg(jsonb_build_object(
    'date', settlement_date_utc,
    'eligibleCommissionFractionalUnits', total_commission_fractional_units,
    'diamondsCredited', whole_diamonds_credited,
    'fractionalUnitsCarriedForward', fractional_units_carried_forward,
    'status', status
  ) order by settlement_date_utc desc), '[]'::jsonb)
  into v_settlements from (select * from public.referral_daily_settlements
    where referrer_user_id = v_user order by settlement_date_utc desc limit 30) settlement;

  return jsonb_build_object(
    'code', v_code,
    'referralCount', v_count,
    'limit', case when v_unlimited then null else v_limit end,
    'unlimited', v_unlimited,
    'remaining', case when v_unlimited then null else greatest(0, v_limit - v_count) end,
    'newReferralsLocked', (not v_unlimited and v_count >= v_limit),
    'activeEarningReferrals', (select count(distinct relationship.referred_user_id)
      from public.referral_relationships relationship
      join public.eligible_chat_earning_events earnings on earnings.user_id = relationship.referred_user_id
      where relationship.referrer_user_id = v_user and relationship.status = 'active' and earnings.earned_at >= now() - interval '30 days'),
    'pendingFractionalUnits', v_pending,
    'creditedDiamonds', v_credited,
    'lifetimeCommissionFractionalUnits', v_earned,
    'referrals', v_referrals,
    'settlements', v_settlements
  );
end $$;
revoke all on function public.get_referral_dashboard() from public, anon;
grant execute on function public.get_referral_dashboard() to authenticated;
