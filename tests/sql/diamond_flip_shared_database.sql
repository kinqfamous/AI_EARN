\set ON_ERROR_STOP on
begin;
set local search_path=pg_catalog,public,game_private;
create function pg_temp.check(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAIL: %',label;end if;end$$;
insert into auth.users values('71111111-1111-4111-8111-111111111111'),('72222222-2222-4222-8222-222222222222'),('73333333-3333-4333-8333-333333333333');
insert into admin_staff_roles values('71111111-1111-4111-8111-111111111111','super_admin');
insert into diamond_wallets(user_id,available_diamonds) select id,1000 from auth.users;
select diamond_flip_accept_terms(id,(select terms_version from diamond_flip_config where id=1)) from auth.users where id in ('71111111-1111-4111-8111-111111111111','72222222-2222-4222-8222-222222222222');
select pg_temp.check((select terms_version='2026-11-10-v2' from diamond_flip_config where id=1),'new approved terms version is current');
select pg_temp.check((select body like '%This example uses the default 10%% rate%' from diamond_flip_terms where version='2026-11-10-v2'),'variable-fee example is identified as the default rate');
select pg_temp.check(exists(select 1 from diamond_flip_terms_acceptances where user_id='79999999-9999-4999-8999-999999999999' and version='2026-11-10-fees-v2'),'historical version acceptance remains preserved');

select diamond_flip_admin('71111111-1111-4111-8111-111111111111','{"state":"active","audience":"everyone"}','Activate shared Diamond Flip testing');
select pg_temp.check(game_private.diamond_flip_state(true)='active' and game_private.diamond_flip_state(false)='active','all deployment parameters resolve the same Active state');
do $$begin
 begin perform diamond_flip_prepare('73333333-3333-4333-8333-333333333333',true,false);raise exception 'Direct wager RPC bypassed current terms';exception when others then if sqlerrm<>'Current Diamond Flip terms required' then raise;end if;end;
 begin perform diamond_flip_liquidity('73333333-3333-4333-8333-333333333333',gen_random_uuid(),'deposit',10,true,true,false);raise exception 'Direct deposit RPC bypassed current terms';exception when others then if sqlerrm<>'Current Diamond Flip terms required' then raise;end if;end;
 begin perform diamond_flip_liquidity('73333333-3333-4333-8333-333333333333',gen_random_uuid(),'mode',0,true,false,false);raise exception 'Auto-reinvestment bypassed current terms';exception when others then if sqlerrm<>'Current Diamond Flip terms required' then raise;end if;end;
end$$;
select pg_temp.check((diamond_flip_availability('72222222-2222-4222-8222-222222222222',null,true)->>'visible')='true','visible registry entry is shared without tester enrollment');
select pg_temp.check(not exists(select 1 from diamond_flip_testers where user_id='72222222-2222-4222-8222-222222222222'),'no individual tester enrollment is required');
select diamond_flip_liquidity('71111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',100,true,true,true);
do $$declare f uuid;begin
 f:=(diamond_flip_prepare('72222222-2222-4222-8222-222222222222',true,true)->>'id')::uuid;
 perform diamond_flip_accept('72222222-2222-4222-8222-222222222222',f,10,'heads',repeat('22',32),true,true,1000);
 perform pg_temp.check((select status='accepted' from diamond_flip_flips where id=f),'Active permits a valid wager regardless of deployment flag');
 perform pg_temp.check((diamond_flip_snapshot('72222222-2222-4222-8222-222222222222')->'globalStats'->>'totalDiamondsWagered')='10','global accepted original wager counted once');
 perform pg_temp.check((diamond_flip_snapshot('72222222-2222-4222-8222-222222222222')->'globalStats'->>'totalDiamondsBurned')='0','unsettled fee is not counted as burned');
 perform pg_temp.check((diamond_flip_snapshot('72222222-2222-4222-8222-222222222222')->'globalStats'->>'availableLiquidity')=(diamond_flip_snapshot('72222222-2222-4222-8222-222222222222')->'pool'->>'available'),'global available liquidity matches authoritative pool backing');
 perform set_config('diamond_flip.test_flip_id',f::text,true);
end$$;

select diamond_flip_admin('71111111-1111-4111-8111-111111111111',jsonb_build_object('state','coming_soon','launch_at',clock_timestamp()+interval '1 hour','audience','everyone'),'Schedule shared public launch');
select pg_temp.check(game_private.diamond_flip_state(true)='coming_soon' and game_private.diamond_flip_state(false)='coming_soon','Coming Soon is shared by testing alias and production');
select pg_temp.check((diamond_flip_availability('72222222-2222-4222-8222-222222222222')->>'state')='coming_soon','activity card uses the shared Coming Soon state');
do $$begin
 begin perform diamond_flip_prepare('72222222-2222-4222-8222-222222222222',true,true);raise exception 'Wager preparation bypassed Coming Soon';exception when others then if sqlerrm<>'Diamond Flip is not accepting new participation' then raise;end if;end;
 begin perform diamond_flip_liquidity('72222222-2222-4222-8222-222222222222',gen_random_uuid(),'deposit',10,true,true,true);raise exception 'Deposit bypassed Coming Soon';exception when others then if sqlerrm<>'Diamond Flip is not accepting new participation' then raise;end if;end;
end$$;
select pg_temp.check((select shares>0 from diamond_flip_positions where user_id='71111111-1111-4111-8111-111111111111'),'provider position remains intact');
select pg_temp.check((select status='accepted' from diamond_flip_flips where id=current_setting('diamond_flip.test_flip_id')::uuid),'accepted wager remains pending and recoverable');
select diamond_flip_finalize(current_setting('diamond_flip.test_flip_id')::uuid);
select pg_temp.check((select status='completed' from diamond_flip_flips where id=current_setting('diamond_flip.test_flip_id')::uuid),'accepted wager settles during Coming Soon');
select pg_temp.check((diamond_flip_snapshot('72222222-2222-4222-8222-222222222222')->'globalStats'->>'totalDiamondsWagered')='10','settlement does not double-count the original wager');
select pg_temp.check((diamond_flip_snapshot('72222222-2222-4222-8222-222222222222')->'globalStats'->>'totalDiamondsBurned')='1','only finalized trader fee is globally counted as game burn');
select pg_temp.check((diamond_flip_snapshot('72222222-2222-4222-8222-222222222222')->>'gameFeesBurned')='1','personal game-fee burns remain separate from claim fees');
select diamond_flip_liquidity('71111111-1111-4111-8111-111111111111',gen_random_uuid(),'mode',0,false,false,true);
select pg_temp.check((select not auto_reinvest from diamond_flip_positions where user_id='71111111-1111-4111-8111-111111111111'),'existing position mode remains manageable during Coming Soon');

do $$begin
 begin perform diamond_flip_admin('71111111-1111-4111-8111-111111111111','{"state":"coming_soon","launch_at":"2000-01-01T00:00:00Z"}','Reject expired launch');raise exception 'Past launch time accepted';exception when others then if sqlerrm<>'Launch time must be in the future' then raise;end if;end;
end$$;
update diamond_flip_config set launch_at=clock_timestamp()-interval '1 second' where id=1;
select pg_temp.check(game_private.diamond_flip_state(true)='active' and game_private.diamond_flip_state(false)='active','server recognizes scheduled launch without a scheduled function');
select diamond_flip_admin('71111111-1111-4111-8111-111111111111','{"state":"active"}','Clear pending launch schedule');
select pg_temp.check((select launch_at is null from diamond_flip_config where id=1),'saving Active clears automatic launch schedule');
select diamond_flip_admin('71111111-1111-4111-8111-111111111111','{"state":"paused"}','Emergency pause shared participation');
select pg_temp.check(game_private.diamond_flip_state(true)='paused' and game_private.diamond_flip_state(false)='paused','Paused is shared and overrides launch availability');
do $$begin
 begin perform diamond_flip_prepare('72222222-2222-4222-8222-222222222222',true,true);raise exception 'Paused accepted a wager';exception when others then if sqlerrm<>'Diamond Flip is not accepting new participation' then raise;end if;end;
 begin perform diamond_flip_liquidity('72222222-2222-4222-8222-222222222222',gen_random_uuid(),'deposit',10,true,true,true);raise exception 'Paused accepted a deposit';exception when others then if sqlerrm<>'Diamond Flip is not accepting new participation' then raise;end if;end;
end$$;
select pg_temp.check(not has_function_privilege('authenticated','public.diamond_flip_prepare(uuid,boolean,boolean)','EXECUTE'),'authenticated users cannot bypass trusted server context with direct wager RPC');
select pg_temp.check(not has_function_privilege('anon','public.diamond_flip_liquidity(uuid,uuid,text,bigint,boolean,boolean,boolean)','EXECUTE'),'anonymous users cannot call financial RPCs');
select pg_temp.check(game_private.diamond_flip_reconciled(),'state changes preserve ledger reconciliation');
rollback;
\echo Shared Active / Coming Soon / Paused behavior, recovery, schedule and RPC security passed.
