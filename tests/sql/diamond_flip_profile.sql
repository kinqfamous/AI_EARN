-- Optional profiling on the newly created harness container ONLY. Rolls back all fixtures.
begin;
set local statement_timeout='90s';
explain(analyze,buffers,format json) select diamond_flip_snapshot('f1000000-0000-4000-8000-000000000001');
insert into public.diamond_flip_ledger(user_id,operation_key,event_type)
select 'f1000000-0000-4000-8000-000000000001','profile:'||i,'mode' from generate_series(1,100000)i;
analyze public.diamond_flip_ledger;
explain(analyze,buffers,format json) select diamond_flip_snapshot('f1000000-0000-4000-8000-000000000001');
explain(analyze,buffers,format json) select p.shares=t.position_shares and p.equity=t.ledger_equity
from public.diamond_flip_pool p join game_private.diamond_flip_totals t using(id) where p.id=1;
explain(analyze,buffers,format json) select coalesce(sum(equity_delta),0) from public.diamond_flip_ledger;
update public.diamond_flip_config set state='active',audience='everyone';
do $$declare i integer;u uuid;begin for i in 1..1000 loop
 u:=gen_random_uuid();insert into auth.users(id,email)values(u,'profile-'||u||'@example.invalid');
 insert into public.diamond_wallets(user_id,available_diamonds)values(u,10)on conflict(user_id)do update set available_diamonds=10;
 perform public.diamond_flip_accept_terms(u,(select terms_version from public.diamond_flip_config where id=1));
 perform public.diamond_flip_liquidity(u,gen_random_uuid(),'deposit',1,false,true);
end loop;end$$;
analyze public.diamond_flip_positions;
explain(analyze,buffers,format json) select diamond_flip_snapshot('f1000000-0000-4000-8000-000000000001');
explain(analyze,buffers,format json) select * from public.diamond_flip_positions where not auto_reinvest and shares>0 order by user_id;
explain(analyze,buffers,format json) select id from public.diamond_flip_flips where status='accepted' and next_retry_at<=statement_timestamp() order by next_retry_at,id limit 100;
rollback;
