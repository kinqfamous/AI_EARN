\set ON_ERROR_STOP on
begin;
set local search_path=pg_catalog,public,extensions,game_private;
create function pg_temp.check(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAIL: %',label;end if;end$$;
create function pg_temp.supply() returns numeric language sql as $$
 select coalesce((select sum(available_diamonds::numeric+reserved_diamonds) from diamond_wallets),0)
 +(select equity::numeric+claimable+withdrawals from diamond_flip_pool)
 +(select coalesce(sum(burned_delta),0) from diamond_flip_ledger)
$$;
insert into auth.users values('81111111-1111-4111-8111-111111111111'),('82222222-2222-4222-8222-222222222222'),('83333333-3333-4333-8333-333333333333'),('84444444-4444-4444-8444-444444444444');
insert into diamond_wallets(user_id,available_diamonds) select id,10000 from auth.users;
update diamond_flip_config set state='active',audience='everyone';
select diamond_flip_accept_terms(id,(select terms_version from diamond_flip_config where id=1)) from auth.users;

-- Neither the schema nor a missing preference should turn the default off.
insert into diamond_flip_positions(user_id) values('84444444-4444-4444-8444-444444444444');
select pg_temp.check((select auto_reinvest from diamond_flip_positions where user_id='84444444-4444-4444-8444-444444444444'),'database column defaults ON');
select pg_temp.check((diamond_flip_snapshot('81111111-1111-4111-8111-111111111111')->'position'->>'autoReinvest')='true','new user without a preference receives ON');
select pg_temp.check(not exists(select 1 from diamond_flip_positions where user_id='81111111-1111-4111-8111-111111111111'),'reading the default does not create or modify a preference');

-- Omitted RPC preference uses the same ON default; explicit OFF remains OFF.
select diamond_flip_liquidity(p_user=>'81111111-1111-4111-8111-111111111111',p_key=>gen_random_uuid(),p_action=>'deposit',p_amount=>1000,p_allow=>true);
select diamond_flip_liquidity('82222222-2222-4222-8222-222222222222',gen_random_uuid(),'deposit',1000,false,true);
select pg_temp.check((select auto_reinvest from diamond_flip_positions where user_id='81111111-1111-4111-8111-111111111111'),'first default deposit persists ON');
select pg_temp.check((diamond_flip_snapshot('82222222-2222-4222-8222-222222222222')->'position'->>'autoReinvest')='false','explicit saved OFF survives a fresh snapshot');
select pg_temp.check((diamond_flip_snapshot('82222222-2222-4222-8222-222222222222')->'position'->>'autoReinvest')='false','repeated account reads do not reset OFF');

-- Generate genuine synthetic pool gains through the normal accepted-settlement path.
create function pg_temp.reinvestment_loss() returns void language plpgsql as $$
declare u uuid:='83333333-3333-4333-8333-333333333333'; f uuid; seed bytea; side text; supply numeric;
begin
 update diamond_flip_flips set accepted_at=clock_timestamp()-interval '3 seconds' where user_id=u and status='completed';
 f:=(diamond_flip_prepare(u,true)->>'id')::uuid;
 select s.seed into seed from game_private.diamond_flip_seeds s where s.flip_id=f;
 side:=case when get_byte(extensions.hmac(convert_to('diamond-flip:v1:'||f||':'||repeat('ab',32),'UTF8'),seed,'sha256'),0)&1=0 then 'tails' else 'heads' end;
 supply:=pg_temp.supply();
 perform diamond_flip_accept(u,f,10,side,repeat('ab',32),true,false,1000);
 perform diamond_flip_finalize(f);
 perform pg_temp.check((select payout=0 and net_wager=9 from diamond_flip_flips where id=f),'synthetic losing wager adds the existing net amount to the pool');
 perform pg_temp.check(pg_temp.supply()=supply and game_private.diamond_flip_reconciled(),'mode accounting preserves supply and reconciliation');
end$$;
select pg_temp.reinvestment_loss();
select pg_temp.check((select claimable=0 and shares=1000 from diamond_flip_positions where user_id='81111111-1111-4111-8111-111111111111'),'ON keeps all gains invested without redeeming shares');
select pg_temp.check((diamond_flip_snapshot('81111111-1111-4111-8111-111111111111')->'position'->>'value')::bigint>1000,'ON compounds the position value');
select pg_temp.check((select claimable=4 and shares<1000 from diamond_flip_positions where user_id='82222222-2222-4222-8222-222222222222'),'OFF segregates only the realized whole-diamond gain');

-- Changing mode affects future gains only, with no retroactive transfer or fee.
do $$declare u uuid:='82222222-2222-4222-8222-222222222222'; k uuid:=gen_random_uuid(); before_position jsonb; before_pool jsonb; before_supply numeric;begin
 select to_jsonb(q)-'auto_reinvest' into before_position from diamond_flip_positions q where user_id=u;
 select to_jsonb(p) into before_pool from diamond_flip_pool p where id=1;
 before_supply:=pg_temp.supply();
 perform diamond_flip_liquidity(u,k,'mode',0,true,false);
 perform diamond_flip_liquidity(u,k,'mode',0,true,false);
 perform pg_temp.check((select to_jsonb(q)-'auto_reinvest'=before_position and auto_reinvest from diamond_flip_positions q where user_id=u),'enabling ON preserves segregated profits, shares and all other position totals');
 perform pg_temp.check((select to_jsonb(p)=before_pool from diamond_flip_pool p where id=1) and pg_temp.supply()=before_supply,'preference saves do not move pool funds or burn fees');
 perform pg_temp.check((select count(*)=1 from diamond_flip_ledger where user_id=u and operation_key='liquidity:'||k),'duplicate preference save creates one audit event');
 perform pg_temp.check((diamond_flip_snapshot(u)->'position'->>'autoReinvest')='true','saved ON is returned on a fresh account read');
 perform diamond_flip_liquidity(u,gen_random_uuid(),'mode',0,false,false);
 perform diamond_flip_liquidity(u,k,'mode',0,true,false);
 perform pg_temp.check((diamond_flip_snapshot(u)->'position'->>'autoReinvest')='false','replaying an older successful save does not overwrite the latest OFF preference');
 perform diamond_flip_liquidity(u,gen_random_uuid(),'mode',0,true,false);
end$$;
select pg_temp.reinvestment_loss();
select pg_temp.check((select claimable=4 from diamond_flip_positions where user_id='82222222-2222-4222-8222-222222222222'),'ON compounds future gains without reinvesting previously segregated profits');
select diamond_flip_liquidity('81111111-1111-4111-8111-111111111111',gen_random_uuid(),'mode',0,false,false);
select pg_temp.check((select claimable=0 from diamond_flip_positions where user_id='81111111-1111-4111-8111-111111111111'),'switching OFF does not retroactively segregate past reinvested gains');
select pg_temp.reinvestment_loss();
select pg_temp.check((select claimable>0 and not auto_reinvest from diamond_flip_positions where user_id='81111111-1111-4111-8111-111111111111'),'saved OFF segregates subsequent eligible gains');
select pg_temp.check((select claimable=4 and auto_reinvest from diamond_flip_positions where user_id='82222222-2222-4222-8222-222222222222'),'other user preference and earlier claimable profits are preserved');
select pg_temp.check((diamond_flip_snapshot('81111111-1111-4111-8111-111111111111')->'position'->>'autoReinvest')='false','saved OFF remains authoritative on subsequent account loads');
select pg_temp.check(game_private.diamond_flip_reconciled(),'all default and preference scenarios remain reconciled');
rollback;
\echo Reinvestment defaults, persistent ON/OFF preferences and prospective profit accounting passed.
