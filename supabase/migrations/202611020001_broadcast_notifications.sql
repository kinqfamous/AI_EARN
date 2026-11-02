-- Broadcast messages are stored once; recipient rows snapshot the audience and
-- keep read state private to each user. New users do not inherit old broadcasts.
create table if not exists public.broadcast_notifications (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references auth.users(id) on delete set null,
  idempotency_key uuid not null,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  message text not null check (char_length(btrim(message)) between 1 and 2000),
  recipient_count integer not null check (recipient_count >= 0),
  created_at timestamptz not null default now(),
  unique (created_by, idempotency_key)
);

create table if not exists public.broadcast_notification_recipients (
  broadcast_id uuid not null references public.broadcast_notifications(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  read_at timestamptz,
  primary key (broadcast_id, user_id)
);
create index if not exists broadcast_notification_recipients_user
  on public.broadcast_notification_recipients(user_id, broadcast_id);
create index if not exists broadcast_notifications_created
  on public.broadcast_notifications(created_at desc);

alter table public.broadcast_notifications enable row level security;
alter table public.broadcast_notification_recipients enable row level security;
revoke all on public.broadcast_notifications, public.broadcast_notification_recipients from anon, authenticated;
grant select, insert, update, delete on public.broadcast_notifications, public.broadcast_notification_recipients to service_role;

create or replace function public.admin_preview_broadcast_notification(p_actor_id uuid)
returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_role text;
begin
  select role into v_role from public.admin_staff_roles where user_id=p_actor_id;
  if coalesce(v_role,'') <> 'super_admin' then raise exception 'Super Admin required'; end if;
  return (select count(*)::integer from auth.users);
end $$;
revoke all on function public.admin_preview_broadcast_notification(uuid) from public,anon,authenticated;
grant execute on function public.admin_preview_broadcast_notification(uuid) to service_role;

create or replace function public.admin_send_broadcast_notification(
  p_actor_id uuid,p_title text,p_message text,p_idempotency_key uuid,p_expected_recipient_count integer
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_role text; v_id uuid; v_count integer; v_existing_count integer;
begin
  if char_length(btrim(coalesce(p_title,''))) not between 1 and 120 then raise exception 'Invalid notification title'; end if;
  if char_length(btrim(coalesce(p_message,''))) not between 1 and 2000 then raise exception 'Invalid notification message'; end if;
  if p_idempotency_key is null then raise exception 'Idempotency key required'; end if;
  select role into v_role from public.admin_staff_roles where user_id=p_actor_id;
  if coalesce(v_role,'') <> 'super_admin' then raise exception 'Super Admin required'; end if;

  -- Serialize sends per actor so concurrent clicks cannot bypass the cooldown.
  perform pg_advisory_xact_lock(hashtextextended('admin-broadcast:' || p_actor_id::text,0));
  select id,recipient_count into v_id,v_existing_count
    from public.broadcast_notifications where created_by=p_actor_id and idempotency_key=p_idempotency_key;
  if v_id is not null then
    return jsonb_build_object('notificationId',v_id,'recipientCount',v_existing_count,'duplicate',true);
  end if;
  if exists(select 1 from public.broadcast_notifications where created_by=p_actor_id and created_at > clock_timestamp()-interval '5 minutes') then
    raise exception 'Broadcast rate limit exceeded; wait five minutes before sending another broadcast';
  end if;

  insert into public.broadcast_notifications(created_by,idempotency_key,title,message,recipient_count)
  values(p_actor_id,p_idempotency_key,btrim(p_title),btrim(p_message),0) returning id into v_id;
  -- Materialize one database snapshot so the count shown in the dialog and the
  -- exact audience captured for this send cannot diverge during concurrent signups.
  with audience as materialized (select id from auth.users),
  inserted as (
    insert into public.broadcast_notification_recipients(broadcast_id,user_id)
      select v_id,audience.id from audience returning 1
  ) select count(*)::integer into v_count from inserted;
  if v_count=0 then raise exception 'No registered users to notify'; end if;
  if p_expected_recipient_count is null or p_expected_recipient_count<>v_count then
    raise exception 'Recipient count changed; refresh the preview and confirm again';
  end if;
  update public.broadcast_notifications set recipient_count=v_count where id=v_id;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values,outcome)
  values(p_actor_id,'super_admin','broadcast_notification_sent','broadcast',v_id::text,
    'Broadcast in-app notification: ' || left(btrim(p_title),120),
    jsonb_build_object('notification_id',v_id,'title',btrim(p_title),'recipient_count',v_count,'idempotency_key',p_idempotency_key), 'success');
  return jsonb_build_object('notificationId',v_id,'recipientCount',v_count,'duplicate',false);
end $$;
revoke all on function public.admin_send_broadcast_notification(uuid,text,text,uuid,integer) from public,anon,authenticated;
grant execute on function public.admin_send_broadcast_notification(uuid,text,text,uuid,integer) to service_role;

create or replace function public.admin_mark_broadcast_notification_read(p_user_id uuid,p_broadcast_id uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  update public.broadcast_notification_recipients set read_at=coalesce(read_at,clock_timestamp())
    where user_id=p_user_id and broadcast_id=p_broadcast_id;
  return found;
end $$;
revoke all on function public.admin_mark_broadcast_notification_read(uuid,uuid) from public,anon,authenticated;
grant execute on function public.admin_mark_broadcast_notification_read(uuid,uuid) to service_role;
