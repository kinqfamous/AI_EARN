begin;

-- Scope the settings write to the singleton row. Supabase rejects UPDATE
-- statements without an explicit WHERE clause; id=true is the table's
-- validated singleton key (PRIMARY KEY plus CHECK (id)).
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
