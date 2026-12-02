-- Admin-only activity directory backed by real authenticated activity records.
-- The service-role RPC checks the actor again so this data cannot be read by
-- ordinary authenticated clients, even if grants are changed accidentally.
create or replace function public.admin_active_users(
  p_actor_id uuid, p_query text default '', p_period text default 'all',
  p_status text default 'all', p_limit integer default 25, p_offset integer default 0
) returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, public, auth as $$
declare
  v_now timestamptz := clock_timestamp();
  v_today date := (clock_timestamp() at time zone 'UTC')::date;
  v_query text := left(btrim(coalesce(p_query,'')),100);
  v_rows jsonb; v_total bigint; v_stats jsonb;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if not exists(select 1 from public.admin_staff_roles r where r.user_id=p_actor_id and r.role in ('super_admin','moderator'))
    or public.admin_user_is_restricted(p_actor_id) then raise exception 'Administrator required'; end if;
  if p_period not in ('all','today','7d','30d') or p_status not in ('all','online','recently_active','active_today','inactive','never_active') then raise exception 'Invalid filter'; end if;
  p_limit := greatest(1,least(coalesce(p_limit,25),100));
  p_offset := greatest(0,least(coalesce(p_offset,0),1000000));

  select jsonb_build_object(
    'activeToday',(select count(distinct user_id) from public.user_daily_activity where utc_date=v_today),
    'active7Days',(select count(distinct user_id) from public.user_daily_activity where utc_date between v_today-6 and v_today),
    'active30Days',(select count(distinct user_id) from public.user_daily_activity where utc_date between v_today-29 and v_today),
    'registeredUsers',(select count(*) from auth.users)
  ) into v_stats;

  with people as (
    select u.id,coalesce(p.username,'No username') username,pr.last_seen_at,
      case when pr.last_seen_at is null then 'never_active'
        when pr.last_seen_at >= v_now-interval '5 minutes' then 'online'
        when pr.last_seen_at >= v_now-interval '30 minutes' then 'recently_active'
        when (pr.last_seen_at at time zone 'UTC')::date=v_today then 'active_today'
        else 'inactive' end activity_status
    from auth.users u left join public.profiles p on p.user_id=u.id
      left join public.user_presence pr on pr.user_id=u.id
  ), filtered as (
    select * from people x where
      (v_query='' or x.username ilike '%'||v_query||'%' or x.id::text=v_query)
      and (p_status='all' or x.activity_status=p_status)
      and (p_period='all' or (p_period='today' and x.last_seen_at >= (v_today::timestamp at time zone 'UTC'))
        or (p_period='7d' and x.last_seen_at >= ((v_today-6)::timestamp at time zone 'UTC'))
        or (p_period='30d' and x.last_seen_at >= ((v_today-29)::timestamp at time zone 'UTC')))
  ) select count(*) into v_total from filtered;

  with people as (
    select u.id,coalesce(p.username,'No username') username,pr.last_seen_at,
      case when pr.last_seen_at is null then 'never_active'
        when pr.last_seen_at >= v_now-interval '5 minutes' then 'online'
        when pr.last_seen_at >= v_now-interval '30 minutes' then 'recently_active'
        when (pr.last_seen_at at time zone 'UTC')::date=v_today then 'active_today'
        else 'inactive' end activity_status
    from auth.users u left join public.profiles p on p.user_id=u.id
      left join public.user_presence pr on pr.user_id=u.id
  ), filtered as (
    select * from people x where
      (v_query='' or x.username ilike '%'||v_query||'%' or x.id::text=v_query)
      and (p_status='all' or x.activity_status=p_status)
      and (p_period='all' or (p_period='today' and x.last_seen_at >= (v_today::timestamp at time zone 'UTC'))
        or (p_period='7d' and x.last_seen_at >= ((v_today-6)::timestamp at time zone 'UTC'))
        or (p_period='30d' and x.last_seen_at >= ((v_today-29)::timestamp at time zone 'UTC')))
  ) select coalesce(jsonb_agg(jsonb_build_object('id',id,'username',username,'lastSeenAt',last_seen_at,'status',activity_status)
      order by last_seen_at desc nulls last,id) ,'[]'::jsonb)
    into v_rows from (select * from filtered order by last_seen_at desc nulls last,id limit p_limit offset p_offset) page;
  return jsonb_build_object('stats',v_stats,'items',v_rows,'total',v_total,'pageSize',p_limit,'offset',p_offset,'hasMore',p_offset+p_limit<v_total,'asOf',v_now);
end $$;
revoke all on function public.admin_active_users(uuid,text,text,text,integer,integer) from public,anon,authenticated;
grant execute on function public.admin_active_users(uuid,text,text,text,integer,integer) to service_role;

-- Heartbeats remain driven by visible, recently engaged authenticated clients;
-- database time caps presence writes to one update per user every five minutes.
create or replace function public.record_authenticated_user_activity(p_user_id uuid)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare v_now timestamptz:=clock_timestamp(); v_utc_date date:=(v_now at time zone 'UTC')::date;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null then raise exception 'User ID required'; end if;
  insert into public.user_daily_activity(user_id,utc_date,first_seen_at) values(p_user_id,v_utc_date,v_now)
    on conflict(user_id,utc_date) do nothing;
  insert into public.user_presence(user_id,last_seen_at) values(p_user_id,v_now)
    on conflict(user_id) do update set last_seen_at=excluded.last_seen_at
    where public.user_presence.last_seen_at <= v_now-interval '5 minutes';
end $$;
revoke all on function public.record_authenticated_user_activity(uuid) from public,anon,authenticated;
grant execute on function public.record_authenticated_user_activity(uuid) to service_role;
