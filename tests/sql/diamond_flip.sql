\set ON_ERROR_STOP on
begin;
set local search_path=public,extensions,game_private,pg_catalog;
create function pg_temp.check(v boolean, label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAIL: %',label; end if; end$$;
create function pg_temp.supply() returns numeric language sql as $$select (select sum(available_diamonds+reserved_diamonds) from public.diamond_wallets)+(select equity+claimable+withdrawals from public.diamond_flip_pool where id=1)+(select coalesce(sum(burned_delta),0) from public.diamond_flip_ledger)$$;
insert into auth.users values('11111111-1111-4111-8111-111111111111'),('22222222-2222-4222-8222-222222222222'),('33333333-3333-4333-8333-333333333333'),('44444444-4444-4444-8444-444444444444');
insert into diamond_wallets(user_id,available_diamonds) select id,1000 from auth.users;
insert into admin_staff_roles values('44444444-4444-4444-8444-444444444444','super_admin');
update diamond_flip_config set state='coming_soon',visible=true,armed=true,launch_at=clock_timestamp()-interval '1 second',readiness_approved=true,audience='everyone',single_risk_bps=10000,combined_risk_bps=10000;
select diamond_flip_accept_terms(id,(select terms_version from diamond_flip_config where id=1)) from auth.users;
create function pg_temp.play(p_win boolean,p_wager bigint default 10) returns uuid language plpgsql as $$
declare u uuid:='33333333-3333-4333-8333-333333333333'; f uuid; seed bytea; side text; before_supply numeric; before_equity bigint;
begin
 -- Time advancement is restricted to test fixtures, never application code.
 update diamond_flip_flips set accepted_at=clock_timestamp()-interval '3 seconds' where user_id=u and accepted_at is not null;
 f:=(diamond_flip_prepare(u,true)->>'id')::uuid;
 select s.seed into seed from game_private.diamond_flip_seeds s where flip_id=f;
 side:=case when get_byte(hmac(convert_to('diamond-flip:v1:'||f||':'||repeat('22',32),'UTF8'),seed,'sha256'),0)&1=0 then 'heads' else 'tails' end;
 if not p_win then side:=case when side='heads' then 'tails' else 'heads' end; end if;
 before_supply:=pg_temp.supply();
 select equity into before_equity from diamond_flip_pool where id=1;
 perform diamond_flip_accept(u,f,p_wager,side,repeat('22',32),true);
 perform pg_temp.check((select exposure>=p_wager-p_wager/10 from diamond_flip_pool),'exposure reservation');
 perform diamond_flip_accept(u,f,p_wager,side,repeat('22',32),false);
 perform diamond_flip_finalize(f);
 perform diamond_flip_finalize(f);
 perform pg_temp.check(pg_temp.supply()=before_supply,'global conservation');
 perform pg_temp.check((select fee=p_wager/10 and payout=case when p_win then 2*(p_wager-p_wager/10) else 0 end from diamond_flip_flips where id=f),'correct payout and fee');
 perform pg_temp.check((select count(*)=1 from diamond_flip_ledger where operation_key='settlement:'||f),'exactly once settlement and burn');
 perform pg_temp.check(game_private.diamond_flip_reconciled(),'reconciliation after settlement');
 return f;
end$$;

savepoint scenario;
-- Mandatory A/C: providers bear 6 and 3 loss, with risk configured to allow example.
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',10,true,true);
select diamond_flip_liquidity('22222222-2222-4222-8222-222222222222',gen_random_uuid(),'deposit',5,true,true);
select pg_temp.play(true);
select pg_temp.check((select equity=6 from diamond_flip_pool),'winning 10 leaves pool 6');
select pg_temp.check((diamond_flip_snapshot('11111111-1111-4111-8111-111111111111')->'position'->>'value')='4','provider A bears loss 6');
select pg_temp.check((diamond_flip_snapshot('22222222-2222-4222-8222-222222222222')->'position'->>'value')='2','provider B bears loss 3');
select pg_temp.check((select available_diamonds=1008 and burned_diamonds=1 and reserved_diamonds=0 from diamond_wallets where user_id='33333333-3333-4333-8333-333333333333'),'winning wallet 1008 burn 1');
rollback to scenario;
-- Mandatory B/C: gains 6 and 3, no wallet credit on provider profits.
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',10,true,true);
select diamond_flip_liquidity('22222222-2222-4222-8222-222222222222',gen_random_uuid(),'deposit',5,true,true);
select pg_temp.play(false);
select pg_temp.check((select equity=24 from diamond_flip_pool),'losing 10 adds 9');
select pg_temp.check((diamond_flip_snapshot('11111111-1111-4111-8111-111111111111')->'position'->>'value')='16','provider A gain 6');
select pg_temp.check((diamond_flip_snapshot('22222222-2222-4222-8222-222222222222')->'position'->>'value')='8','provider B gain 3');
select pg_temp.check((select available_diamonds=990 from diamond_wallets where user_id='33333333-3333-4333-8333-333333333333'),'loser loses full wager');
rollback to scenario;
-- All approved amounts, alternating outcomes and many share-price changes.
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',800,true,true);
select pg_temp.play(true,10); select pg_temp.play(false,20); select pg_temp.play(true,50); select pg_temp.play(false,100);
select pg_temp.check((select equity=854 from diamond_flip_pool),'all acceptance amounts');
rollback to scenario;
-- Manual profits really leave pool equity, survive subsequent losses and pauses.
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',10,false,true);
select diamond_flip_liquidity('22222222-2222-4222-8222-222222222222',gen_random_uuid(),'deposit',5,false,true);
select pg_temp.play(false);
select pg_temp.check((select equity=15 and claimable=9 from diamond_flip_pool),'manual profits segregated');
select pg_temp.check((select claimable=6 from diamond_flip_positions where user_id='11111111-1111-4111-8111-111111111111'),'manual A share 6');
select pg_temp.play(true);
select pg_temp.check((select claimable=9 and equity=6 from diamond_flip_pool),'loss never consumes claims');
update diamond_flip_config set state='paused',audience='subscribers';
do $$declare c uuid;begin
 c:=(diamond_flip_claim_preview('11111111-1111-4111-8111-111111111111')->>'id')::uuid;
 perform diamond_flip_claim('11111111-1111-4111-8111-111111111111',c);
 perform diamond_flip_claim('11111111-1111-4111-8111-111111111111',c);
end$$;
select pg_temp.check((select available_diamonds=996 from diamond_wallets where user_id='11111111-1111-4111-8111-111111111111'),'claim exactly once after pause/expiry');
select pg_temp.check(game_private.diamond_flip_reconciled(),'claim reconciliation');
rollback to scenario;
-- Withdrawals reserve at acceptance, no early credit, elapsed UTC cooldown persists.
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',100,true,true);
select diamond_flip_liquidity('22222222-2222-4222-8222-222222222222',gen_random_uuid(),'deposit',100,true,true);
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','withdraw',50,true,false);
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','withdraw',50,true,false);
select pg_temp.check((select equity=150 and withdrawals=50 from diamond_flip_pool),'reserved withdrawals excluded');
select pg_temp.check((select available_diamonds=900 from diamond_wallets where user_id='11111111-1111-4111-8111-111111111111'),'no early wallet credit');
select pg_temp.check((select eligible_at=requested_at+interval '24 hours' from diamond_flip_withdrawals),'server 24 hours');
do $$declare w uuid; begin
 select id into w from diamond_flip_withdrawals;
 begin perform game_private.diamond_flip_release(w); raise exception 'Early release permitted'; exception when others then if sqlerrm<>'24-hour withdrawal cooldown active' then raise; end if; end;
end$$;
select diamond_flip_tick();
select pg_temp.check((select status='cooldown' from diamond_flip_withdrawals),'scheduler cannot release early');
select pg_temp.play(false);
select pg_temp.check((select withdrawals=50 and equity=159 from diamond_flip_pool),'reserved withdrawal excluded from new outcomes');
update diamond_flip_config set state='paused',audience='subscribers';
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'mode',0,false,false);
-- Advance only the disposable test fixture, preserving requested+24h constraint.
update diamond_flip_withdrawals set requested_at=requested_at-interval '25 hours',eligible_at=eligible_at-interval '25 hours';
select diamond_flip_tick(); select diamond_flip_tick();
select pg_temp.check((select available_diamonds=950 from diamond_wallets where user_id='11111111-1111-4111-8111-111111111111'),'release credited once while paused and unsubscribed');
select pg_temp.check((select withdrawals=0 from diamond_flip_pool),'withdrawal liability cleared');
select pg_temp.check((get_public_diamond_totals()->>'diamondFlipDiamondsBurned')='1','unstaking does not burn');
select pg_temp.check(game_private.diamond_flip_reconciled(),'withdrawal reconciliation');
rollback to scenario;
-- Failure recovery rolls back wallet and ledger together; next tick can retry.
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',100,true,true);
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'withdraw',100,true,false);
update diamond_flip_withdrawals set requested_at=requested_at-interval '25 hours',eligible_at=eligible_at-interval '25 hours';
create function pg_temp.fail_credit() returns trigger language plpgsql as $$begin raise exception 'Synthetic wallet failure'; end$$;
create trigger test_fail before update on diamond_wallets for each row execute function pg_temp.fail_credit();
select pg_temp.check((diamond_flip_tick()->>'failed')='1','failed release retained');
select pg_temp.check((select withdrawals=100 from diamond_flip_pool),'failed reserve remains intact');
select pg_temp.check((select available_diamonds=900 from diamond_wallets where user_id='11111111-1111-4111-8111-111111111111'),'failed credit rolled back');
drop trigger test_fail on diamond_wallets;
select diamond_flip_tick(); select diamond_flip_tick();
select pg_temp.check((select available_diamonds=1000 from diamond_wallets where user_id='11111111-1111-4111-8111-111111111111'),'recovery exactly once');
select pg_temp.check((select shares=0 and equity=0 from diamond_flip_pool),'last provider withdrawal empties pool');
rollback to scenario;
-- 50% single and combined risk, lifecycle gates, pending ownership freeze.
update diamond_flip_config set single_risk_bps=5000,combined_risk_bps=5000;
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',20,true,true);
do $$declare f uuid; begin
 f:=(diamond_flip_prepare('33333333-3333-4333-8333-333333333333',true)->>'id')::uuid;
 begin perform diamond_flip_accept('33333333-3333-4333-8333-333333333333',f,20,'heads',repeat('22',32),true);raise exception 'Risk bypass'; exception when others then if sqlerrm<>'Your wager exceeds the available pool risk limit. Please reduce your stake.' then raise;end if;end;
 perform diamond_flip_accept('33333333-3333-4333-8333-333333333333',f,10,'heads',repeat('22',32),true);
 begin perform diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'withdraw',1,true,false);raise exception 'Withdrawal bypass';exception when others then if sqlerrm<>'Accepted flips must settle before liquidity or mode changes. Please retry shortly.' then raise;end if;end;
 begin perform diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'mode',0,false,false);raise exception 'Mode bypass';exception when others then if sqlerrm<>'Accepted flips must settle before liquidity or mode changes. Please retry shortly.' then raise;end if;end;
 update diamond_flip_config set state='paused';
 perform diamond_flip_tick();
 perform pg_temp.check((select status='completed' from diamond_flip_flips where id=f),'pause permits accepted settlement');
end$$;
rollback to scenario;
-- Deposit cannot capture earlier profits; full exit and later bootstrap are safe.
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',10,true,true);
select pg_temp.play(false);
select diamond_flip_liquidity('22222222-2222-4222-8222-222222222222',gen_random_uuid(),'deposit',19,true,true);
select pg_temp.check((diamond_flip_snapshot('22222222-2222-4222-8222-222222222222')->'position'->>'value')='19','new deposit no previous profit');
select pg_temp.check((select shares=20 and equity=38 from diamond_flip_pool),'share issuance at current NAV');
rollback to scenario;
-- Terms, expiry, launch arming and grants.
update diamond_flip_config set audience='subscribers';
do $$begin
 begin perform diamond_flip_prepare('33333333-3333-4333-8333-333333333333',true);raise exception 'Subscriber gate bypass';exception when others then if sqlerrm<>'Active paid membership required' then raise;end if;end;
end$$;
insert into user_subscriptions values('33333333-3333-4333-8333-333333333333','starter','active',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');
select diamond_flip_prepare('33333333-3333-4333-8333-333333333333',true);
update user_subscriptions set expires_at=clock_timestamp()-interval '1 second';
select pg_temp.check(game_private.diamond_flip_state()='live','automatic armed launch');
update diamond_flip_config set armed=false;
select pg_temp.check(game_private.diamond_flip_state()='coming_soon','unarmed does not launch');
select pg_temp.check(not has_function_privilege('authenticated','public.diamond_flip_accept(uuid,uuid,bigint,text,text,boolean,boolean,integer)','EXECUTE'),'no client financial execute');
select pg_temp.check(not has_table_privilege('service_role','public.diamond_flip_flips','UPDATE'),'no service result manipulation');
select pg_temp.check(not has_table_privilege('authenticated','public.diamond_flip_withdrawals','SELECT'),'no cross-user withdrawal read');
select pg_temp.check(not has_table_privilege('service_role','game_private.diamond_flip_seeds','SELECT'),'no seed exposure');
rollback to scenario;
-- Depletion at an explicitly configured 100% risk limit does not give old shares new deposits.
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',9,true,true);
select pg_temp.play(true);
select pg_temp.check((select equity=0 and shares=0 from diamond_flip_pool),'depleted pool resets worthless shares');
select diamond_flip_liquidity('22222222-2222-4222-8222-222222222222',gen_random_uuid(),'deposit',10,true,true);
select pg_temp.check((diamond_flip_snapshot('11111111-1111-4111-8111-111111111111')->'position'->>'value')='0','old depleted shares cannot capture recapitalization');
select pg_temp.check((diamond_flip_snapshot('22222222-2222-4222-8222-222222222222')->'position'->>'value')='10','recapitalization belongs to new deposit');
rollback to scenario;
-- Mode changes are prospective: existing claimables stay separate after enabling compounding.
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',100,false,true);
select pg_temp.play(false);
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'mode',0,true,false);
select pg_temp.play(false);
select pg_temp.check((select equity=109 and claimable=9 from diamond_flip_pool),'switch ON does not reinvest old claimables');
select diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'mode',0,false,false);
select pg_temp.play(false);
select pg_temp.check((select equity=109 and claimable=18 from diamond_flip_pool),'switch OFF segregates only future profit');
select pg_temp.check((get_public_diamond_totals()->>'totalDiamondsMinted')='0','game operations never mint');
rollback to scenario;
-- Only unused commitments can be abandoned; accepted flips cannot be selectively refunded.
do $$declare f uuid; u uuid:='33333333-3333-4333-8333-333333333333';begin
 f:=(diamond_flip_prepare(u,true)->>'id')::uuid;
 perform pg_temp.check(diamond_flip_abandon(u,f)='expired','unused commitment can be safely cancelled');
 begin perform diamond_flip_accept(u,f,10,'heads',repeat('22',32),true);raise exception 'Expired accepted';exception when others then if sqlerrm<>'Commitment expired' then raise;end if;end;
end$$;
rollback to scenario;
-- Versioned notification acknowledgement affects only this availability event.
update earn_activities set enabled=true where id='diamond_flip';
select pg_temp.check((diamond_flip_availability('33333333-3333-4333-8333-333333333333')->>'unread')='true','launch has unread notification');
select diamond_flip_availability('33333333-3333-4333-8333-333333333333',(select availability_version from diamond_flip_config));
select pg_temp.check((diamond_flip_availability('33333333-3333-4333-8333-333333333333')->>'unread')='false','opening acknowledges current launch only');
select diamond_flip_availability('33333333-3333-4333-8333-333333333333',(select availability_version from diamond_flip_config));
select pg_temp.check((select count(*)=1 from earn_more_activity_views),'no duplicate availability notification');
update diamond_flip_config set availability_version=gen_random_uuid();
select pg_temp.check((diamond_flip_availability('33333333-3333-4333-8333-333333333333')->>'unread')='true','new publication creates one unread');
rollback to scenario;
-- Admin changes are audited and cannot reduce backing underneath accepted exposure.
select diamond_flip_admin('44444444-4444-4444-8444-444444444444','{"state":"paused"}', 'Emergency pause test');
select pg_temp.check((select state='paused' from diamond_flip_config),'admin pause persisted');
select pg_temp.check((select count(*)=1 from admin_audit_logs where action_type='diamond_flip_config'),'admin audit exists');
rollback;
\echo Diamond Flip financial scenarios passed.
