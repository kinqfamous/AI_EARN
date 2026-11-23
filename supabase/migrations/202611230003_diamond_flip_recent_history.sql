begin;

create index if not exists diamond_flip_recent_public_history
  on public.diamond_flip_flips (created_at desc, id desc)
  where status in ('accepted', 'completed');

create or replace function public.diamond_flip_recent_history_page(
  p_cursor_at timestamptz default null,
  p_cursor_id uuid default null
) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  v_page jsonb;
  v_has_more boolean;
  v_cursor jsonb;
begin
  if (p_cursor_at is null) <> (p_cursor_id is null) then
    raise exception 'Invalid Diamond Flip history cursor';
  end if;

  with page as (
    select f.id, f.status, f.wager, f.fee, f.payout, f.outcome, f.created_at,
      public.mask_public_username(coalesce(p.username, 'user')) as username
    from public.diamond_flip_flips f
    left join public.profiles p on p.user_id = f.user_id
    where f.status in ('accepted', 'completed')
      and (p_cursor_at is null or (f.created_at, f.id) < (p_cursor_at, p_cursor_id))
    order by f.created_at desc, f.id desc
    limit 11
  ), visible as (
    select * from page order by created_at desc, id desc limit 10
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'id', id,
      'username', username,
      'game', 'Diamond Flip',
      'wager', wager::text,
      'fee', fee::text,
      'status', status,
      'outcome', case when status = 'completed' then outcome else null end,
      'payout', case when status = 'completed' then payout::text else null end,
      'netResult', case when status = 'completed' then (payout - wager)::text else null end,
      'createdAt', created_at
    ) order by created_at desc, id desc), '[]'::jsonb),
    (select count(*) > 10 from page),
    (select jsonb_build_object('createdAt', created_at, 'id', id)
      from visible order by created_at asc, id asc limit 1 offset 9)
  into v_page, v_has_more, v_cursor
  from visible;

  return jsonb_build_object('results', v_page, 'hasMore', v_has_more, 'nextCursor', v_cursor);
end
$$;

revoke all on function public.diamond_flip_recent_history_page(timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.diamond_flip_recent_history_page(timestamptz, uuid) to service_role;

commit;
