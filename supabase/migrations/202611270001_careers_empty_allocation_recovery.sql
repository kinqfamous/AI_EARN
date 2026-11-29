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
    perform pg_advisory_xact_lock(hashtextextended('careers:shared-jobs',0));
    with inventory_candidates as materialized (
      -- Bound database work through the existing expiry index; randomize this
      -- small candidate set by user and UTC day instead of sorting the full pool.
      select j.fingerprint,j.first_discovered_at,i.visible_until,j.job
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
      select fingerprint,visible_until,
        row_number() over(order by (first_discovered_at is not null),
          hashtextextended(p_user::text||':'||today::text||':'||fingerprint,0),fingerprint) as rank
      from inventory_candidates
    ), new_discoveries as (
      insert into careers_private.discoveries(user_id,fingerprint,source,score,explanations)
      select p_user,fingerprint,'available',0,'[]'::jsonb
      from randomized where rank<=greatest(0,least(50,daily_allowance-used))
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

-- Scan results may seed the shared feed independently of personal ranking and
-- Diamond settlement. Only Himalayas results are authorized for this path.

create function public.careers_stock_himalayas(p_jobs jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare
  item jsonb;
  listing jsonb;
  fp text;
  expiry timestamptz;
  published integer:=0;
  changed integer;
begin
  if not exists(select 1 from careers_private.settings where id=true and available_jobs_enabled and himalayas_enabled) then
    return 0;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('careers:shared-jobs',0));
  for item in select value from jsonb_array_elements(p_jobs) limit 250 loop
    listing:=item->'job';
    if listing->>'provider' is distinct from 'himalayas'
      or coalesce(item->>'fingerprint','') !~ '^[a-f0-9]{64}$'
      or coalesce(listing->>'url','') !~ '^https://(www[.])?himalayas[.]app/'
      or coalesce(listing->>'id','')='' or coalesce(listing->>'title','')=''
      or coalesce(listing->>'company','')='' then
      continue;
    end if;
    select fingerprint into fp from careers_private.jobs
      where fingerprint=item->>'fingerprint' or
        (job ? 'provider' and job ? 'id' and job->>'provider'='himalayas' and job->>'id'=listing->>'id')
      order by (fingerprint=item->>'fingerprint') desc limit 1;
    if careers_private.listing_closed(listing) then
      update careers_private.jobs set job=job||jsonb_build_object('unavailable',true)
        where fingerprint=fp and job->>'provider'='himalayas';
      continue;
    end if;
    expiry:=coalesce((listing->>'expiresAt')::timestamptz,clock_timestamp()+interval '24 hours');
    if fp is null then
      fp:=item->>'fingerprint';
      insert into careers_private.jobs(fingerprint,job) values(fp,listing);
    else
      update careers_private.jobs set job=listing
        where fingerprint=fp and job->>'provider'='himalayas' and job is distinct from listing;
    end if;
    insert into careers_private.available_inventory(fingerprint,visible_until)
      select fp,expiry from careers_private.jobs where fingerprint=fp and job->>'provider'='himalayas'
      on conflict(fingerprint) do update set visible_until=excluded.visible_until
      where available_inventory.visible_until is distinct from excluded.visible_until;
    get diagnostics changed=row_count;
    published:=published+changed;
  end loop;
  return published;
end $$;

revoke all on function public.careers_stock_himalayas(jsonb) from public,anon,authenticated;
grant execute on function public.careers_stock_himalayas(jsonb) to service_role;
notify pgrst,'reload schema';

commit;
