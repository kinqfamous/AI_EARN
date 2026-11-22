-- Private account feedback with explicit separation between user content and
-- internal staff notes. No public publication surface or consent is provided.
begin;

create table public.feedback_submissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete restrict,
  request_key uuid not null,
  category text not null check (category in ('experience','suggestion','issue')),
  title text,
  description text not null check (length(description) between 1 and 1500),
  rating smallint check (rating between 1 and 5),
  affected_area text check (affected_area is null or affected_area in ('Chat','Withdrawals','Subscriptions','Earn More','Account')),
  status text not null default 'submitted' check (status in ('submitted','under_review','resolved')),
  public_consent_at timestamptz,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, request_key),
  check (published_at is null or public_consent_at is not null),
  check ((category = 'experience' and rating between 1 and 5 and title is null and length(description) between 20 and 1500 and affected_area is null)
      or (category = 'suggestion' and rating is null and (title is null or length(title) between 1 and 120) and affected_area is null)
      or (category = 'issue' and rating is null and title is not null and length(title) between 1 and 120))
);
create index feedback_submissions_user_created on public.feedback_submissions(user_id, created_at desc, id desc);
create index feedback_submissions_admin_queue on public.feedback_submissions(status, category, created_at desc, id desc);
alter table public.feedback_submissions enable row level security;
revoke all on public.feedback_submissions from public, anon, authenticated;
grant select on public.feedback_submissions to authenticated;
grant select, insert, update on public.feedback_submissions to service_role;
create policy feedback_users_read_own on public.feedback_submissions
  for select to authenticated using (auth.uid() = user_id);

create table public.feedback_admin_notes (
  id uuid primary key default gen_random_uuid(),
  feedback_id uuid not null references public.feedback_submissions(id) on delete restrict,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  note text not null check (length(note) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index feedback_admin_notes_feedback_created on public.feedback_admin_notes(feedback_id, created_at desc);
alter table public.feedback_admin_notes enable row level security;
revoke all on public.feedback_admin_notes from public, anon, authenticated;
grant select, insert on public.feedback_admin_notes to service_role;

create function public.capture_feedback_admin_notification()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  insert into public.admin_notification_events(category,event_key)
  values ('feedback','feedback:'||new.id::text)
  on conflict (category,event_key) do nothing;
  return new;
end $$;
revoke all on function public.capture_feedback_admin_notification() from public, anon, authenticated;
drop trigger if exists feedback_submission_admin_notification on public.feedback_submissions;
create trigger feedback_submission_admin_notification after insert on public.feedback_submissions
  for each row execute function public.capture_feedback_admin_notification();

create function public.submit_private_feedback(
  p_user_id uuid, p_request_key uuid, p_category text, p_title text,
  p_description text, p_rating integer, p_affected_area text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_existing public.feedback_submissions%rowtype; v_id uuid;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null or p_request_key is null then raise exception 'Invalid submission'; end if;
  perform pg_advisory_xact_lock(hashtextextended('private-feedback:'||p_user_id::text,0));
  select * into v_existing from public.feedback_submissions where user_id=p_user_id and request_key=p_request_key;
  if found then return jsonb_build_object('id',v_existing.id,'createdAt',v_existing.created_at,'status',v_existing.status,'duplicate',true); end if;
  if (select count(*) from public.feedback_submissions where user_id=p_user_id and created_at > now()-interval '1 hour') >= 5 then
    raise exception 'Feedback rate limit exceeded' using errcode='P0001';
  end if;
  if p_category not in ('experience','suggestion','issue') or p_description is null or length(p_description) not between 1 and 1500 then raise exception 'Invalid feedback'; end if;
  if p_category='experience' and (p_rating not between 1 and 5 or p_title is not null or length(p_description) not between 20 and 1500 or p_affected_area is not null) then raise exception 'Invalid review'; end if;
  if p_category='suggestion' and (p_rating is not null or (p_title is not null and length(p_title) not between 1 and 120) or p_affected_area is not null) then raise exception 'Invalid suggestion'; end if;
  if p_category='issue' and (p_rating is not null or p_title is null or length(p_title) not between 1 and 120 or (p_affected_area is not null and p_affected_area not in ('Chat','Withdrawals','Subscriptions','Earn More','Account'))) then raise exception 'Invalid issue report'; end if;
  insert into public.feedback_submissions(user_id,request_key,category,title,description,rating,affected_area)
  values(p_user_id,p_request_key,p_category,p_title,p_description,p_rating,p_affected_area)
  returning id,created_at,status into v_id, v_existing.created_at, v_existing.status;
  return jsonb_build_object('id',v_id,'createdAt',v_existing.created_at,'status',v_existing.status,'duplicate',false);
end $$;
revoke all on function public.submit_private_feedback(uuid,uuid,text,text,text,integer,text) from public, anon, authenticated;
grant execute on function public.submit_private_feedback(uuid,uuid,text,text,text,integer,text) to service_role;

create function public.admin_feedback_queue(
  p_actor_id uuid, p_category text default null, p_status text default null,
  p_limit integer default 20, p_offset integer default 0
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public, auth as $$
declare v_role text; v_total bigint; v_items jsonb;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  select role into v_role from public.admin_staff_roles where user_id=p_actor_id;
  if coalesce(v_role,'') <> 'super_admin' then raise exception 'Super administrator required'; end if;
  if p_limit not between 1 and 50 or p_offset < 0 or (p_category is not null and p_category not in ('experience','suggestion','issue')) or (p_status is not null and p_status not in ('submitted','under_review','resolved')) then raise exception 'Invalid query'; end if;
  select count(*) into v_total from public.feedback_submissions f where (p_category is null or f.category=p_category) and (p_status is null or f.status=p_status);
  select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc,q.id desc),'[]'::jsonb) into v_items from (
    select f.id,f.user_id,u.email,p.username,f.category,f.title,f.description,f.rating,f.affected_area,f.status,f.created_at,
      coalesce((select jsonb_agg(jsonb_build_object('note',n.note,'actorUserId',n.actor_user_id,'createdAt',n.created_at) order by n.created_at desc) from public.feedback_admin_notes n where n.feedback_id=f.id),'[]'::jsonb) notes
    from public.feedback_submissions f join auth.users u on u.id=f.user_id left join public.profiles p on p.user_id=f.user_id
    where (p_category is null or f.category=p_category) and (p_status is null or f.status=p_status)
    order by f.created_at desc,f.id desc limit p_limit offset p_offset
  ) q;
  return jsonb_build_object('items',v_items,'total',v_total);
end $$;
revoke all on function public.admin_feedback_queue(uuid,text,text,integer,integer) from public, anon, authenticated;
grant execute on function public.admin_feedback_queue(uuid,text,text,integer,integer) to service_role;

create function public.admin_update_feedback(
  p_actor_id uuid, p_feedback_id uuid, p_status text, p_note text default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_role text; v_old public.feedback_submissions%rowtype; v_new public.feedback_submissions%rowtype;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  select role into v_role from public.admin_staff_roles where user_id=p_actor_id;
  if coalesce(v_role,'') <> 'super_admin' then raise exception 'Super administrator required'; end if;
  if p_feedback_id is null or p_status not in ('submitted','under_review','resolved') or (p_note is not null and length(p_note) not between 1 and 2000) then raise exception 'Invalid update'; end if;
  select * into v_old from public.feedback_submissions where id=p_feedback_id for update;
  if not found then raise exception 'Feedback not found'; end if;
  update public.feedback_submissions set status=p_status,updated_at=now() where id=p_feedback_id returning * into v_new;
  if p_note is not null then insert into public.feedback_admin_notes(feedback_id,actor_user_id,note) values(p_feedback_id,p_actor_id,p_note); end if;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values)
  values(p_actor_id,'super_admin','feedback_moderated','feedback_submission',p_feedback_id::text,
    'Feedback status updated',jsonb_build_object('status',v_old.status),jsonb_build_object('status',v_new.status,'internalNoteAdded',p_note is not null));
  return jsonb_build_object('id',v_new.id,'status',v_new.status,'updatedAt',v_new.updated_at);
end $$;
revoke all on function public.admin_update_feedback(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.admin_update_feedback(uuid,uuid,text,text) to service_role;

-- Extend the existing per-staff unread queue. Feedback is visible to the
-- primary admin only; moderator counts remain zero and moderators cannot mark it.
alter table public.admin_notification_events drop constraint admin_notification_events_category_check;
alter table public.admin_notification_events add constraint admin_notification_events_category_check
  check(category in ('withdrawals','payments','socialTasks','prediction','communityTasks','feedback'));

create or replace function public.admin_navigation_notification_counts(p_actor_id uuid)
returns jsonb language plpgsql set search_path = pg_catalog, public as $$
declare v_role text; v_can_review_withdrawals boolean; v_counts jsonb;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  select role into v_role from public.admin_staff_roles where user_id=p_actor_id;
  if v_role not in ('super_admin','moderator') then raise exception 'Administrator required'; end if;
  select coalesce((select can_review from public.withdrawal_admins where user_id=p_actor_id),false) into v_can_review_withdrawals;
  select jsonb_build_object(
    'withdrawals',case when v_can_review_withdrawals then (select count(*) from public.admin_notification_events e where e.category='withdrawals' and not exists(select 1 from public.admin_notification_reads r where r.event_id=e.id and r.admin_user_id=p_actor_id)) else 0 end,
    'payments',(select count(*) from public.admin_notification_events e where e.category='payments' and not exists(select 1 from public.admin_notification_reads r where r.event_id=e.id and r.admin_user_id=p_actor_id)),
    'socialTasks',case when v_role='super_admin' then (select count(*) from public.admin_notification_events e where e.category='socialTasks' and not exists(select 1 from public.admin_notification_reads r where r.event_id=e.id and r.admin_user_id=p_actor_id)) else 0 end,
    'prediction',case when v_role='super_admin' then (select count(*) from public.admin_notification_events e where e.category='prediction' and not exists(select 1 from public.admin_notification_reads r where r.event_id=e.id and r.admin_user_id=p_actor_id)) else 0 end,
    'communityTasks',(select count(*) from public.admin_notification_events e where e.category='communityTasks' and not exists(select 1 from public.admin_notification_reads r where r.event_id=e.id and r.admin_user_id=p_actor_id)),
    'feedback',case when v_role='super_admin' then (select count(*) from public.admin_notification_events e where e.category='feedback' and not exists(select 1 from public.admin_notification_reads r where r.event_id=e.id and r.admin_user_id=p_actor_id)) else 0 end
  ) into v_counts;
  return v_counts;
end $$;
revoke all on function public.admin_navigation_notification_counts(uuid) from public, anon, authenticated;
grant execute on function public.admin_navigation_notification_counts(uuid) to service_role;

create or replace function public.admin_mark_navigation_notifications_read(p_actor_id uuid,p_category text)
returns jsonb language plpgsql set search_path = pg_catalog, public as $$
declare v_role text; v_can_review_withdrawals boolean;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_category not in ('withdrawals','payments','socialTasks','prediction','communityTasks','feedback') then raise exception 'Invalid notification category'; end if;
  select role into v_role from public.admin_staff_roles where user_id=p_actor_id;
  if v_role not in ('super_admin','moderator') then raise exception 'Administrator required'; end if;
  if p_category in ('socialTasks','prediction','feedback') and v_role<>'super_admin' then raise exception 'Super administrator required'; end if;
  if p_category='withdrawals' then
    select coalesce((select can_review from public.withdrawal_admins where user_id=p_actor_id),false) into v_can_review_withdrawals;
    if not v_can_review_withdrawals then raise exception 'Withdrawal review permission required'; end if;
  end if;
  insert into public.admin_notification_reads(event_id,admin_user_id)
    select e.id,p_actor_id from public.admin_notification_events e where e.category=p_category
      and not exists(select 1 from public.admin_notification_reads r where r.event_id=e.id and r.admin_user_id=p_actor_id)
    on conflict(event_id,admin_user_id) do nothing;
  return public.admin_navigation_notification_counts(p_actor_id);
end $$;
revoke all on function public.admin_mark_navigation_notifications_read(uuid,text) from public, anon, authenticated;
grant execute on function public.admin_mark_navigation_notifications_read(uuid,text) to service_role;

notify pgrst,'reload schema';
commit;
