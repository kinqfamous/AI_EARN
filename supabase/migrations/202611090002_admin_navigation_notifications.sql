-- Persistent, per-staff unread markers for actionable admin queue events.
-- This stores notification metadata only; source records are never modified.
create table if not exists public.admin_notification_events (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in ('withdrawals', 'payments', 'socialTasks', 'prediction')),
  event_key text not null,
  created_at timestamptz not null default now(),
  unique (category, event_key)
);
create index if not exists admin_notification_events_category_created
  on public.admin_notification_events(category, created_at desc, id);

create table if not exists public.admin_notification_reads (
  event_id uuid not null references public.admin_notification_events(id) on delete cascade,
  admin_user_id uuid not null references auth.users(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (event_id, admin_user_id)
);
alter table public.admin_notification_events enable row level security;
alter table public.admin_notification_reads enable row level security;
revoke all on public.admin_notification_events, public.admin_notification_reads from public, anon, authenticated;
grant select, insert on public.admin_notification_events to service_role;
grant select, insert on public.admin_notification_reads to service_role;

-- A single trigger captures queue entries in the same transaction as their
-- source insert. The event key is stable, and duplicate inserts are ignored.
create or replace function public.capture_admin_notification_event()
returns trigger language plpgsql set search_path = pg_catalog, public as $$
declare
  v_category text;
  v_event_key text;
begin
  if tg_table_name = 'withdrawals' then
    if new.status <> 'pending_review' then return new; end if;
    v_category := 'withdrawals';
    v_event_key := 'withdrawal:' || new.id::text;
  elsif tg_table_name = 'crypto_payments' then
    if new.status not in ('verified_awaiting_approval', 'manual_review') then return new; end if;
    v_category := 'payments';
    v_event_key := 'crypto_payment:' || new.signature;
  elsif tg_table_name = 'payment_manual_review_submissions' then
    if new.status <> 'pending' then return new; end if;
    v_category := 'payments';
    v_event_key := 'manual_payment_submission:' || new.id::text;
  elsif tg_table_name = 'social_task_submissions' then
    if new.status <> 'pending' then return new; end if;
    v_category := 'socialTasks';
    v_event_key := 'social_task_submission:' || new.id::text;
  elsif tg_table_name = 'prediction_rounds' then
    if tg_op <> 'UPDATE' or new.status <> 'settlement_failed' or old.status = 'settlement_failed' then return new; end if;
    v_category := 'prediction';
    v_event_key := 'prediction_settlement_failure:' || new.id::text;
  else
    raise exception 'Unsupported admin notification event source';
  end if;

  insert into public.admin_notification_events(category, event_key)
  values (v_category, v_event_key)
  on conflict (category, event_key) do nothing;
  return new;
end;
$$;
revoke all on function public.capture_admin_notification_event() from public, anon, authenticated;

drop trigger if exists admin_notification_withdrawal_insert on public.withdrawals;
create trigger admin_notification_withdrawal_insert
  after insert on public.withdrawals
  for each row execute function public.capture_admin_notification_event();

drop trigger if exists admin_notification_crypto_payment_insert on public.crypto_payments;
create trigger admin_notification_crypto_payment_insert
  after insert on public.crypto_payments
  for each row execute function public.capture_admin_notification_event();

drop trigger if exists admin_notification_manual_payment_insert on public.payment_manual_review_submissions;
create trigger admin_notification_manual_payment_insert
  after insert on public.payment_manual_review_submissions
  for each row execute function public.capture_admin_notification_event();

drop trigger if exists admin_notification_social_task_insert on public.social_task_submissions;
create trigger admin_notification_social_task_insert
  after insert on public.social_task_submissions
  for each row execute function public.capture_admin_notification_event();

drop trigger if exists admin_notification_prediction_failure on public.prediction_rounds;
create trigger admin_notification_prediction_failure
  after update of status on public.prediction_rounds
  for each row execute function public.capture_admin_notification_event();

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
  if p_category is null or p_category not in ('withdrawals', 'payments', 'socialTasks', 'prediction') then raise exception 'Invalid notification category'; end if;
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
