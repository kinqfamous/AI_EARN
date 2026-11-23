begin;

create index if not exists stake_ledger_game_result_page
  on game_private.stake_ledger (game_id, operation_id)
  where event = 'pnl' and pool_id = 'general';

create or replace function public.stake_game_results_page(
  p_cursor_at timestamptz default null,
  p_cursor_game text default null,
  p_cursor_id uuid default null
) returns jsonb
language sql stable security definer set search_path = pg_catalog, public, game_private as $$
with results as (
  select f.id, f.user_id, f.completed_at, 'diamond_flip'::text game,
    (f.payout - f.wager)::bigint player_delta, f.payout::bigint amount
  from public.diamond_flip_flips f
  where f.status = 'completed' and f.completed_at is not null
    and exists (select 1 from game_private.stake_ledger l
      where l.event = 'pnl' and l.pool_id = 'general'
        and l.game_id = 'diamond_flip' and l.operation_id = f.id)
  union all
  select r.id, r.user_id, r.created_at, 'diamond_spin'::text game,
    (r.player_credit - r.wager)::bigint player_delta, r.player_credit::bigint amount
  from game_private.diamond_spin_results r
  where exists (select 1 from game_private.stake_ledger l
      where l.event = 'pnl' and l.pool_id = 'general'
        and l.game_id = 'diamond_spin' and l.operation_id = r.id)
), page as (
  select r.*, public.mask_public_username(coalesce(p.username, 'user')) masked_username
  from results r left join public.profiles p on p.user_id = r.user_id
  where p_cursor_at is null or (r.completed_at, r.game, r.id) < (p_cursor_at, p_cursor_game, p_cursor_id)
  order by r.completed_at desc, r.game desc, r.id desc
  limit 11
), visible as (select * from page order by completed_at desc, game desc, id desc limit 10)
select jsonb_build_object(
  'results', coalesce((select jsonb_agg(jsonb_build_object('id',id,'username',masked_username,
    'game',case game when 'diamond_flip' then 'Diamond Flip' else 'Diamond Spin' end,
    'completedAt',completed_at,'playerDelta',player_delta::text,'amount',amount::text)
    order by completed_at desc,game desc,id desc) from visible), '[]'::jsonb),
  'hasMore', (select count(*) > 10 from page),
  'nextCursor', (select jsonb_build_object('completedAt',completed_at,'game',game,'id',id)
    from visible order by completed_at asc,game asc,id asc limit 1 offset 9)
)
$$;
revoke all on function public.stake_game_results_page(timestamptz,text,uuid) from public, anon, authenticated;
grant execute on function public.stake_game_results_page(timestamptz,text,uuid) to service_role;
commit;
