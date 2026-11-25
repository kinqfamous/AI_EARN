begin;

alter table careers_private.settings
  add column available_jobs_enabled boolean not null default true,
  add column available_free_limit integer not null default 2 check (available_free_limit between 0 and 50),
  add column available_paid_limit integer not null default 10 check (available_paid_limit between 0 and 50),
  add constraint careers_available_ordered_limits check (available_paid_limit>=available_free_limit);

-- The existing unique user/job key also makes free discoveries ineligible for paid delivery.
alter table careers_private.discoveries
  drop constraint discoveries_user_id_fkey,
  add foreign key(user_id) references auth.users(id) on delete cascade,
  alter column operation_id drop not null,
  add column source text not null default 'personalized',
  add constraint careers_discovery_source check (
    (source='personalized' and operation_id is not null) or (source='available' and operation_id is null)
  );

-- Existing jobs were inserted by paid scan delivery. New inventory rows
-- become historical discoveries only when a member is shown the vacancy.
alter table careers_private.jobs add column first_discovered_at timestamptz;
update careers_private.jobs set first_discovered_at=first_seen_at where first_discovered_at is null;

create function careers_private.record_job_discovery() returns trigger
language plpgsql set search_path='' as $$
begin
  update careers_private.jobs set first_discovered_at=new.discovered_at
    where fingerprint=new.fingerprint and first_discovered_at is null;
  return new;
end $$;

create trigger careers_record_job_discovery after insert on careers_private.discoveries
  for each row execute function careers_private.record_job_discovery();

create table careers_private.available_inventory (
  fingerprint text primary key references careers_private.jobs,
  visible_until timestamptz not null
);
create index careers_available_inventory_expiry on careers_private.available_inventory(visible_until desc,fingerprint);

create table careers_private.available_allocations (
  user_id uuid not null references auth.users on delete cascade,
  day date not null,
  fingerprint text not null references careers_private.jobs,
  primary key(user_id,day,fingerprint)
);

create table careers_private.available_refresh (
  id boolean primary key default true check(id),
  lease uuid not null,
  until_at timestamptz not null
);
alter table careers_private.available_inventory enable row level security;
alter table careers_private.available_allocations enable row level security;
alter table careers_private.available_refresh enable row level security;
revoke all on careers_private.available_inventory,careers_private.available_allocations,careers_private.available_refresh
  from public,anon,authenticated,service_role;

create function careers_private.listing_closed(job jsonb) returns boolean
language sql stable set search_path='' as $$
  select coalesce((job->>'expiresAt')::timestamptz<=now(),false)
    or coalesce(job->>'unavailable'='true',false)
$$;

-- Reuse recent paid scan results from providers whose terms allow shared caching.
create function careers_private.publish_scanned_job() returns trigger
language plpgsql set search_path='' as $$
begin
  insert into careers_private.available_inventory(fingerprint,visible_until)
  select fingerprint,coalesce((job->>'expiresAt')::timestamptz,first_seen_at+interval '10 minutes')
  from careers_private.jobs
  where fingerprint=new.fingerprint and job->>'provider'='himalayas'
    and first_seen_at>now()-interval '10 minutes' and not careers_private.listing_closed(job)
  on conflict do nothing;
  return new;
end $$;
create trigger careers_publish_scanned_job after insert on careers_private.discoveries
  for each row when (new.source='personalized') execute function careers_private.publish_scanned_job();

insert into careers_private.available_inventory(fingerprint,visible_until)
select fingerprint,coalesce((job->>'expiresAt')::timestamptz,first_seen_at+interval '10 minutes')
from careers_private.jobs
where job->>'provider'='himalayas' and first_seen_at>now()-interval '10 minutes'
  and not careers_private.listing_closed(job);

create function public.careers_available_jobs(
  p_user uuid,p_testing boolean,p_country text,p_category text,p_term text,
  p_arrangement text,p_type text,p_allocate boolean,p_providers text[]
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  s careers_private.settings; today date; membership integer; allowance integer; used integer; rows jsonb;
begin
  -- Share the paid scan commit lock for this user, including across devices and UTC boundaries.
  perform pg_advisory_xact_lock(hashtextextended('careers:'||p_user,0));
  s:=careers_private.guard(p_user,p_testing);
  if not s.available_jobs_enabled then return jsonb_build_object('enabled',false); end if;
  if p_country !~ '^[A-Z]{2}$' or (p_allocate and p_country='ZZ') or p_category not in ('all','local','remote') or length(p_term)>100
    or p_arrangement not in ('','remote','hybrid','on-site') or length(p_type)>50 then
    raise exception 'CAREERS_INVALID_PAGE';
  end if;
  today:=(clock_timestamp() at time zone 'UTC')::date;
  membership:=careers_private.tier(p_user);
  allowance:=case when membership>1 then s.available_paid_limit else s.available_free_limit end;
  select count(*) into used from careers_private.available_allocations where user_id=p_user and day=today;

  if not p_allocate then
    select coalesce(jsonb_agg(jsonb_build_object('fingerprint',j.fingerprint,'job',j.job||jsonb_build_object('availableUntil',i.visible_until),
      'status',d.status,'notes',d.notes,'source','available') order by i.visible_until desc,j.fingerprint),'[]'::jsonb)
    into rows
    from careers_private.available_allocations a
    join careers_private.discoveries d using(user_id,fingerprint)
    join careers_private.available_inventory i using(fingerprint)
    join careers_private.jobs j using(fingerprint)
    where a.user_id=p_user and a.day=today and i.visible_until>now()
      and not careers_private.listing_closed(j.job) and j.job->>'provider'=any(p_providers)
      and case j.job->>'provider' when 'jooble' then s.jooble_enabled when 'himalayas' then s.himalayas_enabled else false end;
  else
  perform pg_advisory_xact_lock(hashtextextended('careers:shared-jobs',0));
  with candidates as materialized (
    select j.fingerprint,j.job,i.visible_until,(a.fingerprint is not null) as allocated,d.status,d.notes
    from careers_private.available_inventory i
    join careers_private.jobs j using(fingerprint)
    left join careers_private.available_allocations a on a.user_id=p_user and a.day=today and a.fingerprint=j.fingerprint
    left join careers_private.discoveries d on d.user_id=p_user and d.fingerprint=j.fingerprint
    where i.visible_until>now() and not careers_private.listing_closed(j.job)
      and j.job->>'url' ~ '^https://[^/@?#[:space:]]+([/?#]|$)'
      and j.job->>'provider'=any(p_providers)
      and case j.job->>'provider' when 'jooble' then s.jooble_enabled when 'himalayas' then s.himalayas_enabled else false end
      and (p_arrangement='' or j.job->>'arrangement'=p_arrangement)
      and (p_type='' or regexp_replace(lower(coalesce(j.job->>'type','')),'[^a-z]','','g')=replace(p_type,'-',''))
      and (p_term='' or strpos(lower(j.job->>'title'),lower(p_term))>0)
      and (
        (p_category<>'remote' and j.job->>'provider'='jooble' and j.job->>'arrangement' in ('on-site','hybrid','remote')
          and j.job->'countries' ? p_country)
        or
        (p_category<>'local' and j.job->>'provider'='himalayas' and j.job->>'arrangement'='remote' and (
          j.job->'countries' ? p_country
          or (j.job->'countries'='[]'::jsonb and j.job->>'worldwide'='true')
          or j.job->'countries'='null'::jsonb))
      )
      and (a.fingerprint is not null and d.fingerprint is not null or
           p_allocate and used<allowance and a.fingerprint is null and d.fingerprint is null)
    order by (a.fingerprint is not null) desc,i.visible_until desc,j.fingerprint
    limit 50
  ), newly_discovered as (
    insert into careers_private.discoveries(user_id,fingerprint,source,score,explanations)
    select p_user,fingerprint,'available',0,'[]'::jsonb from candidates where not allocated
    order by visible_until desc,fingerprint limit greatest(0,allowance-used)
    returning fingerprint
  ), newly_allocated as (
    insert into careers_private.available_allocations(user_id,day,fingerprint)
    select p_user,today,fingerprint from newly_discovered returning fingerprint
  )
  select coalesce(jsonb_agg(jsonb_build_object('fingerprint',c.fingerprint,'job',c.job||jsonb_build_object('availableUntil',c.visible_until),
     'status',coalesce(c.status,'discovered'),'notes',coalesce(c.notes,''),'source','available')
     order by c.visible_until desc,c.fingerprint),'[]'::jsonb),
     used+count(*) filter(where not c.allocated)
  into rows,used
  from candidates c where c.allocated or c.fingerprint in(select fingerprint from newly_allocated);
  end if;

  return jsonb_build_object('enabled',true,'tier',(array['Free','Starter','Basic','Pro','Business','Elite'])[membership],
    'allowance',allowance,'paidAllowance',s.available_paid_limit,'used',used,'remaining',greatest(0,allowance-used),
    'localCoverage',p_country='NG' and s.jooble_enabled and 'jooble'=any(p_providers),'jobs',rows);
end $$;

-- The lease spans the external request, works across instances, and has a bounded recovery time.
create function public.careers_available_refresh(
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
      expiry:=coalesce((item->'job'->>'expiresAt')::timestamptz,clock_timestamp()+interval '10 minutes');
      insert into careers_private.available_inventory(fingerprint,visible_until)
        select fp,expiry from careers_private.jobs where fingerprint=fp and job->>'provider'=p_provider
        on conflict(fingerprint) do update set visible_until=excluded.visible_until;
    end loop;
  end if;
  -- Keep a short cooldown after completion as protection against repeat clicks.
  update careers_private.available_refresh set lease=gen_random_uuid(),until_at=clock_timestamp()+interval '15 seconds'
    where id=true and lease=p_lease;
  audit:=jsonb_build_object('provider',p_provider,'country',p_country,'term',p_term,'new',added,
    'duplicates',duplicates,'expired',expired,'rejected',rejected,'error',p_error);
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,reason,new_values)
    values(p_actor,'super_admin','careers_inventory_refresh_finished','careers',p_reason,audit);
  return audit;
end $$;

revoke all on function public.careers_available_jobs(uuid,boolean,text,text,text,text,text,boolean,text[]),
 public.careers_available_refresh(uuid,text,text,text,text,uuid,jsonb,text,integer) from public,anon,authenticated;
grant execute on function public.careers_available_jobs(uuid,boolean,text,text,text,text,text,boolean,text[]),
 public.careers_available_refresh(uuid,text,text,text,text,uuid,jsonb,text,integer) to service_role;

create or replace function public.careers_read(p_user uuid,p_section text,p_offset integer default 0,p_filter text default '',p_action_id uuid default null,p_query text default '')
returns jsonb language plpgsql security definer set search_path='' as $$
declare s careers_private.settings; data jsonb; tier integer; allowed boolean;
begin
  select * into strict s from careers_private.settings;
  tier:=careers_private.tier(p_user);
  if p_offset not between 0 and 10000 then raise exception 'CAREERS_INVALID_PAGE'; end if;
  if p_section in ('profile','discover') then
    select profile into data from careers_private.profiles where user_id=p_user;
    if p_section='profile' then
      data:=jsonb_build_object('profile',data,'draft',(select to_jsonb(d)-'user_id' from careers_private.drafts d where user_id=p_user),
        'upload',(select to_jsonb(u)-'user_id' from careers_private.uploads u where user_id=p_user));
    end if;
  elsif p_section='cv' then
    select coalesce(jsonb_agg(to_jsonb(c)-'user_id'), '[]') into data
      from (select * from careers_private.cvs where user_id=p_user order by created_at desc,id limit 21 offset p_offset) c;
  elsif p_section='jobs' then
    select coalesce(jsonb_agg(to_jsonb(d)-'user_id'), '[]') into data from (
      select d.*,case when careers_private.listing_closed(j.job) or (d.source='available' and not exists(select 1 from careers_private.available_inventory i where i.fingerprint=d.fingerprint and i.visible_until>now()))
        then (j.job-'description'-'url'-'salary'-'skills')||jsonb_build_object('unavailable',true) else j.job end job from careers_private.discoveries d join careers_private.jobs j using(fingerprint)
      where d.user_id=p_user
        and (p_query='' or strpos(lower(coalesce(j.job->>'title','')||' '||coalesce(j.job->>'company','')),lower(p_query))>0)
        and (p_action_id is null or d.operation_id=p_action_id)
        and (p_filter='' or p_filter=d.status
             or (p_filter='expired' and (careers_private.listing_closed(j.job) or (d.source='available' and not exists(select 1 from careers_private.available_inventory i where i.fingerprint=d.fingerprint and i.visible_until>now())))))
      order by d.discovered_at desc,d.fingerprint limit 21 offset p_offset
    ) d;
  elsif p_section='operation' then
    perform pg_advisory_xact_lock(hashtextextended('careers:'||p_user,0));
    perform careers_private.release_expired(p_user);
    select jsonb_build_object('id',id,'kind',kind,'state',state,'count',result_count,'partial',partial)
      into data from careers_private.operations where user_id=p_user and (id=p_action_id or (p_action_id is null and state='reserved'))
      order by created_at desc limit 1;
  elsif p_section='feedback' then
    select to_jsonb(f)-'user_id' into data from careers_private.feedback f where user_id=p_user;
  end if;
  select exists(select 1 from careers_private.profiles where user_id=p_user) into allowed;
  return jsonb_build_object('state',s.state,'availableJobsEnabled',s.available_jobs_enabled,'registered',allowed,'entitled',
    exists(select 1 from careers_private.entitlements where user_id=p_user),
    'balance',coalesce((select available_diamonds::text from public.diamond_wallets where user_id=p_user),'0'),
    'fees',jsonb_build_object('registration',s.registration_fee,'cv',s.cv_fee,'scan',s.scan_fee),
    'tier',(array['free','starter','basic','pro','business','elite'])[tier],
    'limit',s.limits[tier],'providers',jsonb_build_object('jooble',s.jooble_enabled,'himalayas',s.himalayas_enabled),
    'requestTimeout',s.request_timeout_ms,'pdfBytes',s.pdf_bytes,'pdfPages',s.pdf_pages,'data',data);
end $$;

create or replace function public.careers_change(p_user uuid,p_action text,p_payload jsonb,p_testing boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare cv_id uuid; new_status text; deleted_path text;
begin
  perform pg_advisory_xact_lock(hashtextextended('careers:'||p_user,0));
  perform careers_private.release_expired(p_user);
  if p_action<>'delete_profile' then perform careers_private.guard(p_user,p_testing); end if;
  if p_action='draft' then
    insert into careers_private.drafts values(p_user,p_payload->'profile',(p_payload->>'step')::integer)
      on conflict(user_id) do update set profile=excluded.profile,step=excluded.step;
  elsif p_action='delete_profile' then
    if exists(select 1 from careers_private.operations where user_id=p_user and state='reserved') then raise exception 'CAREERS_BUSY'; end if;
    if exists(select 1 from careers_private.uploads where user_id=p_user) then raise exception 'CAREERS_STORAGE_PENDING'; end if;
    delete from careers_private.drafts where user_id=p_user;
    delete from careers_private.available_allocations where user_id=p_user and day<>(clock_timestamp() at time zone 'UTC')::date;
    delete from careers_private.discoveries where user_id=p_user;
    delete from careers_private.profiles where user_id=p_user;
  elsif p_action='delete_cv' then
    delete from careers_private.cvs where user_id=p_user and id=(p_payload->>'id')::uuid;
  elsif p_action='edit_cv' then
    cv_id:=(p_payload->>'id')::uuid;
    update careers_private.cvs set cv=p_payload->'cv' where user_id=p_user and id=cv_id;
    if not found then raise exception 'CAREERS_NOT_FOUND'; end if;
  elsif p_action='job' then
    new_status:=p_payload->>'status';
    update careers_private.discoveries set
      status=new_status,notes=p_payload->>'notes',
      applied_at=case when new_status in ('applied','interviewing','hired','rejected') then coalesce(applied_at,now()) else applied_at end,
      interview_at=case when new_status='interviewing' then coalesce(interview_at,now()) else interview_at end,
      hired_at=case when new_status='hired' then coalesce(hired_at,now()) else hired_at end
    where user_id=p_user and fingerprint=p_payload->>'fingerprint';
    if not found then raise exception 'CAREERS_NOT_FOUND'; end if;
  elsif p_action='feedback' then
    if not exists(select 1 from careers_private.operations where user_id=p_user and state='completed' and kind in ('scan','cv')) then
      raise exception 'CAREERS_FEEDBACK_INELIGIBLE';
    end if;
    insert into careers_private.feedback(user_id,rating,body,consent)
      values(p_user,(p_payload->>'rating')::integer,p_payload->>'body',(p_payload->>'consent')::boolean)
      on conflict(user_id) do update set rating=excluded.rating,body=excluded.body,consent=excluded.consent,
       moderation=case when careers_private.feedback.moderation='invalid' then 'invalid' else 'pending' end,updated_at=now();
  else raise exception 'CAREERS_INVALID_ACTION';
  end if;
  return jsonb_build_object('ok',true);
end $$;

create or replace function public.careers_public() returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'state',s.state,'fees',jsonb_build_array(s.registration_fee,s.cv_fee,s.scan_fee),'limits',s.limits,
    'registrations',(select count(*) from careers_private.entitlements),
    'activeProfiles',(select count(*) from careers_private.profiles),
    'scans',(select count(*) from careers_private.operations where kind='scan' and state='completed'),
    'cvs',(select count(*) from careers_private.operations where kind='cv' and state='completed'),
    'jobs',(select count(*) from careers_private.jobs where first_discovered_at is not null),
    'availableEnabled',s.available_jobs_enabled,
    'availableFreeLimit',s.available_free_limit,'availablePaidLimit',s.available_paid_limit,
    'availableInventory',(select count(*) from careers_private.available_inventory i join careers_private.jobs j using(fingerprint)
      where i.visible_until>now() and not careers_private.listing_closed(j.job)
        and case j.job->>'provider' when 'jooble' then s.jooble_enabled when 'himalayas' then s.himalayas_enabled else false end),
    'availableViews',(select count(*) from careers_private.available_allocations),
    'availableDiscoveries',(select count(*) from careers_private.discoveries where source='available'),
    'applications',(select count(*) from careers_private.discoveries where applied_at is not null),
    'interviews',(select count(*) from careers_private.discoveries where interview_at is not null),
    'hired',(select count(*) from careers_private.discoveries where hired_at is not null),
    'rating',(select round(avg(rating),1) from careers_private.feedback where moderation<>'invalid'),
    'reviews',(select count(*) from careers_private.feedback where moderation<>'invalid'),
    'testimonials',coalesce((select jsonb_agg(body) from (
       select body from careers_private.feedback where moderation='approved' and consent and body<>'' order by updated_at desc limit 6
    ) t),'[]'::jsonb))
  from careers_private.settings s
$$;

create or replace function public.careers_admin(p_actor uuid,p_config jsonb default null,p_reason text default null,p_review uuid default null,p_moderation text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s careers_private.settings; prior jsonb;
begin
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'CAREERS_FORBIDDEN'; end if;
  select * into strict s from careers_private.settings for update;
  if p_config is not null or p_review is not null then
    if length(btrim(coalesce(p_reason,'')))<8 then raise exception 'CAREERS_REASON_REQUIRED'; end if;
    if p_review is not null then
      update careers_private.feedback set moderation=p_moderation where user_id=p_review
        and (p_moderation<>'approved' or (consent and body !~* '[[:alnum:]._%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,}|https?://|[+]?([0-9][ ().-]*){8,}'));
      if not found then raise exception 'CAREERS_NOT_FOUND'; end if;
      insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
        values(p_actor,'super_admin','careers_moderation','careers_feedback',p_review::text,p_reason,jsonb_build_object('moderation',p_moderation));
    else
      if s.revision is distinct from (p_config->>'revision')::bigint then raise exception 'CAREERS_SETTINGS_CHANGED'; end if;
      prior:=to_jsonb(s);
      update careers_private.settings set
        state=p_config->>'state',registration_fee=(p_config->>'registration_fee')::bigint,
        cv_fee=(p_config->>'cv_fee')::bigint,scan_fee=(p_config->>'scan_fee')::bigint,
        limits=array(select value::integer from jsonb_array_elements_text(p_config->'limits') with ordinality e(value,n) order by n),
        jooble_enabled=(p_config->>'jooble_enabled')::boolean,himalayas_enabled=(p_config->>'himalayas_enabled')::boolean,
        daily_provider_budget=(p_config->>'daily_provider_budget')::integer,request_timeout_ms=(p_config->>'request_timeout_ms')::integer,
        available_jobs_enabled=coalesce((p_config->>'available_jobs_enabled')::boolean,s.available_jobs_enabled),
        available_free_limit=coalesce((p_config->>'available_free_limit')::integer,s.available_free_limit),
        available_paid_limit=coalesce((p_config->>'available_paid_limit')::integer,s.available_paid_limit),
        pdf_bytes=(p_config->>'pdf_bytes')::integer,pdf_pages=(p_config->>'pdf_pages')::integer,revision=revision+1
        where id=true returning * into s;
      insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,reason,previous_values,new_values)
        values(p_actor,'super_admin','careers_settings','careers',p_reason,prior,to_jsonb(s));
    end if;
  end if;
  return jsonb_build_object('settings',to_jsonb(s),'stats',public.careers_public(),
    'operations',(select jsonb_agg(o) from (select kind,state,count(*) count,sum(fee) filter(where state='completed') burned
      from careers_private.operations group by kind,state) o),
    'providers',(select jsonb_agg(u) from (select * from careers_private.provider_usage order by day desc limit 30) u),
    'reviews',(select jsonb_agg(f) from (select * from careers_private.feedback order by updated_at desc limit 50) f));
end $$;


notify pgrst,'reload schema';
commit;
