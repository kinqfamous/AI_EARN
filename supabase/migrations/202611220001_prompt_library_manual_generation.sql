begin;

-- Permit an MFA-verified administrator to start the first batch for a UTC day.
-- The date primary key and locked conditional update make manual/scheduled races
-- idempotent: only one caller receives the lease.
create or replace function public.prompt_library_begin(p_day date,p_actor uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,prompt_private as $$
declare run prompt_private.batches%rowtype;
begin
  if p_day is null or p_day>prompt_private.day() or p_day<prompt_private.day()-7 then
    raise exception 'INVALID_BATCH_DAY';
  end if;
  if p_actor is null and not (select generate from prompt_private.settings where singleton) then
    return jsonb_build_object('skipped','disabled');
  end if;
  if p_actor is not null and (public.admin_user_is_restricted(p_actor) or not exists(
    select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin')) then
    raise exception 'SUPER_ADMIN_REQUIRED';
  end if;

  insert into prompt_private.batches(day,state) values(p_day,'pending') on conflict(day) do nothing;
  update prompt_private.batches set lease=gen_random_uuid(),state='running',
    attempts=attempts+1,started_at=clock_timestamp(),completed_at=null,validation='{}'
  where day=p_day and attempts<3 and (state in ('pending','failed') or
    (state='running' and started_at<clock_timestamp()-interval '2 minutes'))
  returning * into run;
  if not found then
    return jsonb_build_object('skipped','already processed, currently running, or retry limit reached');
  end if;
  if p_actor is not null then
    insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
    values(p_actor,'super_admin',case when run.attempts=1 then 'prompt_library_generate_now' else 'prompt_library_retry' end,
      'prompt_batch',p_day::text,case when run.attempts=1 then 'Generate daily prompt batch now' else 'Retry daily prompt generation' end,
      jsonb_build_object('attempt',run.attempts));
  end if;
  return jsonb_build_object('lease',run.lease,'categories',(select jsonb_agg(slug) from prompt_private.categories),
    'recent',coalesce((select jsonb_agg(to_jsonb(h)) from (
      select title,topic from prompt_private.prompts where state<>'rejected' order by created_at desc limit 120) h),'[]'));
end
$$;

revoke all on function public.prompt_library_begin(date,uuid) from public,anon,authenticated,service_role;
grant execute on function public.prompt_library_begin(date,uuid) to service_role;
notify pgrst,'reload schema';
commit;
