\set ON_ERROR_STOP on
begin;
set local search_path=public,extensions,game_private,pg_catalog;
create function pg_temp.check(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAIL: %',label;end if;end$$;
create function pg_temp.supply() returns numeric language sql as $$select coalesce((select sum(available_diamonds::numeric+reserved_diamonds) from diamond_wallets),0)+(select equity::numeric+claimable+withdrawals from diamond_flip_pool)+(select coalesce(sum(burned_delta),0) from diamond_flip_ledger)$$;
select pg_temp.check((select fee_bps=1000 and claim_fee_bps=1000 from diamond_flip_config),'independent default fees both 10%');
insert into auth.users values('51111111-1111-4111-8111-111111111111'),('52222222-2222-4222-8222-222222222222'),('53333333-3333-4333-8333-333333333333'),('54444444-4444-4444-8444-444444444444');
insert into diamond_wallets(user_id,available_diamonds) select id,1000000 from auth.users;
insert into admin_staff_roles values('54444444-4444-4444-8444-444444444444','super_admin');
update diamond_flip_config set state='live',visible=true,armed=true,launch_at=clock_timestamp()-interval '1 second',readiness_approved=true,audience='everyone',single_risk_bps=10000,combined_risk_bps=10000;
select diamond_flip_accept_terms(id,(select terms_version from diamond_flip_config)) from auth.users;
create function pg_temp.play_fee(p_win boolean,w bigint) returns uuid language plpgsql as $$
declare u uuid:='53333333-3333-4333-8333-333333333333'; f uuid; seed bytea; side text; supply numeric; rate integer; expected_fee bigint;
begin
 update diamond_flip_flips set accepted_at=clock_timestamp()-interval '3 seconds' where user_id=u and accepted_at is not null;
 f:=(diamond_flip_prepare(u,true)->>'id')::uuid;
 select s.seed into seed from game_private.diamond_flip_seeds s where flip_id=f;
 side:=case when get_byte(hmac(convert_to('diamond-flip:v1:'||f||':'||repeat('56',32),'UTF8'),seed,'sha256'),0)&1=0 then 'heads' else 'tails' end;
 if not p_win then side:=case when side='heads' then 'tails' else 'heads' end;end if;
 supply:=pg_temp.supply();select fee_bps into rate from diamond_flip_config;
 expected_fee:=floor(w::numeric*rate/10000)::bigint;
 perform diamond_flip_accept(u,f,w,side,repeat('56',32),true,false,rate);
 perform diamond_flip_finalize(f);perform diamond_flip_finalize(f);
 perform pg_temp.check(pg_temp.supply()=supply,'custom-fee conservation');
 perform pg_temp.check((select fee=expected_fee and fee_bps=rate and net_wager=w-expected_fee and payout=case when p_win then 2*(w-expected_fee) else 0 end from diamond_flip_flips where id=f),'custom-fee snapshot and payout');
 perform pg_temp.check(game_private.diamond_flip_reconciled(),'fee game reconciliation');
 return f;
end$$;
savepoint fixture;
-- All default economics are exercised by diamond_flip.sql; repeat amount/rate combinations here.
select diamond_flip_liquidity('51111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',10000,true,true);
do $$declare rate integer;w bigint;begin
 foreach rate in array array[0,1,333,1000,1250,2500,4999,5000,9900] loop
  perform diamond_flip_admin('54444444-4444-4444-8444-444444444444',jsonb_build_object('fee_bps',rate),'Test configurable trader fee');
  foreach w in array array[10,20,50,100] loop perform pg_temp.play_fee(true,w);perform pg_temp.play_fee(false,w);end loop;
 end loop;
end$$;
select pg_temp.check((get_public_diamond_totals()->>'totalDiamondsMinted')='0','custom rates do not mint');
select pg_temp.check((select count(*)=9 from admin_audit_logs),'fee admin updates audited');
select pg_temp.check((select count(*)=0 from diamond_flip_ledger where event_type='profit_claim'),'reinvest has no claim fee');
rollback to fixture;
-- Preview 100 gross -> 10 burned and 90 credited; no fee at segregation or preview.
select diamond_flip_admin('54444444-4444-4444-8444-444444444444','{"fee_bps":0}','Seed synthetic profits through losing trader');
select diamond_flip_liquidity('51111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',1000,false,true);
select pg_temp.play_fee(false,100);
select pg_temp.check((select equity=1000 and claimable=100 from diamond_flip_pool),'segregation charges no claim fee');
do $$declare q jsonb;r jsonb;u uuid:='51111111-1111-4111-8111-111111111111';supply numeric;b bigint;begin
 supply:=pg_temp.supply();select available_diamonds into b from diamond_wallets where user_id=u;
 q:=diamond_flip_claim_preview(u);
 perform pg_temp.check(q->>'gross'='100' and q->>'fee'='10' and q->>'net'='90' and q->>'feeBps'='1000','authoritative 100 claim preview');
 perform pg_temp.check(diamond_flip_claim_preview(u)->>'id'=q->>'id','repeat preview returns same quote');
 perform pg_temp.check((select available_diamonds=b from diamond_wallets where user_id=u),'preview never credits');
 perform pg_temp.check((get_public_diamond_totals()->>'diamondFlipDiamondsBurned')='0','preview and segregation do not burn');
 begin perform diamond_flip_claim('52222222-2222-4222-8222-222222222222',(q->>'id')::uuid);raise exception 'Cross user claim allowed';exception when others then if sqlerrm<>'Claim preview expired. Please review a fresh confirmation.' then raise;end if;end;
 begin perform diamond_flip_liquidity(u,gen_random_uuid(),'claim',0,true,false);raise exception 'Legacy claim bypass';exception when others then if sqlerrm<>'Claim preview required' then raise;end if;end;
 -- Trader-only fee changes do not invalidate a profit claim quote.
 perform diamond_flip_admin('54444444-4444-4444-8444-444444444444','{"fee_bps":2500,"state":"paused","audience":"subscribers"}','Paused claim without active subscription');
 r:=diamond_flip_claim(u,(q->>'id')::uuid);
 perform pg_temp.check(r->>'net'='90' and r->>'fee'='10' and r->>'completedAt' is not null,'claim result confirmed');
 perform pg_temp.check(diamond_flip_claim(u,(q->>'id')::uuid)=r,'completed retry returns stored result');
 perform pg_temp.check((select available_diamonds=b+90 and burned_diamonds=10 from diamond_wallets where user_id=u),'net wallet and wallet burn');
 perform pg_temp.check((select claimable=0 and claimed=100 and claimed_net=90 and claim_fees_burned=10 from diamond_flip_positions where user_id=u),'gross/net claim statistics');
 perform pg_temp.check((select count(*)=1 from diamond_flip_ledger where event_type='profit_claim' and burned_delta=10 and available_delta=90 and claimable_delta=-100),'distinct exactly-once claim ledger');
 perform pg_temp.check((get_public_diamond_totals()->>'diamondFlipClaimDiamondsBurned')='10','global claim burn');
 perform pg_temp.check((get_public_diamond_totals()->>'diamondFlipTraderDiamondsBurned')='0','separate trader burn source');
 perform pg_temp.check(pg_temp.supply()=supply and game_private.diamond_flip_reconciled(),'claim exact conservation');
 perform pg_temp.check((select count(*)=0 from diamond_flip_withdrawals),'claims never create withdrawals');
end$$;
rollback to fixture;
-- Stale fee confirmations, including A -> B -> A changes, cannot charge a new fee silently.
select diamond_flip_admin('54444444-4444-4444-8444-444444444444','{"fee_bps":0}','Seed stale-quote test');
select diamond_flip_liquidity('51111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',1000,false,true);
select pg_temp.play_fee(false,100);
do $$declare q jsonb;u uuid:='51111111-1111-4111-8111-111111111111';supply numeric;begin
 q:=diamond_flip_claim_preview(u);supply:=pg_temp.supply();
 perform diamond_flip_admin('54444444-4444-4444-8444-444444444444','{"claim_fee_bps":2000}','Claim fee changed after preview');
 begin perform diamond_flip_claim(u,(q->>'id')::uuid);raise exception 'Stale fee accepted';exception when others then if sqlerrm<>'Claim preview changed. Please review a fresh confirmation.' then raise;end if;end;
 perform diamond_flip_admin('54444444-4444-4444-8444-444444444444','{"claim_fee_bps":1000}','Restore fee but old confirmation stays invalid');
 begin perform diamond_flip_claim(u,(q->>'id')::uuid);raise exception 'ABA fee accepted';exception when others then if sqlerrm<>'Claim preview changed. Please review a fresh confirmation.' then raise;end if;end;
 perform pg_temp.check((select claimable=100 from diamond_flip_positions where user_id=u) and pg_temp.supply()=supply,'stale rejection preserves funds');
 q:=diamond_flip_claim_preview(u);
 perform pg_temp.play_fee(false,10);
 begin perform diamond_flip_claim(u,(q->>'id')::uuid);raise exception 'Stale balance accepted';exception when others then if sqlerrm<>'Claim preview changed. Please review a fresh confirmation.' then raise;end if;end;
 q:=diamond_flip_claim_preview(u);
 perform pg_temp.check(q->>'gross'='110' and q->>'fee'='11' and q->>'net'='99','refreshed balance quote');
 perform diamond_flip_claim(u,(q->>'id')::uuid);
end$$;
rollback to fixture;
-- A pre-accepted trader snapshot survives a config change; new wagers use the new rate.
select diamond_flip_liquidity('51111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',1000,true,true);
do $$declare f uuid;u uuid:='53333333-3333-4333-8333-333333333333';begin
 f:=(diamond_flip_prepare(u,true)->>'id')::uuid;
 perform diamond_flip_accept(u,f,10,'heads',repeat('55',32),true,false,1000);
 perform diamond_flip_admin('54444444-4444-4444-8444-444444444444','{"fee_bps":2500}','Change fee while wager already accepted');
 perform diamond_flip_accept(u,f,10,'heads',repeat('55',32),false,false,1000);
 perform diamond_flip_finalize(f);
 perform pg_temp.check((select fee_bps=1000 and fee=1 and net_wager=9 and payout in (0,18) from diamond_flip_flips where id=f),'accepted snapshot not recalculated');
 begin update diamond_flip_flips set fee_bps=2000,fee=2,net_wager=8 where id=f;raise exception 'Snapshot mutable';exception when others then if sqlerrm<>'Accepted fee snapshot is immutable' then raise;end if;end;
end$$;
select pg_temp.play_fee(true,10);select pg_temp.play_fee(false,10);
select pg_temp.check((select count(*)=2 from diamond_flip_flips where fee_bps=2500 and fee=2 and net_wager=8),'new fees round down and apply only to new acceptances');
rollback to fixture;
-- Whole-diamond claim rounding, including zero and 100% burns.
do $$declare rate integer;u uuid:='51111111-1111-4111-8111-111111111111';q jsonb;supply numeric;gross bigint;f bigint;begin
 perform diamond_flip_admin('54444444-4444-4444-8444-444444444444','{"fee_bps":0}','Seed configurable claims');
 perform diamond_flip_liquidity(u,gen_random_uuid(),'deposit',1000,false,true);
 foreach rate in array array[0,1,333,1250,10000] loop
  perform diamond_flip_admin('54444444-4444-4444-8444-444444444444',jsonb_build_object('claim_fee_bps',rate),'Change claim rounding rate');
  perform pg_temp.play_fee(false,110);
  supply:=pg_temp.supply();q:=diamond_flip_claim_preview(u);gross:=(q->>'gross')::bigint;f:=floor(gross::numeric*rate/10000)::bigint;
  perform pg_temp.check((q->>'fee')::bigint=f and (q->>'net')::bigint=gross-f,'claim floor rounding');
  perform diamond_flip_claim(u,(q->>'id')::uuid);
  perform pg_temp.check(pg_temp.supply()=supply and game_private.diamond_flip_reconciled(),'rounded claim conservation');
 end loop;
end$$;
rollback to fixture;
-- Claim credit failure rolls back all liabilities, burns, records and wallet mutations.
select diamond_flip_admin('54444444-4444-4444-8444-444444444444','{"fee_bps":0}','Seed recoverable claim');
select diamond_flip_liquidity('51111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',1000,false,true);
select pg_temp.play_fee(false,100);
select diamond_flip_claim_preview('51111111-1111-4111-8111-111111111111');
create function pg_temp.fail_claim_credit() returns trigger language plpgsql as $$begin raise exception 'Synthetic claim credit failure';end$$;
create trigger test_claim_fail before update on diamond_wallets for each row execute function pg_temp.fail_claim_credit();
do $$declare c uuid;begin
 select id into c from diamond_flip_claims where completed_at is null;
 begin perform diamond_flip_claim('51111111-1111-4111-8111-111111111111',c);raise exception 'Failure injection did not fail';exception when others then if sqlerrm<>'Synthetic claim credit failure' then raise;end if;end;
 perform pg_temp.check((select completed_at is null from diamond_flip_claims where id=c),'failed claim remains uncompleted');
 perform pg_temp.check((select claimable=100 from diamond_flip_pool),'failed claim liability retained');
 perform pg_temp.check((select count(*)=0 from diamond_flip_ledger where event_type='profit_claim'),'failed claim never burns');
end$$;
drop trigger test_claim_fail on diamond_wallets;
select diamond_flip_claim('51111111-1111-4111-8111-111111111111',(select id from diamond_flip_claims where completed_at is null));
select pg_temp.check(game_private.diamond_flip_reconciled(),'failed claim safely retries');
rollback to fixture;
-- Free unstaking is separate from segregated profit claims and their fees.
select diamond_flip_admin('54444444-4444-4444-8444-444444444444','{"fee_bps":0}','Seed withdrawal isolation test');
select diamond_flip_liquidity('51111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',1000,false,true);
select pg_temp.play_fee(false,100);
select diamond_flip_liquidity('51111111-1111-4111-8111-111111111111',gen_random_uuid(),'withdraw',1000,true,false);
select pg_temp.check((select claimable=100 and equity=0 and withdrawals=1000 from diamond_flip_pool),'withdrawal never claims profit');
select pg_temp.check((get_public_diamond_totals()->>'diamondFlipDiamondsBurned')='0','withdrawal charges no fee');
update diamond_flip_withdrawals set requested_at=requested_at-interval '25 hours',eligible_at=eligible_at-interval '25 hours';
select diamond_flip_tick();
select pg_temp.check((select claimable=100 and withdrawals=0 from diamond_flip_pool),'24 hour withdrawal preserves separate profits');
select pg_temp.check((get_public_diamond_totals()->>'diamondFlipDiamondsBurned')='0','withdrawal release never burns');
rollback to fixture;
-- Variable-rate max wagers agree with exhaustive integer quotes.
select diamond_flip_liquidity('51111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',20,true,true);
update diamond_flip_config set single_risk_bps=5000,combined_risk_bps=5000,max_wager=1000;
do $$declare rate integer;expected bigint;begin
 foreach rate in array array[0,1,333,1000,1250,4999,5000,9900] loop
  perform diamond_flip_admin('54444444-4444-4444-8444-444444444444',jsonb_build_object('fee_bps',rate),'Risk uses rounded fee');
  select coalesce(max(w),0) into expected from generate_series(10,1000,10)w where w-game_private.diamond_flip_fee(w,rate)<=10;
  perform pg_temp.check(game_private.diamond_flip_max_wager(1000)=expected,'binary maximum matches authoritative net risk');
 end loop;
end$$;
rollback to fixture;
-- Existing withdrawal/Prediction burns and minted accounting remain independent.
insert into eligible_chat_earning_events values(7);
insert into referral_reward_ledger values(3,'REFERRAL_COMMISSION');
insert into admin_reward_adjustments values(5,'support_compensation');
insert into prediction_fee_burns values(4);
insert into withdrawals values('55555555-5555-4555-8555-555555555555','completed',clock_timestamp(),'synthetic-verified-signature');
insert into withdrawal_wallet_ledger values('55555555-5555-4555-8555-555555555555',6,'withdrawal_burn');
select diamond_flip_admin('54444444-4444-4444-8444-444444444444','{"fee_bps":0}','Seed global accounting test');
select diamond_flip_liquidity('51111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',1000,false,true);
select pg_temp.play_fee(false,100);
select diamond_flip_claim('51111111-1111-4111-8111-111111111111',(diamond_flip_claim_preview('51111111-1111-4111-8111-111111111111')->>'id')::uuid);
select pg_temp.check((get_public_diamond_totals()->>'totalDiamondsMinted')='15','claims do not change existing minted definition');
select pg_temp.check((get_public_diamond_totals()->>'predictionDiamondsBurned')='4' and (get_public_diamond_totals()->>'withdrawalDiamondsBurned')='6','other burn sources unchanged');
select pg_temp.check((get_public_diamond_totals()->>'totalDiamondsBurned')='20','combined global totals count claim fee once');
rollback to fixture;
-- Invalid configuration and unsafe permission paths are rejected.
do $$declare value jsonb;begin
 foreach value in array array['{"fee_bps":-1}'::jsonb,'{"fee_bps":10000}','{"fee_bps":12.5}','{"fee_bps":"NaN"}','{"fee_bps":"Infinity"}','{"claim_fee_bps":-1}','{"claim_fee_bps":10001}','{"claim_fee_bps":null}'] loop
 begin perform diamond_flip_admin('54444444-4444-4444-8444-444444444444',value,'Invalid fee test should rollback');raise exception 'Invalid fee accepted';exception when others then if sqlerrm not in ('Fee rates must be integer basis points','Fee rate out of range') then raise;end if;end;
 end loop;
end$$;
select pg_temp.check(not has_function_privilege('authenticated','public.diamond_flip_claim(uuid,uuid)','EXECUTE'),'client cannot spoof claim owner');
select pg_temp.check(not has_table_privilege('service_role','public.diamond_flip_claims','UPDATE'),'service role cannot alter claim snapshots');
select pg_temp.check(not has_table_privilege('authenticated','public.diamond_flip_claims','SELECT'),'private claim records protected');
rollback;
\echo Diamond Flip configurable fee scenarios passed.
