begin;

create or replace function public.careers_available_jobs(
  p_user uuid,p_testing boolean,p_allocate boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  s careers_private.settings;
  today date;
  membership integer;
  requested_allowance integer;
  requested_tier text;
  daily_allowance integer;
  daily_tier text;
  used integer;
  rows jsonb;
  fresh_selection boolean;
  selected_fingerprints text[];
  includes_first_discovery boolean;
  holds_discovery_lock boolean := false;
begin
  -- Share the paid scan commit lock, including across devices and UTC boundaries.
  perform pg_advisory_xact_lock(hashtextextended('careers:'||p_user,0));
  s:=careers_private.guard(p_user,p_testing);
  if not s.available_jobs_enabled then return jsonb_build_object('enabled',false); end if;
  if not p_allocate then raise exception 'CAREERS_INVALID_PAGE'; end if;

  today:=(clock_timestamp() at time zone 'UTC')::date;
  delete from careers_private.available_selections where user_id=p_user and day<>today;
  membership:=careers_private.tier(p_user);
  requested_allowance:=case when membership>1 then s.available_paid_limit else s.available_free_limit end;
  requested_tier:=(array['Free','Starter','Basic','Pro','Business','Elite'])[membership];

  select allowance,tier into daily_allowance,daily_tier
    from careers_private.available_selections where user_id=p_user and day=today;
  fresh_selection:=not found;
  if fresh_selection then
    insert into careers_private.available_selections(user_id,day,tier,allowance)
      values(p_user,today,requested_tier,requested_allowance);
    daily_allowance:=requested_allowance;
    daily_tier:=requested_tier;
  end if;

  select count(*) into used from careers_private.available_allocations
    where user_id=p_user and day=today;

  -- An empty first visit snapshots the allowance but consumes no slots.
  -- Once jobs have been allocated, preserve that selection for the UTC day.
  if used=0 and daily_allowance>0 then
    -- Inventory writers and paid scan commits still take the exclusive lock.
    perform pg_advisory_xact_lock_shared(hashtextextended('careers:shared-jobs',0));
    loop
      with inventory_candidates as materialized (
          -- Bound database work through the existing expiry index; randomize this
          -- small candidate set by user and UTC day instead of sorting the full pool.
          select j.fingerprint,j.first_discovered_at
          from careers_private.available_inventory i
          join careers_private.jobs j using(fingerprint)
          where i.visible_until>clock_timestamp()
            and not careers_private.listing_closed(j.job)
            and j.job->>'url' ~ '^https://[^/@?#[:space:]]+([/?#]|$)'
            and case j.job->>'provider' when 'jooble' then s.jooble_enabled when 'himalayas' then s.himalayas_enabled else false end
            and not exists(select 1 from careers_private.discoveries d where d.user_id=p_user and d.fingerprint=j.fingerprint)
          order by i.visible_until asc,i.fingerprint asc
          limit 500
        ), randomized as (
          select fingerprint,first_discovered_at,
            row_number() over(order by (first_discovered_at is not null),
              hashtextextended(p_user::text||':'||today::text||':'||fingerprint,0),fingerprint) as rank
          from inventory_candidates
        )
      select array_agg(fingerprint order by rank), coalesce(bool_or(first_discovered_at is null),false)
        into selected_fingerprints,includes_first_discovery
        from randomized where rank<=greatest(0,least(50,daily_allowance-used));
      exit when not includes_first_discovery or holds_discovery_lock;

      -- Only first discoveries write shared job rows. Re-rank after waiting
      -- so a concurrent allocation cannot change the global unseen preference.
      perform pg_advisory_xact_lock(hashtextextended('careers:available-first-discovery',0));
      holds_discovery_lock:=true;
    end loop;

    with new_discoveries as (
      insert into careers_private.discoveries(user_id,fingerprint,source,score,explanations)
      select p_user,fingerprint,'available',0,'[]'::jsonb
        from unnest(selected_fingerprints) as selected(fingerprint)
      returning fingerprint
    )
    insert into careers_private.available_allocations(user_id,day,fingerprint)
      select p_user,today,fingerprint from new_discoveries
      on conflict(user_id,day,fingerprint) do nothing;
  end if;

  select count(*) into used from careers_private.available_allocations
    where user_id=p_user and day=today;
  select coalesce(jsonb_agg(feed.item order by feed.fingerprint),'[]'::jsonb) into rows
  from (
    select a.fingerprint,jsonb_build_object(
      'fingerprint',j.fingerprint,
      'job',j.job||jsonb_build_object('availableUntil',i.visible_until),
      'status',d.status,'notes',d.notes,'source','available'
    ) as item
    from careers_private.available_allocations a
    join careers_private.discoveries d using(user_id,fingerprint)
    join careers_private.available_inventory i using(fingerprint)
    join careers_private.jobs j using(fingerprint)
    where a.user_id=p_user and a.day=today and i.visible_until>clock_timestamp()
      and not careers_private.listing_closed(j.job)
      and j.job->>'url' ~ '^https://[^/@?#[:space:]]+([/?#]|$)'
      and case j.job->>'provider' when 'jooble' then s.jooble_enabled when 'himalayas' then s.himalayas_enabled else false end
    order by a.fingerprint
    limit daily_allowance
  ) feed;

  return jsonb_build_object(
    'enabled',true,'tier',daily_tier,'allowance',daily_allowance,
    'paidAllowance',s.available_paid_limit,'used',least(used,daily_allowance),
    'remaining',greatest(0,daily_allowance-used),'jobs',rows
  );
end $$;

commit;
