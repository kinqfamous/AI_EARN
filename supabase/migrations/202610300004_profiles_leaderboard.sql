-- Profiles, opt-in payout publication, and ledger-derived rankings.
-- Apply after migrations 001-003. This migration does not seed demo users or balances.
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  username_normalized text generated always as (lower(username)) stored,
  public_payout_visibility boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_username_format check (
    char_length(username) between 3 and 20 and
    username ~ '^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$'
  )
);
-- Upgrade an existing app-created profile table in place. Common earlier setups
-- used `id` as the auth.users key and did not have normalized username columns.
alter table public.profiles add column if not exists user_id uuid;
do $$
begin
  if exists(select 1 from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='id') then
    execute 'update public.profiles set user_id = id where user_id is null';
  end if;
  if exists(select 1 from public.profiles where user_id is null) then
    raise exception 'Cannot upgrade public.profiles: map every existing profile to auth.users using user_id or id before retrying';
  end if;
end $$;
alter table public.profiles alter column user_id set not null;
create unique index if not exists profiles_user_id_unique on public.profiles(user_id);
do $$
begin
  if not exists(select 1 from pg_constraint where conrelid='public.profiles'::regclass and conname='profiles_user_id_auth_fkey') then
    alter table public.profiles add constraint profiles_user_id_auth_fkey
      foreign key(user_id) references auth.users(id) on delete cascade;
  end if;
end $$;
alter table public.profiles add column if not exists username text;
alter table public.profiles add column if not exists username_normalized text generated always as (lower(username)) stored;
alter table public.profiles add column if not exists public_payout_visibility boolean not null default false;
alter table public.profiles add column if not exists created_at timestamptz not null default now();
alter table public.profiles add column if not exists updated_at timestamptz not null default now();
create table if not exists public.username_migration_log (
  user_id uuid primary key references auth.users(id) on delete cascade,
  old_username text,
  assigned_username text not null,
  reason text not null,
  changed_at timestamptz not null default now()
);

-- Repair invalid or case-colliding legacy names before creating the unique index.
do $$
declare p record; candidate text; suffix text; attempt integer;
begin
  for p in select user_id, username from public.profiles order by user_id loop
    candidate := btrim(coalesce(p.username, ''));
    if candidate !~ '^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$' or char_length(candidate) not between 3 and 20
      or exists(select 1 from public.profiles other where other.user_id<>p.user_id and lower(other.username)=lower(candidate)) then
      suffix := substr(replace(p.user_id::text, '-', ''), 1, 10);
      candidate := 'user_' || suffix; attempt := 0;
      while exists(select 1 from public.profiles other where other.user_id<>p.user_id and lower(other.username)=lower(candidate)) loop
        attempt := attempt + 1;
        candidate := 'user_' || substr(replace(p.user_id::text, '-', ''), 1, 8) || attempt::text;
      end loop;
      insert into public.username_migration_log(user_id,old_username,assigned_username,reason)
        values(p.user_id,p.username,candidate,case when coalesce(p.username,'')='' then 'missing_username' else 'invalid_or_duplicate_username' end)
        on conflict(user_id) do nothing;
      update public.profiles set username=candidate,updated_at=now() where user_id=p.user_id;
    end if;
  end loop;
end $$;
alter table public.profiles alter column username set not null;
do $$
begin
  if not exists(select 1 from pg_constraint where conrelid='public.profiles'::regclass and conname='profiles_username_format') then
    alter table public.profiles add constraint profiles_username_format check (
      char_length(username) between 3 and 20 and username ~ '^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$'
    );
  end if;
end $$;
create unique index if not exists profiles_username_normalized_unique on public.profiles(username_normalized);

-- Preserve account IDs and all linked financial/referral rows; only normalize missing/conflicting names.
do $$
declare u record; candidate text; suffix text; n integer;
begin
  for u in select id, raw_user_meta_data->>'username' as requested from auth.users order by created_at, id loop
    if exists(select 1 from public.profiles where user_id=u.id) then continue; end if;
    candidate := btrim(coalesce(u.requested, ''));
    if candidate !~ '^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$' or char_length(candidate) not between 3 and 20
      or exists(select 1 from public.profiles where username_normalized=lower(candidate)) then
      suffix := substr(replace(u.id::text, '-', ''), 1, 10);
      candidate := 'user_' || suffix;
      n := 0;
      while exists(select 1 from public.profiles where username_normalized=lower(candidate)) loop
        n := n + 1; candidate := 'user_' || suffix || n::text;
      end loop;
      insert into public.username_migration_log(user_id, old_username, assigned_username, reason)
      values (u.id, u.requested, candidate,
        case when coalesce(u.requested, '') = '' then 'missing_username' else 'invalid_or_duplicate_username' end)
      on conflict (user_id) do nothing;
    end if;
    insert into public.profiles(user_id, username) values (u.id, candidate) on conflict(user_id) do nothing;
  end loop;
end $$;

create or replace function public.create_profile_for_auth_user()
returns trigger language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare requested text; candidate text; suffix text; attempt integer := 0; has_legacy_id boolean;
begin
  select exists(select 1 from pg_attribute where attrelid='public.profiles'::regclass and attname='id' and not attisdropped)
    into has_legacy_id;
  requested := btrim(coalesce(new.raw_user_meta_data->>'username', ''));
  if requested !~ '^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$' or char_length(requested) not between 3 and 20
    or exists(select 1 from public.profiles where username_normalized=lower(requested)) then
    suffix := substr(replace(new.id::text, '-', ''), 1, 10);
    candidate := 'user_' || suffix;
    while exists(select 1 from public.profiles where username_normalized=lower(candidate)) loop
      attempt := attempt + 1;
      candidate := 'user_' || substr(replace(new.id::text, '-', ''), 1, 8) || attempt::text;
    end loop;
  else candidate := requested; end if;
  if has_legacy_id then
    execute 'insert into public.profiles(id,user_id,username) values ($1,$1,$2)'
      using new.id, candidate;
  else
    insert into public.profiles(user_id, username) values (new.id, candidate);
  end if;
  return new;
end $$;
drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile after insert on auth.users
for each row execute function public.create_profile_for_auth_user();

alter table public.profiles enable row level security;
alter table public.username_migration_log enable row level security;
revoke all on public.profiles, public.username_migration_log from anon, authenticated;
-- No direct table access: use authenticated, narrowly-scoped RPCs and server-side service access.

create or replace function public.set_profile_username(p_username text)
returns text language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare normalized text; display_name text;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  display_name := btrim(p_username);
  if char_length(display_name) not between 3 and 20 or display_name !~ '^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$' then
    raise exception 'Username format is invalid';
  end if;
  normalized := lower(display_name);
  update public.profiles set username=display_name, updated_at=now() where user_id=auth.uid();
  if not found then raise exception 'Profile not found'; end if;
  return display_name;
exception when unique_violation then raise exception 'Username is already taken';
end $$;
revoke all on function public.set_profile_username(text) from public, anon;
grant execute on function public.set_profile_username(text) to authenticated;

create or replace function public.set_public_payout_visibility(p_enabled boolean)
returns boolean language plpgsql security definer set search_path = public, auth, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  update public.profiles set public_payout_visibility=p_enabled, updated_at=now() where user_id=auth.uid();
  if not found then raise exception 'Profile not found'; end if;
  if p_enabled then
    insert into public.withdrawal_public_payout_events(withdrawal_id,user_id,net_usdc_base_units,transaction_signature,network,finalized_at,published_at)
    select w.id,w.user_id,w.net_usdc_base_units,w.verified_payout_signature,w.network_snapshot,w.completed_at,now()
      from public.withdrawals w where w.user_id=auth.uid() and w.status='completed'
        and w.completed_at is not null and w.verified_payout_signature is not null
    on conflict(withdrawal_id) do nothing;
    update public.withdrawal_public_payout_events set published_at=now()
      where user_id=auth.uid() and published_at is null;
  else
    update public.withdrawal_public_payout_events set published_at=null where user_id=auth.uid();
  end if;
  return p_enabled;
end $$;

revoke all on function public.set_public_payout_visibility(boolean) from public, anon;
grant execute on function public.set_public_payout_visibility(boolean) to authenticated;

create or replace function public.get_my_payout_visibility()
returns boolean language sql stable security definer set search_path = public, auth, pg_temp as $$
  select public_payout_visibility from public.profiles where user_id=auth.uid()
$$;
revoke all on function public.get_my_payout_visibility() from public, anon;
grant execute on function public.get_my_payout_visibility() to authenticated;

create or replace function public.check_username_availability(p_username text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare name text := btrim(coalesce(p_username,''));
begin
  if char_length(name) not between 3 and 20 or name !~ '^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$' then
    return jsonb_build_object('available',false,'valid',false);
  end if;
  return jsonb_build_object('available', not exists(select 1 from public.profiles where username_normalized=lower(name)), 'valid',true);
end $$;
revoke all on function public.check_username_availability(text) from public, anon, authenticated;
grant execute on function public.check_username_availability(text) to service_role;

create table if not exists public.username_availability_rate_limits (
  ip_hash text not null check (ip_hash ~ '^[0-9a-f]{64}$'),
  bucket_start timestamptz not null,
  request_count integer not null check(request_count between 1 and 21),
  primary key(ip_hash,bucket_start)
);
alter table public.username_availability_rate_limits enable row level security;
revoke all on public.username_availability_rate_limits from anon, authenticated;
create or replace function public.allow_username_availability_check(p_ip_hash text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare bucket timestamptz := date_trunc('minute', now()); result_count integer;
begin
  if p_ip_hash !~ '^[0-9a-f]{64}$' then return false; end if;
  insert into public.username_availability_rate_limits(ip_hash,bucket_start,request_count)
  values(p_ip_hash,bucket,1)
  on conflict(ip_hash,bucket_start) do update
    set request_count=public.username_availability_rate_limits.request_count+1
    where public.username_availability_rate_limits.request_count < 20
  returning request_count into result_count;
  return result_count is not null;
end $$;
revoke all on function public.allow_username_availability_check(text) from public, anon, authenticated;
grant execute on function public.allow_username_availability_check(text) to service_role;

create or replace view public.leaderboard_earning_events with (security_invoker=true) as
  select user_id, diamonds::bigint as amount, completed_at as earned_at from public.chat_reward_ledger
  union all
  select referrer_user_id,
    case when event_type='FRAUD_REVERSAL' then -diamonds else diamonds end,
    created_at
  from public.referral_reward_ledger
  where event_type in ('REFERRAL_COMMISSION','FRAUD_REVERSAL');
revoke all on public.leaderboard_earning_events from anon, authenticated;

create or replace function public.mask_public_username(p_username text)
returns text language plpgsql immutable strict set search_path = pg_catalog as $$
declare l integer := char_length(p_username);
begin
  if l <= 2 then return repeat('*', l); end if;
  if l <= 5 then return left(p_username,1) || '***'; end if;
  return left(p_username,2) || '***' || right(p_username,2);
end $$;
revoke all on function public.mask_public_username(text) from public, anon, authenticated;

create or replace function public.get_public_leaderboard(p_period text default 'all_time', p_limit integer default 25, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare start_at timestamptz; end_at timestamptz; result jsonb;
begin
  if p_period not in ('all_time','daily','weekly','monthly') then raise exception 'Invalid period'; end if;
  if p_limit not between 1 and 100 or p_offset not between 0 and 10000 then raise exception 'Invalid pagination'; end if;
  if p_period='daily' then start_at := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  elsif p_period='weekly' then start_at := date_trunc('week', now() at time zone 'UTC') at time zone 'UTC';
  elsif p_period='monthly' then start_at := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'; end if;
  if p_period <> 'all_time' then end_at := now(); end if;
  with totals as (
    select user_id, greatest(0,sum(amount))::bigint as total
    from public.leaderboard_earning_events
    where (start_at is null or earned_at >= start_at) and (end_at is null or earned_at < end_at)
    group by user_id having sum(amount)>0
  ), ranked as (
    select row_number() over(order by total desc, user_id asc)::bigint as rank, user_id, total from totals
  ) select coalesce(jsonb_agg(jsonb_build_object('rank',rank,'username',public.mask_public_username(profile.username),'diamonds',total)
       order by rank),'[]'::jsonb) into result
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
    select user_id, greatest(0,sum(amount))::bigint as total from public.leaderboard_earning_events group by user_id having sum(amount)>0
  ), ranked as (select row_number() over(order by total desc,user_id asc)::bigint as rank,user_id,total from totals)
  select jsonb_build_object('rank',r.rank,'username',p.username,'lifetimeDiamonds',r.total)
    into result from ranked r join public.profiles p using(user_id) where r.user_id=auth.uid();
  return coalesce(result,jsonb_build_object('rank',null,'username',(select username from public.profiles where user_id=auth.uid()),'lifetimeDiamonds',0));
end $$;
revoke all on function public.get_my_leaderboard() from public, anon;
grant execute on function public.get_my_leaderboard() to authenticated;

create table if not exists public.withdrawal_public_payout_events (
  id uuid primary key default gen_random_uuid(),
  withdrawal_id uuid not null unique references public.withdrawals(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  net_usdc_base_units bigint not null check(net_usdc_base_units > 0),
  transaction_signature text not null check(transaction_signature ~ '^[1-9A-HJ-NP-Za-km-z]{64,90}$'),
  network text not null check(network='mainnet-beta'),
  finalized_at timestamptz not null,
  published_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists withdrawal_public_payouts_published on public.withdrawal_public_payout_events(published_at desc) where published_at is not null;
alter table public.withdrawal_public_payout_events enable row level security;
revoke all on public.withdrawal_public_payout_events from anon, authenticated;

create or replace function public.capture_completed_public_payout()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status='completed' and old.status is distinct from 'completed' then
    insert into public.withdrawal_public_payout_events(withdrawal_id,user_id,net_usdc_base_units,transaction_signature,network,finalized_at,published_at)
    select new.id,new.user_id,new.net_usdc_base_units,new.verified_payout_signature,new.network_snapshot,new.completed_at,
      case when p.public_payout_visibility then now() else null end
    from public.profiles p where p.user_id=new.user_id
    on conflict(withdrawal_id) do nothing;
  end if;
  return new;
end $$;
drop trigger if exists withdrawal_completed_public_event on public.withdrawals;
create trigger withdrawal_completed_public_event after update of status on public.withdrawals
for each row execute function public.capture_completed_public_payout();

create or replace function public.get_public_payout_feed(p_limit integer default 20)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare result jsonb;
begin
  if p_limit not between 1 and 100 then raise exception 'Invalid limit'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('username',public.mask_public_username(p.username),
      'amountUsdc',to_char(e.net_usdc_base_units::numeric / 1000000,'FM999999999990.00'),
      'signature',e.transaction_signature,'completedAt',e.finalized_at) order by e.finalized_at desc),'[]'::jsonb)
    into result from (select * from public.withdrawal_public_payout_events where published_at is not null order by finalized_at desc limit p_limit) e
    join public.profiles p on p.user_id=e.user_id and p.public_payout_visibility;
  return result;
end $$;
revoke all on function public.get_public_payout_feed(integer) from public, anon, authenticated;
grant execute on function public.get_public_payout_feed(integer) to service_role;

-- Remove the obsolete global three-plan cap while retaining the per-user lock and per-plan unique index.
create or replace function public.enforce_active_subscription_limit()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status <> 'active' then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
  update public.user_subscriptions set status='expired', updated_at=now()
    where user_id=new.user_id and plan_id=new.plan_id and status='active'
      and expires_at <= now() and id <> new.id;
  if exists(select 1 from public.user_subscriptions where user_id=new.user_id and plan_id=new.plan_id
    and status='active' and expires_at>now() and id<>new.id) then
    raise exception 'An active subscription for this plan already exists';
  end if;
  return new;
end $$;
