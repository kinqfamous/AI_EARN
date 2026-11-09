-- One-time social tasks. All writes are service-role RPCs; user reads are owner scoped.
create table if not exists public.social_tasks (
 id text primary key,
 title text not null,
 description text not null,
 reward_diamonds bigint not null check (reward_diamonds > 0),
 minimum_followers integer not null check (minimum_followers >= 0),
 is_open boolean not null default false,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
insert into public.social_tasks(id,title,description,reward_diamonds,minimum_followers,is_open)
values ('x_follow_promote','Follow & Promote AI EARN','Follow AI EARN on X, publish a post and earn diamonds.',10,100,true)
on conflict (id) do nothing;

create table if not exists public.social_task_submissions (
 id uuid primary key default gen_random_uuid(),
 task_id text not null references public.social_tasks(id) on delete restrict,
 user_id uuid not null references auth.users(id) on delete restrict,
 post_id text not null check (post_id ~ '^[1-9][0-9]{0,29}$'),
 post_url text not null,
 x_username text check (x_username is null or x_username ~ '^[A-Za-z0-9_]{1,15}$'),
 confirmed_follow boolean not null check (confirmed_follow),
 confirmed_post boolean not null check (confirmed_post),
 reward_diamonds bigint not null check (reward_diamonds > 0),
 status text not null default 'pending' check (status in ('pending','approved','rejected')),
 submitted_at timestamptz not null default now(),
 reviewed_at timestamptz,
 reviewed_by uuid references auth.users(id) on delete restrict,
 rejection_reason text,
 reward_adjustment_id uuid unique references public.admin_reward_adjustments(id) on delete restrict,
 unique(task_id,user_id),
 unique(task_id,post_id),
 check ((status='pending' and reviewed_at is null and reviewed_by is null and reward_adjustment_id is null and rejection_reason is null)
   or (status='approved' and reviewed_at is not null and reviewed_by is not null and reward_adjustment_id is not null and rejection_reason is null)
   or (status='rejected' and reviewed_at is not null and reviewed_by is not null and reward_adjustment_id is null))
);
create index if not exists social_task_submissions_status_time on public.social_task_submissions(task_id,status,submitted_at desc);
create index if not exists social_task_submissions_user on public.social_task_submissions(user_id,submitted_at desc);
alter table public.social_tasks enable row level security;
alter table public.social_task_submissions enable row level security;
revoke all on public.social_tasks,public.social_task_submissions from anon,authenticated;
grant select on public.social_tasks,public.social_task_submissions to authenticated;
grant select,insert,update on public.social_tasks,public.social_task_submissions to service_role;
create policy "users read social task definitions" on public.social_tasks for select to authenticated using (true);
create policy "users read own social submissions" on public.social_task_submissions for select to authenticated using (auth.uid()=user_id);

create or replace function public.social_submission_guard() returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 if tg_op='DELETE' then raise exception 'Social submissions cannot be deleted'; end if;
 if old.task_id is distinct from new.task_id or old.user_id is distinct from new.user_id or
    old.post_id is distinct from new.post_id or old.post_url is distinct from new.post_url or
    old.x_username is distinct from new.x_username or old.confirmed_follow is distinct from new.confirmed_follow or
    old.confirmed_post is distinct from new.confirmed_post or old.reward_diamonds is distinct from new.reward_diamonds or
    old.submitted_at is distinct from new.submitted_at then raise exception 'Social submission evidence is immutable'; end if;
 if old.status <> 'pending' or new.status not in ('approved','rejected') then raise exception 'Social review is final'; end if;
 return new;
end $$;
create trigger social_submission_immutable before update or delete on public.social_task_submissions
for each row execute function public.social_submission_guard();

create or replace function public.social_submit(p_user_id uuid,p_task_id text,p_post_id text,p_post_url text,p_x_username text,p_follow boolean,p_post boolean)
returns public.social_task_submissions language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_task public.social_tasks%rowtype; v_submission public.social_task_submissions%rowtype;
begin
 if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
 select * into v_task from public.social_tasks where id=p_task_id for share;
 if not found or not v_task.is_open then raise exception 'Task currently closed'; end if;
 if p_user_id is null or p_follow is distinct from true or p_post is distinct from true or
    p_post_id !~ '^[1-9][0-9]{0,29}$' or (p_x_username is not null and p_x_username !~ '^[A-Za-z0-9_]{1,15}$') or
    p_post_url is distinct from ('https://x.com/'||coalesce(p_x_username,'i')||'/status/'||p_post_id) then raise exception 'Invalid submission'; end if;
 insert into public.social_task_submissions(task_id,user_id,post_id,post_url,x_username,confirmed_follow,confirmed_post,reward_diamonds)
 values(p_task_id,p_user_id,p_post_id,p_post_url,p_x_username,true,true,v_task.reward_diamonds) returning * into v_submission;
 insert into public.user_notifications(recipient_user_id,title,message)
 values(p_user_id,'X Social Task','Your X task has been submitted for manual review.');
 return v_submission;
end $$;
revoke all on function public.social_submit(uuid,text,text,text,text,boolean,boolean) from public,anon,authenticated;
grant execute on function public.social_submit(uuid,text,text,text,text,boolean,boolean) to service_role;

create or replace function public.social_set_open(p_actor uuid,p_task_id text,p_open boolean)
returns public.social_tasks language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_task public.social_tasks%rowtype; v_old boolean;
begin
 if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 if p_open is null then raise exception 'Invalid task state'; end if;
 select is_open into v_old from public.social_tasks where id=p_task_id for update;
 if not found then raise exception 'Task not found'; end if;
 if v_old is distinct from p_open then
  update public.social_tasks set is_open=p_open,updated_at=now() where id=p_task_id returning * into v_task;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values)
  values(p_actor,'super_admin','social_task_availability','social_task',p_task_id,
    case when p_open then 'Opened social task' else 'Closed social task' end,
    jsonb_build_object('is_open',v_old),jsonb_build_object('is_open',p_open));
 else select * into v_task from public.social_tasks where id=p_task_id; end if;
 return v_task;
end $$;
revoke all on function public.social_set_open(uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.social_set_open(uuid,text,boolean) to service_role;

create or replace function public.social_review(p_actor uuid,p_submission_id uuid,p_action text,p_reason text default null)
returns public.social_task_submissions language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_submission public.social_task_submissions%rowtype; v_adjustment uuid;
begin
 if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 if p_action not in ('approve','reject') then raise exception 'Invalid review action'; end if;
 select * into v_submission from public.social_task_submissions where id=p_submission_id for update;
 if not found then raise exception 'Submission not found'; end if;
 if v_submission.status <> 'pending' then raise exception 'Submission already reviewed'; end if;
 if p_action='approve' then
  -- This existing function writes the immutable adjustment, credits the wallet, and audits in this same transaction.
  v_adjustment := public.admin_adjust_diamonds(p_actor,v_submission.user_id,v_submission.reward_diamonds,
    'support_compensation','Social task reward: '||v_submission.task_id||' submission '||v_submission.id,v_submission.id);
  update public.social_task_submissions set status='approved',reviewed_by=p_actor,reviewed_at=now(),reward_adjustment_id=v_adjustment
  where id=p_submission_id returning * into v_submission;
  insert into public.user_notifications(recipient_user_id,created_by,title,message)
  values(v_submission.user_id,p_actor,'X Social Task','Congratulations! Your X Social Task has been approved, and 10 diamonds have been added to your balance.');
 else
  if char_length(coalesce(p_reason,''))>1000 then raise exception 'Rejection reason too long'; end if;
  update public.social_task_submissions set status='rejected',reviewed_by=p_actor,reviewed_at=now(),rejection_reason=nullif(btrim(p_reason),'')
  where id=p_submission_id returning * into v_submission;
  insert into public.user_notifications(recipient_user_id,created_by,title,message)
  values(v_submission.user_id,p_actor,'X Social Task','Your X Social Task was not approved. Check your task status for details.');
 end if;
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
 values(p_actor,'super_admin','social_task_'||p_action,'social_task_submission',p_submission_id::text,
   case when p_action='reject' then coalesce(nullif(btrim(p_reason),''),'Rejected after manual review') else 'Approved after manual review' end,
   jsonb_build_object('task_id',v_submission.task_id,'user_id',v_submission.user_id,'reward_diamonds',case when p_action='approve' then v_submission.reward_diamonds else 0 end,'adjustment_id',v_adjustment));
 return v_submission;
end $$;
revoke all on function public.social_review(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.social_review(uuid,uuid,text,text) to service_role;

create or replace function public.social_task_report(p_task_id text) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
  'total',count(*),
  'pending',count(*) filter(where status='pending'),
  'approved',count(*) filter(where status='approved'),
  'rejected',count(*) filter(where status='rejected'),
  'awarded',coalesce(sum(reward_diamonds) filter(where status='approved'),0)::text)
 from public.social_task_submissions where task_id=p_task_id;
$$;
revoke all on function public.social_task_report(text) from public,anon,authenticated;
grant execute on function public.social_task_report(text) to service_role;
