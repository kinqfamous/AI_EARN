create table if not exists public.user_daily_activity (
  user_id uuid not null references auth.users(id) on delete cascade,
  utc_date date not null,
  first_seen_at timestamptz not null,
  primary key (user_id, utc_date)
);

create index if not exists user_daily_activity_utc_date_idx
  on public.user_daily_activity (utc_date, user_id);

create table if not exists public.user_presence (
  user_id uuid primary key references auth.users(id) on delete cascade,
  last_seen_at timestamptz not null
);

create index if not exists user_presence_last_seen_idx
  on public.user_presence (last_seen_at);

alter table public.user_daily_activity enable row level security;
alter table public.user_presence enable row level security;
revoke all on public.user_daily_activity, public.user_presence from public, anon, authenticated;
grant all on public.user_daily_activity, public.user_presence to service_role;

create or replace function public.record_authenticated_user_activity(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_utc_date date := (v_now at time zone 'UTC')::date;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise exception 'Service role required';
  end if;
  if p_user_id is null then raise exception 'User ID required'; end if;

  insert into public.user_daily_activity (user_id, utc_date, first_seen_at)
  values (p_user_id, v_utc_date, v_now)
  on conflict (user_id, utc_date) do nothing;

  -- A user can have many active tabs or devices, but they share one presence
  -- row. Database time and this conditional update cap writes to at most one
  -- per user every 40 seconds, even if several clients send heartbeats.
  insert into public.user_presence (user_id, last_seen_at)
  values (p_user_id, v_now)
  on conflict (user_id) do update
    set last_seen_at = excluded.last_seen_at
    where public.user_presence.last_seen_at <= v_now - interval '40 seconds';
end;
$$;

revoke all on function public.record_authenticated_user_activity(uuid) from public, anon, authenticated;
grant execute on function public.record_authenticated_user_activity(uuid) to service_role;

create or replace function public.admin_user_activity_metrics()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_utc_date date := (v_now at time zone 'UTC')::date;
  v_result jsonb;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise exception 'Service role required';
  end if;

  -- Presence is considered expired after two minutes and old rows are pruned
  -- opportunistically as admins refresh the metrics. Keep DAU for 400 days.
  delete from public.user_presence where last_seen_at < v_now - interval '1 day';
  delete from public.user_daily_activity where utc_date < v_utc_date - 400;

  with dau as (
    select distinct user_id
    from public.user_daily_activity
    where utc_date = v_utc_date
  ), online as (
    select distinct user_id
    from public.user_presence
    where last_seen_at >= v_now - interval '2 minutes'
  )
  select jsonb_build_object(
    'dailyActiveUsers', (select count(*) from dau),
    'onlineUsers', (select count(*) from online),
    'freeUsersActiveToday', (
      select count(*) from dau d
      where not exists (
        select 1 from public.user_subscriptions s
        where s.user_id = d.user_id and s.status = 'active'
          and s.activated_at <= v_now and s.expires_at > v_now
      )
    ),
    'paidUsersActiveToday', (
      select count(*) from dau d
      where exists (
        select 1 from public.user_subscriptions s
        where s.user_id = d.user_id and s.status = 'active'
          and s.activated_at <= v_now and s.expires_at > v_now
      )
    )
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.admin_user_activity_metrics() from public, anon, authenticated;
grant execute on function public.admin_user_activity_metrics() to service_role;
