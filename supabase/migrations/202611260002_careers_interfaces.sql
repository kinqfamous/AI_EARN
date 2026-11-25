begin;
create function public.careers_read(p_user uuid,p_section text,p_offset integer default 0,p_filter text default '',p_action_id uuid default null,p_query text default '')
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
      select d.*,case when j.job->>'expiresAt' is not null and (j.job->>'expiresAt')::timestamptz<=now()
        then j.job-'description'-'url'-'salary'-'skills' else j.job end job from careers_private.discoveries d join careers_private.jobs j using(fingerprint)
      where d.user_id=p_user
        and (p_query='' or strpos(lower(coalesce(j.job->>'title','')||' '||coalesce(j.job->>'company','')),lower(p_query))>0)
        and (p_action_id is null or d.operation_id=p_action_id)
        and (p_filter='' or p_filter=d.status
             or (p_filter='expired' and j.job->>'expiresAt' is not null and (j.job->>'expiresAt')::timestamptz<=now()))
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
  return jsonb_build_object('state',s.state,'registered',allowed,'entitled',
    exists(select 1 from careers_private.entitlements where user_id=p_user),
    'balance',coalesce((select available_diamonds::text from public.diamond_wallets where user_id=p_user),'0'),
    'fees',jsonb_build_object('registration',s.registration_fee,'cv',s.cv_fee,'scan',s.scan_fee),
    'tier',(array['free','starter','basic','pro','business','elite'])[tier],
    'limit',s.limits[tier],'providers',jsonb_build_object('jooble',s.jooble_enabled,'himalayas',s.himalayas_enabled),
    'requestTimeout',s.request_timeout_ms,'pdfBytes',s.pdf_bytes,'pdfPages',s.pdf_pages,'data',data);
end $$;

create function public.careers_change(p_user uuid,p_action text,p_payload jsonb,p_testing boolean)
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

create function public.careers_provider_request(p_provider text,p_key text,p_store jsonb default null,p_elapsed integer default 0,p_error boolean default false,p_cache_seconds integer default 0)
returns jsonb language plpgsql security definer set search_path='' as $$
declare today date:=(now() at time zone 'UTC')::date; budget integer; cached jsonb;
begin
  select least(daily_provider_budget,case p_provider when 'jooble' then 100 else daily_provider_budget end)
   into budget from careers_private.settings;
  insert into careers_private.provider_usage(provider,day) values(p_provider,today) on conflict do nothing;
  if p_store is not null or p_error or p_elapsed>0 then
    update careers_private.provider_usage set errors=errors+p_error::integer,elapsed_ms=elapsed_ms+greatest(p_elapsed,0)
      where provider=p_provider and day=today;
    if not p_error and p_store is not null and p_cache_seconds between 1 and 900 then
      delete from careers_private.provider_cache where provider=p_provider and expires_at<now();
      insert into careers_private.provider_cache values(p_provider,p_key,p_store,now()+make_interval(secs=>p_cache_seconds))
        on conflict(provider,cache_key) do update set jobs=excluded.jobs,expires_at=excluded.expires_at;
    end if;
    return jsonb_build_object('ok',true);
  end if;
  select jobs into cached from careers_private.provider_cache where provider=p_provider and cache_key=p_key and expires_at>now();
  if cached is not null then
    update careers_private.provider_usage set cache_hits=cache_hits+1 where provider=p_provider and day=today;
    return jsonb_build_object('allowed',true,'cached',cached);
  end if;
  update careers_private.provider_usage set requests=requests+1 where provider=p_provider and day=today and requests<budget;
  return jsonb_build_object('allowed',found);
end $$;

create function public.careers_public() returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'state',s.state,'fees',jsonb_build_array(s.registration_fee,s.cv_fee,s.scan_fee),'limits',s.limits,
    'registrations',(select count(*) from careers_private.entitlements),
    'activeProfiles',(select count(*) from careers_private.profiles),
    'scans',(select count(*) from careers_private.operations where kind='scan' and state='completed'),
    'cvs',(select count(*) from careers_private.operations where kind='cv' and state='completed'),
    'jobs',(select count(*) from careers_private.jobs),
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

create function public.careers_admin(p_actor uuid,p_config jsonb default null,p_reason text default null,p_review uuid default null,p_moderation text default null)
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
        pdf_bytes=(p_config->>'pdf_bytes')::integer,pdf_pages=(p_config->>'pdf_pages')::integer,revision=revision+1 returning * into s;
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

revoke all on all functions in schema careers_private from public,anon,authenticated,service_role;
revoke all on function public.careers_read(uuid,text,integer,text,uuid,text),public.careers_change(uuid,text,jsonb,boolean),
  public.careers_provider_request(text,text,jsonb,integer,boolean,integer),public.careers_public(),
  public.careers_admin(uuid,jsonb,text,uuid,text) from public,anon,authenticated;
grant execute on function public.careers_read(uuid,text,integer,text,uuid,text),public.careers_change(uuid,text,jsonb,boolean),
  public.careers_provider_request(text,text,jsonb,integer,boolean,integer),public.careers_public(),
  public.careers_admin(uuid,jsonb,text,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
