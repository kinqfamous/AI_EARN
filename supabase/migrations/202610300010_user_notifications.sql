-- Persistent in-app notifications with Super Admin delivery and per-user read state.
create table if not exists public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_user_id uuid not null references auth.users(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  message text not null check (char_length(btrim(message)) between 1 and 2000),
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists user_notifications_recipient_created
  on public.user_notifications(recipient_user_id,created_at desc);
alter table public.user_notifications enable row level security;
revoke all on public.user_notifications from anon,authenticated;
grant select,insert,update on public.user_notifications to service_role;

create or replace function public.admin_send_user_notification(
  p_actor_id uuid,p_user_id uuid,p_title text,p_message text
) returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_role text; v_notification_id uuid;
begin
  if char_length(btrim(coalesce(p_title,''))) not between 1 and 120 then raise exception 'Invalid notification title'; end if;
  if char_length(btrim(coalesce(p_message,''))) not between 1 and 2000 then raise exception 'Invalid notification message'; end if;
  select role into v_role from public.admin_staff_roles where user_id=p_actor_id;
  if coalesce(v_role,'') <> 'super_admin' then raise exception 'Super Admin required'; end if;
  insert into public.user_notifications(recipient_user_id,created_by,title,message)
  values(p_user_id,p_actor_id,btrim(p_title),btrim(p_message)) returning id into v_notification_id;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values,outcome)
  values(p_actor_id,'super_admin','user_notification_sent','user',p_user_id::text,
    'Sent in-app notification: ' || left(btrim(p_title),120),
    jsonb_build_object('notification_id',v_notification_id,'title',btrim(p_title)), 'success');
  return v_notification_id;
end $$;
revoke all on function public.admin_send_user_notification(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.admin_send_user_notification(uuid,uuid,text,text) to service_role;
