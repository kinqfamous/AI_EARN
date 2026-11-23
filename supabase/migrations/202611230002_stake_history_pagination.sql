begin;
create index if not exists stake_ledger_user_history_page
  on game_private.stake_ledger(user_id,created_at desc,id desc);
create index if not exists diamond_flip_ledger_user_history_page
  on public.diamond_flip_ledger(user_id,created_at desc,id desc);

create or replace function public.stake_history_page(
  p_user uuid,p_cursor_at timestamptz default null,p_cursor_source text default null,p_cursor_id text default null
) returns jsonb
language sql stable security definer set search_path=pg_catalog,public,game_private as $$
with all_history as (
  select id::text id,'stake'::text source,pool_id,created_at,event,
    equity_delta::text equity_delta,wallet_delta::text wallet_delta,game_id
  from game_private.stake_ledger where user_id=p_user
  union all
  select id::text,'flip', 'general',created_at,
    case when event_type='settlement' then 'pnl' else 'diamond_flip_'||event_type end,
    case when event_type='settlement' then general_delta else equity_delta end::text,
    available_delta::text,null::text
  from public.diamond_flip_ledger where user_id=p_user
), page as (
  select * from all_history h
  where p_cursor_at is null or (h.created_at,h.source,h.id)<(p_cursor_at,p_cursor_source,p_cursor_id)
  order by h.created_at desc,h.source desc,h.id desc limit 11
), visible as (select * from page order by created_at desc,source desc,id desc limit 10)
select jsonb_build_object(
 'records',coalesce((select jsonb_agg(jsonb_build_object('id',id,'source',source,'pool_id',pool_id,
   'created_at',created_at,'event',event,'equity_delta',equity_delta,'wallet_delta',wallet_delta,'game_id',game_id)
   order by created_at desc,source desc,id desc) from visible),'[]'::jsonb),
 'hasMore',(select count(*)>10 from page),
 'nextCursor',(select jsonb_build_object('createdAt',created_at,'source',source,'id',id)
   from visible order by created_at asc,source asc,id asc limit 1 offset 9)
)
$$;
revoke all on function public.stake_history_page(uuid,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.stake_history_page(uuid,timestamptz,text,text) to service_role;
commit;
