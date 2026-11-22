-- Build a real pre-cutover receipt and an opening carry via the legacy settlement RPC.
begin;
create table public.test_fractional_opening(spin_id uuid primary key,request_id uuid,user_id uuid,receipt jsonb);
insert into auth.users(id,email,email_confirmed_at)
values ('77777777-7777-4777-8777-777777777777','old-spin@example.test',now());
insert into public.diamond_wallets(user_id,available_diamonds)
values ('77777777-7777-4777-8777-777777777777',1000);
select public.stake_manage('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'diamond_spin','deposit',true,2000);
update game_private.diamond_spin_settings set state='active';
select public.diamond_spin_accept_terms('77777777-7777-4777-8777-777777777777');
insert into game_private.diamond_spin_entitlements(id,user_id,kind,denomination,source,source_id,ordinal)
values ('88888888-8888-4888-8888-888888888888','77777777-7777-4777-8777-777777777777','free',10,'admin',gen_random_uuid(),1);
create temp table saved_spin_grid as
select pg_get_functiondef('game_private.diamond_spin_grid(integer)'::regprocedure) body;
create or replace function game_private.diamond_spin_grid(p_version integer)
returns smallint[] language sql volatile strict as $$
  select array[1,1,1,2,3,5,2,4,5,3,2,3,5,4,1]::smallint[]
$$;
select public.diamond_spin_play('77777777-7777-4777-8777-777777777777',
  '99999999-9999-4999-8999-999999999999',null,'88888888-8888-4888-8888-888888888888',true);
insert into public.test_fractional_opening
select id,request_id,user_id,to_jsonb(r) from game_private.diamond_spin_results r
where request_id='99999999-9999-4999-8999-999999999999';
do $$begin execute (select body from saved_spin_grid); end$$;
drop table saved_spin_grid;
commit;
