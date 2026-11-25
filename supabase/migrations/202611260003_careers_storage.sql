begin;
create table careers_private.file_operations (
  user_id uuid not null references auth.users on delete cascade,
  path text primary key,
  state text not null check(state in ('uploading','delete')),
  digest text not null,
  created_at timestamptz not null default now()
);
alter table careers_private.file_operations enable row level security;
revoke all on careers_private.file_operations from public,anon,authenticated,service_role;
create index careers_file_operations_user on careers_private.file_operations(user_id,state,created_at);
create unique index careers_one_upload on careers_private.file_operations(user_id) where state='uploading';

create function public.careers_file(p_user uuid,p_action text,p_path text default null,p_digest text default null,p_testing boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare old_path text; previous_digest text;
begin
  perform pg_advisory_xact_lock(hashtextextended('careers:'||p_user,0));
  update careers_private.file_operations set state='delete'
    where user_id=p_user and state='uploading' and created_at<now()-interval '2 minutes';
  if p_action='prepare' then
    perform careers_private.guard(p_user,p_testing);
    if p_path not like p_user||'/%' or p_digest !~ '^[0-9a-f]{64}$' then raise exception 'CAREERS_INVALID_UPLOAD'; end if;
    select digest into previous_digest from careers_private.uploads where user_id=p_user;
    if previous_digest=p_digest then return jsonb_build_object('duplicate',true); end if;
    if exists(select 1 from careers_private.file_operations where user_id=p_user and state='uploading') then raise exception 'CAREERS_BUSY'; end if;
    if (select count(*) from careers_private.file_operations where user_id=p_user)>=25 then raise exception 'CAREERS_RATE_LIMIT'; end if;
    insert into careers_private.file_operations values(p_user,p_path,'uploading',p_digest,now());
  elsif p_action='confirm' then
    delete from careers_private.file_operations where user_id=p_user and path=p_path and state='uploading'
      returning digest into previous_digest;
    if not found then raise exception 'CAREERS_UPLOAD_EXPIRED'; end if;
    select path,digest into old_path,p_digest from careers_private.uploads where user_id=p_user;
    insert into careers_private.uploads values(p_user,p_path,previous_digest)
      on conflict(user_id) do update set path=excluded.path,digest=excluded.digest;
    if old_path is not null then
      insert into careers_private.file_operations values(p_user,old_path,'delete',p_digest,now());
    end if;
  elsif p_action='failed' then
    update careers_private.file_operations set state='delete' where user_id=p_user and path=p_path and state='uploading';
  elsif p_action='purged' then
    delete from careers_private.file_operations where user_id=p_user and path=p_path and state='delete';
  elsif p_action='delete_profile' then
    perform careers_private.release_expired(p_user);
    if exists(select 1 from careers_private.operations where user_id=p_user and state='reserved') or
       exists(select 1 from careers_private.file_operations where user_id=p_user and state='uploading') then raise exception 'CAREERS_BUSY'; end if;
    insert into careers_private.file_operations(user_id,path,state,digest)
      select user_id,path,'delete',digest from careers_private.uploads where user_id=p_user on conflict do nothing;
    delete from careers_private.uploads where user_id=p_user;
    perform public.careers_change(p_user,'delete_profile','{}'::jsonb,p_testing);
  elsif p_action<>'pending' then raise exception 'CAREERS_INVALID_ACTION';
  end if;
  return jsonb_build_object('paths',coalesce((select jsonb_agg(path) from careers_private.file_operations where user_id=p_user and state='delete'),'[]'));
end $$;

create table careers_private.extraction_budget (
  user_id uuid primary key references auth.users on delete cascade,
  window_start timestamptz not null,
  attempts integer not null
);
alter table careers_private.extraction_budget enable row level security;
revoke all on careers_private.extraction_budget from public,anon,authenticated,service_role;
create function public.careers_allow_extraction(p_user uuid,p_testing boolean) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  perform careers_private.guard(p_user,p_testing);
  insert into careers_private.extraction_budget values(p_user,now(),1)
    on conflict(user_id) do update
    set window_start=case when careers_private.extraction_budget.window_start<=now()-interval '1 minute' then now() else careers_private.extraction_budget.window_start end,
        attempts=case when careers_private.extraction_budget.window_start<=now()-interval '1 minute' then 1 else careers_private.extraction_budget.attempts+1 end
    where careers_private.extraction_budget.window_start<=now()-interval '1 minute' or careers_private.extraction_budget.attempts<3;
  return found;
end $$;

create function public.careers_register_upload(p_user uuid,p_id uuid,p_profile jsonb,p_fee bigint,p_path text,p_testing boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('careers:'||p_user,0));
  if not exists(select 1 from careers_private.file_operations where user_id=p_user and path=p_path and state='uploading') then
    raise exception 'CAREERS_UPLOAD_EXPIRED';
  end if;
  result:=public.careers_save_profile(p_user,p_id,p_profile,p_fee,p_testing);
  return result||public.careers_file(p_user,'confirm',p_path,null,p_testing);
end $$;
revoke all on function public.careers_register_upload(uuid,uuid,jsonb,bigint,text,boolean) from public,anon,authenticated;
grant execute on function public.careers_register_upload(uuid,uuid,jsonb,bigint,text,boolean) to service_role;

revoke all on function public.careers_file(uuid,text,text,text,boolean),public.careers_allow_extraction(uuid,boolean) from public,anon,authenticated;
grant execute on function public.careers_file(uuid,text,text,text,boolean),public.careers_allow_extraction(uuid,boolean) to service_role;
notify pgrst,'reload schema';
commit;
