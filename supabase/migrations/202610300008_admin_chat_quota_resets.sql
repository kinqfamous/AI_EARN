-- Audited daily quota reset events. Chat transcripts remain in the user's
-- browser; the reset marker tells the client which completed prompts count.
create table if not exists public.admin_chat_quota_resets (
  id uuid primary key default gen_random_uuid(),
  idempotency_key uuid not null unique,
  user_id uuid not null references auth.users(id) on delete restrict,
  utc_date date not null,
  reset_at timestamptz not null default now(),
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  reason text not null,
  created_at timestamptz not null default now()
);
create index if not exists admin_chat_quota_resets_user_day
  on public.admin_chat_quota_resets(user_id, utc_date, reset_at desc);
alter table public.admin_chat_quota_resets enable row level security;
revoke all on public.admin_chat_quota_resets from public, anon, authenticated;
grant select, insert on public.admin_chat_quota_resets to service_role;

create or replace function public.admin_reset_daily_chat_quota(
  p_actor_id uuid, p_user_id uuid, p_utc_date date, p_reason text, p_idempotency_key uuid
) returns timestamptz language plpgsql security definer set search_path = pg_catalog, public, auth as $$
declare v_reset_at timestamptz; v_id uuid;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor_id and role='super_admin') then raise exception 'Super administrator required'; end if;
  if p_actor_id=p_user_id or p_user_id is null or p_idempotency_key is null or nullif(btrim(p_reason),'') is null then raise exception 'Target and reason required'; end if;
  if p_utc_date <> (now() at time zone 'UTC')::date then raise exception 'Only the current UTC day can be reset'; end if;
  select id, reset_at into v_id, v_reset_at from public.admin_chat_quota_resets where idempotency_key=p_idempotency_key;
  if v_id is not null then return v_reset_at; end if;
  insert into public.admin_chat_quota_resets(idempotency_key,user_id,utc_date,actor_user_id,reason)
    values(p_idempotency_key,p_user_id,p_utc_date,p_actor_id,btrim(p_reason)) returning id,reset_at into v_id,v_reset_at;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values,request_id)
    values(p_actor_id,'super_admin','daily_chat_quota_reset','user',p_user_id::text,btrim(p_reason),
      jsonb_build_object('utc_date',p_utc_date,'reset_at',v_reset_at),p_idempotency_key::text);
  return v_reset_at;
end $$;
revoke all on function public.admin_reset_daily_chat_quota(uuid,uuid,date,text,uuid) from public, anon, authenticated;
grant execute on function public.admin_reset_daily_chat_quota(uuid,uuid,date,text,uuid) to service_role;
