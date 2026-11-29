begin;

alter table careers_private.available_refresh add column automated boolean not null default false;
create table careers_private.inventory_daily_run(
  singleton boolean primary key default true check (singleton),
  day date not null
);
create table careers_private.inventory_health(
  provider text primary key check (provider in ('jooble','himalayas')),
  last_attempt timestamptz not null,
  lease_token uuid not null,
  last_success timestamptz,
  finished timestamptz,
  published integer not null default 0,
  error text
);
alter table careers_private.inventory_daily_run enable row level security;
alter table careers_private.inventory_health enable row level security;
revoke all on careers_private.inventory_daily_run,careers_private.inventory_health from public,anon,authenticated,service_role;

create function public.careers_daily_inventory_claim()
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  cfg careers_private.settings;
  utc_day date:=(clock_timestamp() at time zone 'UTC')::date;
  token uuid;
  providers text[];
begin
  perform pg_advisory_xact_lock(hashtextextended('careers:daily-inventory',0));
  select * into strict cfg from careers_private.settings where id;
  if cfg.state<>'live' or not cfg.available_jobs_enabled then return jsonb_build_object('skipped','disabled'); end if;
  providers:=array_remove(array[case when cfg.jooble_enabled then 'jooble' end,
    case when cfg.himalayas_enabled then 'himalayas' end],null);
  if cardinality(providers)=0 then return jsonb_build_object('skipped','providers_disabled'); end if;
  if exists(select 1 from careers_private.inventory_daily_run where singleton and day>=utc_day) then
    return jsonb_build_object('skipped','already_attempted');
  end if;
  insert into careers_private.available_refresh(id,lease,until_at,automated)
  values(true,gen_random_uuid(),clock_timestamp()+interval '60 seconds',true)
  on conflict(id) do update set lease=excluded.lease,until_at=excluded.until_at,automated=true
  where careers_private.available_refresh.until_at<=clock_timestamp()
  returning lease into token;
  if token is null then return jsonb_build_object('skipped','manual_refresh_active'); end if;
  insert into careers_private.inventory_daily_run(singleton,day) values(true,utc_day)
    on conflict(singleton) do update set day=excluded.day;
  insert into careers_private.inventory_health(provider,last_attempt,lease_token,finished,published,error)
    select provider,clock_timestamp(),token,null,0,null from unnest(providers) as enabled(provider)
    on conflict(provider) do update set last_attempt=excluded.last_attempt,lease_token=excluded.lease_token,finished=null,published=0,error=null;
  return jsonb_build_object('lease',token,'day',utc_day,'timeout',cfg.request_timeout_ms,'providers',providers);
end $$;

create function public.careers_daily_inventory_result(p_lease uuid,p_provider text default null,p_error text default null,p_count integer default 0)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform 1 from careers_private.available_refresh where id and automated and lease=p_lease and until_at>clock_timestamp() for update;
  if not found then raise exception 'CAREERS_REFRESH_BUSY'; end if;
  if p_provider is null then
    update careers_private.available_refresh set lease=gen_random_uuid(),until_at=clock_timestamp(),automated=false where id;
  else
    update careers_private.inventory_health set finished=clock_timestamp(),published=p_count,
      last_success=case when p_error is null or p_count>0 then clock_timestamp() else last_success end,error=p_error
      where provider=p_provider and lease_token=p_lease;
  end if;
end $$;

create function public.careers_inventory_health(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare output jsonb;
begin
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then
    raise exception 'CAREERS_FORBIDDEN';
  end if;
  with counts as (
    select p.provider,
      count(*) filter(where i.visible_until>now() and not careers_private.listing_closed(j.job)) as valid,
      count(*) filter(where i.visible_until>now() and not careers_private.listing_closed(j.job) and j.job->>'arrangement'='remote') as remote,
      count(*) filter(where i.visible_until<=now() or careers_private.listing_closed(j.job)) as expired
    from (values ('jooble'),('himalayas')) p(provider)
    join careers_private.jobs j on j.job->>'provider'=p.provider
    join careers_private.available_inventory i using(fingerprint)
    group by p.provider
  )
  select jsonb_agg(jsonb_build_object('provider',p.provider,'valid',coalesce(c.valid,0),
    'remote',coalesce(c.remote,0),'local',coalesce(c.valid-c.remote,0),'expired',coalesce(c.expired,0),
    'lastAttempt',h.last_attempt,'lastSuccess',h.last_success,'error',h.error,
    'status',case when h.last_attempt is null then 'idle'
      when h.finished is not null then case when h.error is null then 'finished' when h.published>0 then 'partial' else 'failed' end
      when exists(select 1 from careers_private.available_refresh where id and lease=h.lease_token and until_at>now()) then 'running' else 'interrupted' end)
    order by p.provider)
  into output from (values ('jooble'),('himalayas')) p(provider)
  left join counts c using(provider) left join careers_private.inventory_health h using(provider);
  return output;
end $$;

create or replace function public.careers_available_refresh(
  p_actor uuid,p_provider text,p_country text,p_term text,p_reason text,
  p_lease uuid default null,p_jobs jsonb default null,p_error text default null,p_rejected integer default 0
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  s careers_private.settings; token uuid; item jsonb; fp text;
  added integer:=0; duplicates integer:=0; expired integer:=0; rejected integer:=p_rejected; published_count integer:=0; changed integer;
  expiry timestamptz; audit jsonb;
begin
  if p_actor is null then
    if p_lease is null or not exists(
      select 1 from careers_private.available_refresh where id and automated and lease=p_lease
    ) then raise exception 'CAREERS_FORBIDDEN'; end if;
  elsif not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then
    raise exception 'CAREERS_FORBIDDEN';
  end if;
  if p_provider not in ('jooble','himalayas') or p_country !~ '^[A-Z]{2}$' or
    (p_provider='jooble' and p_country<>'NG') or length(btrim(p_term)) not between 1 and 100
    or length(btrim(p_reason)) not between 8 and 250 then raise exception 'CAREERS_INVALID_PAGE'; end if;
  select * into strict s from careers_private.settings where id=true;
  if p_lease is null then
    if not (case p_provider when 'jooble' then s.jooble_enabled else s.himalayas_enabled end)
      then raise exception 'CAREERS_PROVIDER_DISABLED'; end if;
    insert into careers_private.available_refresh(id,lease,until_at,automated)
    values(true,gen_random_uuid(),clock_timestamp()+interval '45 seconds',false)
    on conflict(id) do update set lease=excluded.lease,until_at=excluded.until_at,automated=false
    where careers_private.available_refresh.until_at<=clock_timestamp()
    returning lease into token;
    if token is null then raise exception 'CAREERS_REFRESH_BUSY'; end if;
    insert into careers_private.inventory_health(provider,last_attempt,lease_token,finished,published,error)
      values(p_provider,clock_timestamp(),token,null,0,null)
      on conflict(provider) do update set last_attempt=excluded.last_attempt,lease_token=excluded.lease_token,finished=null,published=0,error=null;
    insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,reason,new_values)
      values(p_actor,'super_admin','careers_inventory_refresh_started','careers',p_reason,
        jsonb_build_object('provider',p_provider,'country',p_country,'term',p_term));
    return jsonb_build_object('lease',token,'timeout',s.request_timeout_ms);
  end if;
  perform 1 from careers_private.available_refresh where id=true and lease=p_lease and until_at>clock_timestamp() and automated=(p_actor is null) for update;
  if not found then raise exception 'CAREERS_REFRESH_BUSY'; end if;
  if p_actor is null and (s.state<>'live' or not s.available_jobs_enabled or
    not (case p_provider when 'jooble' then s.jooble_enabled else s.himalayas_enabled end)) then
    raise exception 'CAREERS_PROVIDER_DISABLED';
  end if;
  if p_error is null then
    perform pg_advisory_xact_lock(hashtextextended('careers:shared-jobs',0));
    for item in select value from jsonb_array_elements(p_jobs) limit 250 loop
      if item->'job'->>'provider' is distinct from p_provider
        or coalesce(item->>'fingerprint','') !~ '^[a-f0-9]{64}$'
        or coalesce(item->'job'->>'url','') !~ '^https://[^/@?#[:space:]]+([/?#]|$)'
        or item->'job'->>'id' is null then
        rejected:=rejected+1;
        continue;
      end if;
      select fingerprint into fp from careers_private.jobs where fingerprint=item->>'fingerprint'
        or (job ? 'provider' and job ? 'id' and job->>'provider'=p_provider and job->>'id'=item->'job'->>'id')
        order by (fingerprint=item->>'fingerprint') desc limit 1;
      if careers_private.listing_closed(item->'job') then
        expired:=expired+1;
        if fp is not null then
          update careers_private.jobs set job=job||jsonb_build_object('unavailable',true)
            where fingerprint=fp and job->>'provider'=p_provider;
        end if;
        continue;
      end if;
      if fp is null then
        fp:=item->>'fingerprint';
        insert into careers_private.jobs(fingerprint,job) values(fp,item->'job');
        added:=added+1;
      else
        duplicates:=duplicates+1;
        -- Keep the canonical source and application URL when providers overlap.
        update careers_private.jobs set job=item->'job' where fingerprint=fp and job->>'provider'=p_provider;
      end if;
      expiry:=coalesce((item->'job'->>'expiresAt')::timestamptz,
        clock_timestamp()+case when p_provider='jooble' then interval '26 hours' else interval '24 hours' end);
      insert into careers_private.available_inventory(fingerprint,visible_until)
        select fp,expiry from careers_private.jobs where fingerprint=fp and job->>'provider'=p_provider
        on conflict(fingerprint) do update set visible_until=excluded.visible_until;
      get diagnostics changed=row_count;
      published_count:=published_count+changed;
    end loop;
  end if;
  audit:=jsonb_build_object('provider',p_provider,'country',p_country,'term',p_term,'new',added,
    'duplicates',duplicates,'expired',expired,'rejected',rejected,'published',published_count,'error',p_error);
  if p_actor is not null then
    update careers_private.available_refresh set lease=gen_random_uuid(),until_at=clock_timestamp()+interval '15 seconds'
      where id=true and lease=p_lease;
    update careers_private.inventory_health set finished=clock_timestamp(),published=published_count,
      last_success=case when p_error is null then clock_timestamp() else last_success end,error=p_error where provider=p_provider and lease_token=p_lease;
    insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,reason,new_values)
      values(p_actor,'super_admin','careers_inventory_refresh_finished','careers',p_reason,audit);
  end if;
  return audit;
end $$;


revoke all on function public.careers_daily_inventory_claim(),public.careers_daily_inventory_result(uuid,text,text,integer),
  public.careers_inventory_health(uuid) from public,anon,authenticated;
grant execute on function public.careers_daily_inventory_claim(),public.careers_daily_inventory_result(uuid,text,text,integer),
  public.careers_inventory_health(uuid) to service_role;
notify pgrst,'reload schema';
commit;
