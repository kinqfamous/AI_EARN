-- Keep provider listings without an explicit expiry visible through one daily
-- feed window. Provider-supplied expiries and closed flags still take priority.
-- This only affects newly refreshed/published inventory; it does not resurrect
-- entries that have already expired.

create or replace function public.careers_available_refresh(
  p_actor uuid,p_provider text,p_country text,p_term text,p_reason text,
  p_lease uuid default null,p_jobs jsonb default null,p_error text default null,p_rejected integer default 0
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  s careers_private.settings; token uuid; item jsonb; fp text;
  added integer:=0; duplicates integer:=0; expired integer:=0; rejected integer:=p_rejected;
  expiry timestamptz; audit jsonb;
begin
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'CAREERS_FORBIDDEN'; end if;
  if p_provider not in ('jooble','himalayas') or p_country !~ '^[A-Z]{2}$' or
    (p_provider='jooble' and p_country<>'NG') or length(btrim(p_term)) not between 1 and 100
    or length(btrim(p_reason)) not between 8 and 250 then raise exception 'CAREERS_INVALID_PAGE'; end if;
  select * into strict s from careers_private.settings where id=true;
  if p_lease is null then
    if not (case p_provider when 'jooble' then s.jooble_enabled else s.himalayas_enabled end)
      then raise exception 'CAREERS_PROVIDER_DISABLED'; end if;
    insert into careers_private.available_refresh(id,lease,until_at)
    values(true,gen_random_uuid(),clock_timestamp()+interval '45 seconds')
    on conflict(id) do update set lease=excluded.lease,until_at=excluded.until_at
    where careers_private.available_refresh.until_at<=clock_timestamp()
    returning lease into token;
    if token is null then raise exception 'CAREERS_REFRESH_BUSY'; end if;
    insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,reason,new_values)
      values(p_actor,'super_admin','careers_inventory_refresh_started','careers',p_reason,
        jsonb_build_object('provider',p_provider,'country',p_country,'term',p_term));
    return jsonb_build_object('lease',token,'timeout',s.request_timeout_ms);
  end if;
  perform 1 from careers_private.available_refresh where id=true and lease=p_lease and until_at>clock_timestamp() for update;
  if not found then raise exception 'CAREERS_REFRESH_BUSY'; end if;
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
      expiry:=coalesce((item->'job'->>'expiresAt')::timestamptz,clock_timestamp()+interval '24 hours');
      insert into careers_private.available_inventory(fingerprint,visible_until)
        select fp,expiry from careers_private.jobs where fingerprint=fp and job->>'provider'=p_provider
        on conflict(fingerprint) do update set visible_until=excluded.visible_until;
    end loop;
  end if;
  update careers_private.available_refresh set lease=gen_random_uuid(),until_at=clock_timestamp()+interval '15 seconds'
    where id=true and lease=p_lease;
  audit:=jsonb_build_object('provider',p_provider,'country',p_country,'term',p_term,'new',added,
    'duplicates',duplicates,'expired',expired,'rejected',rejected,'error',p_error);
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,reason,new_values)
    values(p_actor,'super_admin','careers_inventory_refresh_finished','careers',p_reason,audit);
  return audit;
end $$;

create or replace function careers_private.publish_scanned_job() returns trigger
language plpgsql set search_path='' as $$
begin
  insert into careers_private.available_inventory(fingerprint,visible_until)
  select fingerprint,coalesce((job->>'expiresAt')::timestamptz,first_seen_at+interval '24 hours')
  from careers_private.jobs
  where fingerprint=new.fingerprint and job->>'provider'='himalayas'
    and first_seen_at>now()-interval '10 minutes' and not careers_private.listing_closed(job)
  on conflict do nothing;
  return new;
end $$;

revoke all on function public.careers_available_refresh(uuid,text,text,text,text,uuid,jsonb,text,integer)
  from public,anon,authenticated;
grant execute on function public.careers_available_refresh(uuid,text,text,text,text,uuid,jsonb,text,integer)
  to service_role;
