-- Extend existing unread notifications rather than introducing another poller.
begin;
alter table public.admin_notification_events drop constraint admin_notification_events_category_check;
alter table public.admin_notification_events add constraint admin_notification_events_category_check check(category in ('withdrawals','payments','socialTasks','prediction','communityTasks'));
create or replace function public.admin_navigation_notification_counts(p_actor_id uuid)
returns jsonb language plpgsql set search_path = pg_catalog, public as $$
declare
  v_role text;
  v_can_review_withdrawals boolean;
  v_counts jsonb;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  select role into v_role from public.admin_staff_roles where user_id = p_actor_id;
  if v_role is null or v_role not in ('super_admin', 'moderator') then raise exception 'Administrator required'; end if;
  select coalesce((select can_review from public.withdrawal_admins where user_id = p_actor_id), false)
    into v_can_review_withdrawals;

  select jsonb_build_object(
    'withdrawals', case when v_can_review_withdrawals then (
      select count(*) from public.admin_notification_events e
      where e.category = 'withdrawals' and not exists (
        select 1 from public.admin_notification_reads r where r.event_id = e.id and r.admin_user_id = p_actor_id
      )
    ) else 0 end,
    'communityTasks', (select count(*) from public.admin_notification_events e where e.category='communityTasks' and not exists(select 1 from public.admin_notification_reads r where r.event_id=e.id and r.admin_user_id=p_actor_id)),
    'payments', (
      select count(*) from public.admin_notification_events e
      where e.category = 'payments' and not exists (
        select 1 from public.admin_notification_reads r where r.event_id = e.id and r.admin_user_id = p_actor_id
      )
    ),
    'socialTasks', case when v_role = 'super_admin' then (
      select count(*) from public.admin_notification_events e
      where e.category = 'socialTasks' and not exists (
        select 1 from public.admin_notification_reads r where r.event_id = e.id and r.admin_user_id = p_actor_id
      )
    ) else 0 end,
    'prediction', case when v_role = 'super_admin' then (
      select count(*) from public.admin_notification_events e
      where e.category = 'prediction' and not exists (
        select 1 from public.admin_notification_reads r where r.event_id = e.id and r.admin_user_id = p_actor_id
      )
    ) else 0 end
  ) into v_counts;
  return v_counts;
end;
$$;
revoke all on function public.admin_navigation_notification_counts(uuid) from public, anon, authenticated;
grant execute on function public.admin_navigation_notification_counts(uuid) to service_role;

create or replace function public.admin_mark_navigation_notifications_read(p_actor_id uuid, p_category text)
returns jsonb language plpgsql set search_path = pg_catalog, public as $$
declare
  v_role text;
  v_can_review_withdrawals boolean;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_category is null or p_category not in ('withdrawals', 'payments', 'socialTasks', 'prediction','communityTasks') then raise exception 'Invalid notification category'; end if;
  select role into v_role from public.admin_staff_roles where user_id = p_actor_id;
  if v_role is null or v_role not in ('super_admin', 'moderator') then raise exception 'Administrator required'; end if;
  if p_category in ('socialTasks', 'prediction') and v_role <> 'super_admin' then raise exception 'Super administrator required'; end if;
  if p_category = 'withdrawals' then
    select coalesce((select can_review from public.withdrawal_admins where user_id = p_actor_id), false)
      into v_can_review_withdrawals;
    if not v_can_review_withdrawals then raise exception 'Withdrawal review permission required'; end if;
  end if;

  -- INSERT ... SELECT marks only events visible in this statement's snapshot.
  -- Events committed after that snapshot remain unread even if this request
  -- overlaps their creation.
  insert into public.admin_notification_reads(event_id, admin_user_id)
  select e.id, p_actor_id
  from public.admin_notification_events e
  where e.category = p_category
    and not exists (
      select 1 from public.admin_notification_reads r
      where r.event_id = e.id and r.admin_user_id = p_actor_id
    )
  on conflict (event_id, admin_user_id) do nothing;

  return public.admin_navigation_notification_counts(p_actor_id);
end;
$$;
revoke all on function public.admin_mark_navigation_notifications_read(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_mark_navigation_notifications_read(uuid, text) to service_role;
create function campaign_private.queue_notification() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare category text; campaign_kind text; event_key text; begin
 if tg_table_name='earning_campaigns' then
  if new.kind<>'community' or new.status<>'pending_review' or old.status='pending_review' then return new; end if;
  category:='communityTasks';event_key:='community_campaign:'||new.id;
 elsif tg_table_name='community_refund_requests' then category:='communityTasks';event_key:='community_refund:'||new.campaign_id;
 else
  if new.status not in ('pending','disputed') then return new; end if;
  select kind into campaign_kind from public.earning_campaigns where id=new.campaign_id;
  category:=case when campaign_kind='community' then 'communityTasks' else 'socialTasks' end;
  event_key:='earning_submission:'||new.id||':'||new.status;
 end if;
 insert into public.admin_notification_events(category,event_key) values(category,event_key) on conflict do nothing;
 return new;
end $$;
create trigger earning_campaign_queue after update of status on public.earning_campaigns for each row execute function campaign_private.queue_notification();
create trigger earning_submission_queue after insert or update of status on public.earning_submissions for each row execute function campaign_private.queue_notification();
create trigger earning_refund_queue after insert on public.community_refund_requests for each row execute function campaign_private.queue_notification();

create function campaign_private.lifecycle_notifications() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare b uuid; n integer; begin
 if new.kind='quest' and old.first_opened_at is null and new.first_opened_at is not null then
  insert into public.broadcast_notifications(created_by,idempotency_key,title,message,recipient_count)
   values(new.mint_actor,new.id,'A new Quest is open',left(new.title||'. View the requirements in Earn More → AI EARN Tasks & Quests.',2000),0)
   on conflict(created_by,idempotency_key) do nothing returning id into b;
  if b is not null then
   insert into public.broadcast_notification_recipients(broadcast_id,user_id)
    select b,u.id from auth.users u where u.email_confirmed_at is not null and campaign_private.eligible(new,u.id,clock_timestamp());
   get diagnostics n=row_count;
   update public.broadcast_notifications set recipient_count=n where id=b;
  end if;
 end if;
 if old.status='open' and new.status='closed' then
  insert into public.user_notifications(recipient_user_id,title,message)
   select p.user_id,'Campaign closed',left(new.title||' has closed. Completed rewards and timely submissions remain available; unfinished requirements have expired.',2000)
   from public.earning_participations p where p.campaign_id=new.id;
 end if; return new;
end $$;
create trigger earning_lifecycle_notifications after update on public.earning_campaigns for each row execute function campaign_private.lifecycle_notifications();

create function public.earning_expire() returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare c public.earning_campaigns; n integer:=0; begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 for c in select * from public.earning_campaigns where status='open' and ends_at<=clock_timestamp() order by ends_at limit 100 for update skip locked loop
  update public.earning_windows set closed_at=c.ends_at where campaign_id=c.id and closed_at is null;
  update public.earning_campaigns set status='closed' where id=c.id;
  n:=n+1;
 end loop; return n;
end $$;
revoke all on function public.earning_expire() from public,anon,authenticated;
grant execute on function public.earning_expire() to service_role;
notify pgrst,'reload schema';
commit;
