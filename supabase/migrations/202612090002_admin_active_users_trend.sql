-- Aggregate successful authenticated chat activity for the Operations Center.
-- daily_chat_usage is written by the completed-chat settlement function.
begin;

create index if not exists daily_chat_usage_utc_date_user_idx
  on public.daily_chat_usage (utc_date, user_id)
  where completed_chats > 0;

create or replace function public.admin_active_users_trend(p_period text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_today date := (now() at time zone 'UTC')::date;
  v_period text := lower(coalesce(p_period, ''));
  v_interval interval;
  v_start date;
  v_end date;
  v_result jsonb;
begin
  if coalesce(auth.jwt()->>'role', '') <> 'service_role' then
    raise exception 'Service role required';
  end if;
  if v_period not in ('daily', 'weekly', 'monthly', 'all_time') then
    raise exception 'Invalid activity period';
  end if;

  v_interval := case v_period
    when 'daily' then interval '1 day'
    when 'weekly' then interval '1 week'
    else interval '1 month'
  end;

  select min(utc_date) into v_start
  from public.daily_chat_usage
  where completed_chats > 0;

  if v_start is null then
    return jsonb_build_object('period', v_period, 'interval', case when v_period = 'all_time' then 'monthly' else v_period end, 'data', '[]'::jsonb);
  end if;

  if v_period = 'daily' then
    v_start := greatest(v_start, v_today - 29);
    v_start := date_trunc('day', v_start::timestamp)::date;
    v_end := v_today + 1;
  elsif v_period = 'weekly' then
    v_start := greatest(date_trunc('week', v_start::timestamp)::date, date_trunc('week', (v_today - 357)::timestamp)::date);
    v_end := date_trunc('week', v_today::timestamp)::date + 7;
  elsif v_period = 'monthly' then
    v_start := greatest(date_trunc('month', v_start::timestamp)::date, date_trunc('month', (v_today - interval '35 months'))::date);
    v_end := (date_trunc('month', v_today::timestamp) + interval '1 month')::date;
  else
    v_start := date_trunc('month', v_start::timestamp)::date;
    v_end := (date_trunc('month', v_today::timestamp) + interval '1 month')::date;
  end if;

  with buckets as (
    select generate_series(v_start::timestamp, (v_end - 1)::timestamp, v_interval)::date as bucket_start
  ), activity as (
    select case v_period
      when 'daily' then utc_date
      when 'weekly' then date_trunc('week', utc_date::timestamp)::date
      else date_trunc('month', utc_date::timestamp)::date
    end as bucket_start, count(distinct user_id)::integer as active_users
    from public.daily_chat_usage
    where completed_chats > 0 and utc_date >= v_start and utc_date < v_end
    group by 1
  )
  select jsonb_build_object(
    'period', v_period,
    'interval', case when v_period = 'all_time' then 'monthly' else v_period end,
    'data', coalesce(jsonb_agg(jsonb_build_object(
      'periodStart', to_char(b.bucket_start, 'YYYY-MM-DD'),
      'activeUsers', coalesce(a.active_users, 0)
    ) order by b.bucket_start), '[]'::jsonb)
  ) into v_result
  from buckets b left join activity a using (bucket_start);
  return v_result;
end;
$$;

revoke all on function public.admin_active_users_trend(text) from public, anon, authenticated;
grant execute on function public.admin_active_users_trend(text) to service_role;
commit;
