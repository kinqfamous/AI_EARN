-- Keep settlement running while deployment configuration disables new play.
-- The Netlify worker passes this flag on each tick; DB configuration remains
-- authoritative as a second gate.
create or replace function public.prediction_tick(p_allow_new_participation boolean default true)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r record; v_processed integer:=0; v_failed integer:=0; v_result jsonb; c public.prediction_config%rowtype;
begin
 if not pg_try_advisory_xact_lock(7011,8432) then
  return jsonb_build_object('skipped','another prediction tick is running','processed',0,'failed',0);
 end if;
 select * into c from public.prediction_config where id=1;
 for r in select id,status,closes_at from public.prediction_rounds where status in ('scheduled','open','entries_closed','settling','settlement_failed') order by created_at limit 20 loop
  begin
   if p_allow_new_participation and c.enabled and r.status='scheduled' and r.closes_at>clock_timestamp() then
    update public.prediction_rounds set status='open' where id=r.id and status='scheduled' and opens_at<=clock_timestamp();
   end if;
   if r.closes_at<=clock_timestamp() then
    v_result:=public.prediction_finalize(r.id);
    if v_result->>'status'='settlement_failed' then v_failed:=v_failed+1; else v_processed:=v_processed+1; end if;
   end if;
  exception when others then
   update public.prediction_rounds set status='settlement_failed',last_error=left(sqlerrm,500) where id=r.id and status<>'completed';
   v_failed:=v_failed+1;
  end;
 end loop;
 if p_allow_new_participation and c.enabled and c.auto_create
   and not exists(select 1 from public.prediction_rounds where status in ('scheduled','open','entries_closed','settling','settlement_failed')) then
  perform public.prediction_create_round(null,clock_timestamp());
 end if;
 return jsonb_build_object('processed',v_processed,'failed',v_failed);
end $$;
drop function if exists public.prediction_tick();
revoke all on function public.prediction_tick(boolean) from public,anon,authenticated;
grant execute on function public.prediction_tick(boolean) to service_role;

-- Small, authoritative aggregates for UI allowances and public winner pages.
create or replace function public.prediction_current_entry_count(p_user_id uuid,p_round_id uuid)
returns text language sql stable security definer set search_path=pg_catalog,public as $$
 select count(*)::text from public.prediction_entries e
 where e.user_id=p_user_id and e.round_id=p_round_id
   and exists(select 1 from public.prediction_rounds r where r.id=p_round_id and r.status in ('scheduled','open','entries_closed','settling','settlement_failed'))
$$;
revoke all on function public.prediction_current_entry_count(uuid,uuid) from public,anon,authenticated;
grant execute on function public.prediction_current_entry_count(uuid,uuid) to service_role;

create or replace function public.prediction_round_winners_page(p_round_id uuid,p_limit integer default 20,p_after_amount bigint default null,p_after_user_id uuid default null)
returns table(user_id uuid,amount text,all_claimed boolean)
language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
 if p_limit not between 1 and 50 or (p_after_amount is null)<>(p_after_user_id is null) then raise exception 'Invalid pagination'; end if;
 if not exists(select 1 from public.prediction_rounds where id=p_round_id and status='completed') then raise exception 'Result not found'; end if;
 return query
  with grouped as (
   select a.user_id,sum(a.amount)::bigint as amount,bool_and(a.claimed_at is not null) as all_claimed
   from public.prediction_allocations a where a.round_id=p_round_id group by a.user_id
  )
  select g.user_id,g.amount::text,g.all_claimed from grouped g
  where p_after_amount is null or g.amount<p_after_amount or (g.amount=p_after_amount and g.user_id>p_after_user_id)
  order by g.amount desc,g.user_id asc limit p_limit;
end $$;
revoke all on function public.prediction_round_winners_page(uuid,integer,bigint,uuid) from public,anon,authenticated;
grant execute on function public.prediction_round_winners_page(uuid,integer,bigint,uuid) to service_role;

create index if not exists prediction_allocations_round_user on public.prediction_allocations(round_id,user_id,id);
create index if not exists prediction_entries_user_round on public.prediction_entries(user_id,round_id);

-- Limit activity read acknowledgements to the exact round the client rendered.
create or replace function public.earn_more_mark_prediction_viewed(p_user_id uuid,p_round_ids uuid[])
returns integer language plpgsql security definer set search_path=''
as $$
declare marked_count integer;
begin
 if p_user_id is null then raise exception 'Authenticated user required'; end if;
 if coalesce(cardinality(p_round_ids),0)=0 then return 0; end if;
 if not exists (
  select 1 from public.earn_activities a join public.prediction_config c on c.id=1
  where a.id='predict_number' and a.enabled and c.enabled
 ) then return 0; end if;
 insert into public.earn_more_activity_views(user_id,activity_id,item_id,content_version)
 select p_user_id,'predict_number',r.id::text,'1'
 from public.prediction_rounds r
 where r.id=any(p_round_ids) and r.status='open'
   and r.opens_at<=statement_timestamp() and r.closes_at>statement_timestamp() and r.pool<r.max_pool
 on conflict(user_id,activity_id,item_id,content_version) do nothing;
 get diagnostics marked_count=row_count;
 return marked_count;
end $$;
revoke all on function public.earn_more_mark_prediction_viewed(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.earn_more_mark_prediction_viewed(uuid,uuid[]) to service_role;

-- Remove the superseded broad RPC so callers cannot continue using it.
drop function if exists public.earn_more_mark_prediction_viewed(uuid);
