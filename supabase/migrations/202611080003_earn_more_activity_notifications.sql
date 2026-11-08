-- Per-user viewing state for currently available Earn More opportunities.
-- The key includes an explicit content version so a future task can publish a
-- new version without making edits to an already viewed task unread again.
create table public.earn_more_activity_views (
  user_id uuid not null references auth.users(id) on delete cascade,
  activity_id text not null references public.earn_activities(id) on delete cascade,
  item_id text not null,
  content_version text not null default '1' check (char_length(content_version) between 1 and 100),
  viewed_at timestamptz not null default clock_timestamp(),
  primary key (user_id, activity_id, item_id, content_version)
);

alter table public.earn_more_activity_views enable row level security;
revoke all on public.earn_more_activity_views from public, anon, authenticated;
grant select, insert on public.earn_more_activity_views to service_role;

-- Mark only prediction rounds that are open for participation at this
-- statement's snapshot. A later round cannot be cleared by this request.
create or replace function public.earn_more_mark_prediction_viewed(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare marked_count integer;
begin
  if p_user_id is null then raise exception 'Authenticated user required'; end if;
  if not exists (
    select 1 from public.earn_activities a
    join public.prediction_config c on c.id = 1
    where a.id = 'predict_number' and a.enabled and c.enabled
  ) then return 0; end if;

  insert into public.earn_more_activity_views(user_id, activity_id, item_id, content_version)
  select p_user_id, 'predict_number', r.id::text, '1'
  from public.prediction_rounds r
  where r.status = 'open'
    and r.opens_at <= statement_timestamp()
    and r.closes_at > statement_timestamp()
    and r.pool < r.max_pool
  on conflict (user_id, activity_id, item_id, content_version) do nothing;

  get diagnostics marked_count = row_count;
  return marked_count;
end;
$$;

revoke all on function public.earn_more_mark_prediction_viewed(uuid) from public, anon, authenticated;
grant execute on function public.earn_more_mark_prediction_viewed(uuid) to service_role;
