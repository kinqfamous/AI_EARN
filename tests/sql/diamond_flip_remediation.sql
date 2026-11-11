-- Called ONLY by the fresh-container full migration harness. All changes roll back.
begin;
set local search_path=pg_catalog,public,extensions,game_private;
create function pg_temp.assert(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAIL: %',label;end if;end$$;
create function pg_temp.reject(q text,pattern text) returns void language plpgsql as $$begin
 begin execute q;exception when others then if sqlerrm like pattern then return;else raise;end if;end;
 raise exception 'Expected rejection did not occur: %',pattern;
end$$;
create function pg_temp.supply() returns numeric language sql as $$
 select coalesce((select sum(available_diamonds::numeric+reserved_diamonds) from diamond_wallets),0)
 +(select equity::numeric+claimable+withdrawals from diamond_flip_pool where id=1)
 +(select coalesce(sum(burned_delta),0) from diamond_flip_ledger)
$$;
create temporary table audit_wallet_baseline(user_id uuid primary key,available numeric,reserved numeric,burned numeric,ledger_available numeric,ledger_reserved numeric,ledger_burned numeric);
create function pg_temp.mark_new_wallets() returns void language sql as $$
 insert into audit_wallet_baseline
 select w.user_id,w.available_diamonds,w.reserved_diamonds,w.burned_diamonds,
 coalesce((select sum(available_delta)from diamond_flip_ledger where user_id=w.user_id),0),
 coalesce((select sum(reserved_delta)from diamond_flip_ledger where user_id=w.user_id),0),
 coalesce((select sum(burned_delta)from diamond_flip_ledger where user_id=w.user_id),0)
 from diamond_wallets w where true on conflict(user_id)do nothing
$$;
create function pg_temp.reconcile() returns void language plpgsql as $$begin
 perform pg_temp.assert((select shares=(select coalesce(sum(shares),0) from diamond_flip_positions)
 and claimable=(select coalesce(sum(claimable),0) from diamond_flip_positions)
 and withdrawals=(select coalesce(sum(amount),0) from diamond_flip_withdrawals where status='cooldown')
 and exposure=(select coalesce(sum(net_wager),0) from diamond_flip_flips where status='accepted')
 and equity=(select coalesce(sum(equity_delta),0) from diamond_flip_ledger)
 and claimable=(select coalesce(sum(claimable_delta),0) from diamond_flip_ledger)
 and withdrawals=(select coalesce(sum(withdrawal_delta),0) from diamond_flip_ledger)
 and equity>=exposure from diamond_flip_pool where id=1),'independent pool/share/liability/ledger reconciliation');
 perform pg_temp.assert(not exists(select 1 from diamond_flip_ledger where available_delta::numeric+reserved_delta+equity_delta+claimable_delta+withdrawal_delta+burned_delta<>0),'each ledger movement conserves diamonds');
 perform pg_temp.assert(not exists(select 1 from diamond_wallets w where reserved_diamonds<(select coalesce(sum(wager),0) from diamond_flip_flips f where f.user_id=w.user_id and status='accepted')),'every accepted wager has wallet backing');
 perform pg_temp.assert(not exists(select 1 from audit_wallet_baseline b join diamond_wallets w using(user_id)where
 w.available_diamonds<>b.available+coalesce((select sum(available_delta)from diamond_flip_ledger where user_id=b.user_id),0)-b.ledger_available or
 w.reserved_diamonds<>b.reserved+coalesce((select sum(reserved_delta)from diamond_flip_ledger where user_id=b.user_id),0)-b.ledger_reserved or
 w.burned_diamonds<>b.burned+coalesce((select sum(burned_delta)from diamond_flip_ledger where user_id=b.user_id),0)-b.ledger_burned),'every wallet credit/debit/reserve/burn is independently ledger-supported');
end$$;
select pg_temp.assert((select equity=0 and exposure=0 from diamond_flip_pool),'fresh isolated financial state only');
insert into auth.users(id,email) values('e1000000-0000-4000-8000-000000000001','flip-provider@example.invalid'),('e1000000-0000-4000-8000-000000000002','flip-admin@example.invalid'),('e1000000-0000-4000-8000-000000000003','flip-other-provider@example.invalid');
insert into diamond_wallets(user_id,available_diamonds) select id,1000000 from auth.users where email like 'flip-%@example.invalid' on conflict(user_id) do update set available_diamonds=1000000;
insert into admin_staff_roles(user_id,role) values('e1000000-0000-4000-8000-000000000002','super_admin');
update admin_platform_settings set setting_value='{"enabled":false}' where setting_key='maintenance';
update diamond_flip_config set state='active',audience='everyone';
select diamond_flip_accept_terms(id,(select terms_version from diamond_flip_config where id=1)) from auth.users where email like 'flip-%@example.invalid';
select diamond_flip_liquidity('e1000000-0000-4000-8000-000000000001',gen_random_uuid(),'deposit',1000,false,true);
select pg_temp.mark_new_wallets();
create function pg_temp.play(w bigint,win boolean,settle boolean default true) returns uuid language plpgsql as $$
declare u uuid:=gen_random_uuid();f uuid;seed bytea;side text;s numeric;
begin
 insert into auth.users(id,email)values(u,u::text||'@example.invalid');
 insert into diamond_wallets(user_id,available_diamonds)values(u,1000000)on conflict(user_id)do update set available_diamonds=1000000;
 perform pg_temp.mark_new_wallets();
 perform diamond_flip_accept_terms(u,(select terms_version from diamond_flip_config where id=1));
 f:=(diamond_flip_prepare(u,true)->>'id')::uuid;
 select x.seed into seed from game_private.diamond_flip_seeds x where flip_id=f;
 side:=case when get_byte(extensions.hmac(convert_to('diamond-flip:v1:'||f||':'||repeat('ab',32),'UTF8'),seed,'sha256'),0)&1=0 then 'heads' else 'tails' end;
 if not win then side:=case when side='heads' then 'tails' else 'heads' end;end if;
 s:=pg_temp.supply();perform diamond_flip_accept(u,f,w,side,repeat('ab',32),true,false,1000);
 perform pg_temp.assert(s=pg_temp.supply(),'accept conservation');perform pg_temp.reconcile();
 if settle then perform diamond_flip_finalize(f);perform diamond_flip_finalize(f);end if;
 perform pg_temp.assert(s=pg_temp.supply(),'settlement and retry conservation');perform pg_temp.reconcile();return f;
end$$;

-- DF-02: twelve real net-9 allocations and claims, not direct fabricated claim balances.
do $$declare i integer;q jsonb;r jsonb;s numeric;u uuid:='e1000000-0000-4000-8000-000000000001';begin
 for i in 1..12 loop
 perform pg_temp.play(10,false);s:=pg_temp.supply();q:=diamond_flip_claim_preview(u);r:=diamond_flip_claim(u,(q->>'id')::uuid);
 perform pg_temp.assert(r=diamond_flip_claim(u,(q->>'id')::uuid),'completed idempotent claim receipt');
 perform pg_temp.assert(s=pg_temp.supply(),'claim net credit and burn conservation');perform pg_temp.reconcile();
 end loop;
 perform pg_temp.assert((select claimed=108 and claimed_net=98 and claim_fees_burned=10 and fee_remainder=8000 from diamond_flip_positions where user_id=u),'12x9 claims charge aggregate floor(108x10%)');
 perform pg_temp.assert((select sum(burned_delta)=10 from diamond_flip_ledger where event_type='profit_claim'),'one cumulative claim fee burn source');
 perform pg_temp.assert((get_public_diamond_totals()->>'diamondFlipDiamondsBurned')::numeric=(select sum(burned_delta)from diamond_flip_ledger),'global burn total matches immutable game ledger');
 perform pg_temp.assert((diamond_flip_snapshot(u)->'globalStats'->>'totalDiamondsBurned')::numeric=(select sum(burned_delta)from diamond_flip_ledger),'DF-08 snapshot includes both burn types');
end$$;
-- Equivalent single aggregate claim in a rollback-safe branch, with a fresh fee remainder.
savepoint aggregate_claim;
update diamond_flip_positions set fee_remainder=0 where user_id='e1000000-0000-4000-8000-000000000001';
do $$declare i integer;q jsonb;begin
 for i in 1..12 loop perform pg_temp.play(10,false);end loop;
 q:=diamond_flip_claim_preview('e1000000-0000-4000-8000-000000000001');
 perform pg_temp.assert(q->>'gross'='108' and q->>'fee'='10','one 108-diamond claim equals split result');
end$$;
rollback to aggregate_claim;

-- Rates do not reprice prior accrual. Zero and 100% rates retain the old 0.8 remainder.
do $$declare a uuid:='e1000000-0000-4000-8000-000000000002';u uuid:='e1000000-0000-4000-8000-000000000001';q jsonb;rate integer;s numeric;begin
 foreach rate in array array[0,10000,1000] loop
 perform diamond_flip_admin(a,jsonb_build_object('claim_fee_bps',rate),'Test versioned claim fee',(select revision from diamond_flip_config where id=1));
 perform pg_temp.play(10,false);q:=diamond_flip_claim_preview(u);s:=pg_temp.supply();perform diamond_flip_claim(u,(q->>'id')::uuid);
 perform pg_temp.assert((q->>'fee')::bigint=floor((9::numeric*rate+(q->>'remainderBefore')::integer)/10000),'rate-weighted carry');
 perform pg_temp.assert(s=pg_temp.supply(),'rate change claim conservation');
 end loop;
 perform pg_temp.assert(not exists(select 1 from diamond_flip_positions where user_id='e1000000-0000-4000-8000-000000000003' and fee_remainder<>0),'provider remainder isolation');
end$$;

-- DF-01: real immutable prepared commitment, receipt, seed and completed outcome.
do $$declare f uuid;u uuid;q jsonb;begin
 f:=pg_temp.play(10,true,false);select user_id into u from diamond_flip_flips where id=f;
 select accepted_receipt into q from diamond_flip_flips where id=f;
 perform pg_temp.assert(q->>'id'=f::text and q->>'commitment'=(select commitment from diamond_flip_flips where id=f),'durable accepted original receipt');
 perform pg_temp.reject(format('update diamond_flip_flips set client_seed=repeat(''bc'',32) where id=%L',f),'Accepted fairness fields are immutable');
 perform pg_temp.reject(format('update diamond_flip_flips set commitment=repeat(''00'',32) where id=%L',f),'Prepared commitment is immutable');
 perform pg_temp.reject(format('update game_private.diamond_flip_seeds set seed=extensions.gen_random_bytes(32) where flip_id=%L',f),'Server seed is immutable');
 perform diamond_flip_finalize(f);perform diamond_flip_finalize(f);
 perform pg_temp.reject(format('update diamond_flip_flips set outcome=case outcome when ''heads'' then ''tails'' else ''heads'' end where id=%L',f),'Completed flip is immutable');
 perform pg_temp.assert((select accepted_receipt=q from diamond_flip_flips where id=f),'receipt survives finalization');
end$$;

-- DF-03: stale form cannot clear a newer pause; even current revision requires explicit resume.
do $$declare a uuid:='e1000000-0000-4000-8000-000000000002';rev bigint;begin
 select revision into rev from diamond_flip_config where id=1;
 perform diamond_flip_admin(a,'{"state":"paused"}','Emergency pause fixture',rev);
 perform pg_temp.reject(format('select diamond_flip_admin(%L,''{"fee_bps":1000}'',''Stale fee configuration'',%s)',a,rev),'Settings changed in another session. Refresh before saving.');
 perform pg_temp.reject(format('select diamond_flip_admin(%L,''{"state":"active"}'',''Unauthorized implicit resume'',%s)',a,rev+1),'Explicit resume required');
 perform pg_temp.assert((select state='paused' from diamond_flip_config),'pause persists');
 perform pg_temp.reject(format('select diamond_flip_prepare(%L,true)','e1000000-0000-4000-8000-000000000001'),'Diamond Flip is not accepting new participation');
 perform diamond_flip_admin(a,'{"state":"active"}','Explicit resume fixture',rev+1,true);
end$$;

-- DF-07: deposit cannot mutate an existing preference, and stale saves fail.
do $$declare u uuid:='e1000000-0000-4000-8000-000000000001';r bigint;k uuid:=gen_random_uuid();s numeric;begin
 select preference_revision into r from diamond_flip_positions where user_id=u;
 perform diamond_flip_set_preference(u,k,true,r);perform diamond_flip_set_preference(u,k,true,r);
 perform pg_temp.reject(format('select diamond_flip_set_preference(%L,%L,false,%s)',u,gen_random_uuid(),r),'Preference changed in another session. Refresh before saving.');
 s:=pg_temp.supply();perform diamond_flip_liquidity(u,gen_random_uuid(),'deposit',10,false,true);
 perform pg_temp.assert((select auto_reinvest from diamond_flip_positions where user_id=u),'stale OFF deposit preserves saved ON');
 perform pg_temp.assert(s=pg_temp.supply(),'preference and deposit conservation');
 perform diamond_flip_set_preference(u,gen_random_uuid(),false,r+1);
end$$;

-- Failure after wallet/pool movement: settlement and claim ledger failures roll back all effects.
savepoint ownership_cases;
do $$declare u uuid:='e1000000-0000-4000-8000-000000000001';v uuid:='e1000000-0000-4000-8000-000000000003';s numeric;prior bigint;f uuid;r bigint;begin
 select preference_revision into r from diamond_flip_positions where user_id=u;
 perform diamond_flip_set_preference(u,gen_random_uuid(),true,r);
 perform pg_temp.play(100,false);prior:=(diamond_flip_snapshot(u)->'position'->>'value')::bigint;s:=pg_temp.supply();
 perform diamond_flip_liquidity(p_user=>v,p_key=>gen_random_uuid(),p_action=>'deposit',p_amount=>100,p_allow=>true);
 perform pg_temp.assert((select auto_reinvest from diamond_flip_positions where user_id=v),'new provider defaults ON');
 perform pg_temp.assert((diamond_flip_snapshot(v)->'position'->>'value')::bigint between 99 and 100,'late deposit does not capture historical gains');
 perform pg_temp.assert((diamond_flip_snapshot(u)->'position'->>'value')::bigint>=prior,'late entrant does not dilute existing whole-diamond equity');
 perform pg_temp.assert(s=pg_temp.supply(),'fair NAV issuance conservation');
 perform pg_temp.play(100,true);s:=pg_temp.supply();
 perform diamond_flip_liquidity(v,gen_random_uuid(),'withdraw',1,true,false);perform pg_temp.assert(s=pg_temp.supply(),'post-loss partial withdrawal conservation');
 f:=pg_temp.play(10,false,false);
 perform pg_temp.reject(format('select diamond_flip_liquidity(%L,%L,''withdraw'',1,true,false)',u,gen_random_uuid()),'Accepted flips must settle%');
 perform pg_temp.reject(format('select diamond_flip_set_preference(%L,%L,false,%s)',u,gen_random_uuid(),r+1),'Accepted flips must settle%');
 perform diamond_flip_finalize(f);perform pg_temp.reconcile();
end$$;
rollback to ownership_cases;

create function pg_temp.fail_ledger() returns trigger language plpgsql as $$begin if new.event_type in('settlement','profit_claim') then raise exception 'Synthetic ledger failure';end if;return new;end$$;
do $$declare f uuid;s numeric;q jsonb;u uuid:='e1000000-0000-4000-8000-000000000001';begin
 f:=pg_temp.play(10,false,false);s:=pg_temp.supply();
 create trigger audit_fail_ledger before insert on diamond_flip_ledger for each row execute function pg_temp.fail_ledger();
 perform pg_temp.reject(format('select diamond_flip_finalize(%L)',f),'Synthetic ledger failure');
 perform pg_temp.assert((select status='accepted' from diamond_flip_flips where id=f)and s=pg_temp.supply(),'failed settlement leaves original accepted backing');perform pg_temp.reconcile();
 drop trigger audit_fail_ledger on diamond_flip_ledger;perform diamond_flip_finalize(f);
 q:=diamond_flip_claim_preview(u);s:=pg_temp.supply();
 create trigger audit_fail_ledger before insert on diamond_flip_ledger for each row execute function pg_temp.fail_ledger();
 perform pg_temp.reject(format('select diamond_flip_claim(%L,%L)',u,q->>'id'),'Synthetic ledger failure');
 perform pg_temp.assert((select completed_at is null from diamond_flip_claims where id=(q->>'id')::uuid)and s=pg_temp.supply(),'claim credit and burn roll back');perform pg_temp.reconcile();
 drop trigger audit_fail_ledger on diamond_flip_ledger;perform diamond_flip_claim(u,(q->>'id')::uuid);
end$$;

-- Notification failure occurs after withdrawal reservation, so shares/equity/ledger must roll back.
create function pg_temp.fail_notification() returns trigger language plpgsql as $$begin raise exception 'Synthetic notification failure';end$$;
do $$declare u uuid:='e1000000-0000-4000-8000-000000000001';s numeric;k uuid:=gen_random_uuid();w uuid;begin
 s:=pg_temp.supply();create trigger audit_fail_notification before insert on user_notifications for each row execute function pg_temp.fail_notification();
 perform pg_temp.reject(format('select diamond_flip_liquidity(%L,%L,''withdraw'',1,true,false)',u,k),'Synthetic notification failure');
 perform pg_temp.assert(not exists(select 1 from diamond_flip_withdrawals where idempotency_key=k)and s=pg_temp.supply(),'notification failure rolls back full reservation');perform pg_temp.reconcile();
 drop trigger audit_fail_notification on user_notifications;
 perform diamond_flip_liquidity(u,k,'withdraw',1,true,false);select id into w from diamond_flip_withdrawals where idempotency_key=k;
 perform pg_temp.reject(format('select game_private.diamond_flip_release(%L)',w),'24-hour withdrawal cooldown active');
 update diamond_flip_withdrawals set requested_at=statement_timestamp()-interval '24 hours',eligible_at=statement_timestamp() where id=w;
 perform game_private.diamond_flip_release(w);perform game_private.diamond_flip_release(w);
 perform pg_temp.assert((select count(*)=1 from diamond_flip_ledger where operation_key='release:'||w),'boundary release credits once');perform pg_temp.reconcile();
end$$;

-- DF-06: failing oldest 100 cannot starve a healthy 101st accepted operation.
savepoint poison_queue;
select diamond_flip_liquidity('e1000000-0000-4000-8000-000000000001',gen_random_uuid(),'deposit',10000,false,true);
create temporary table poison_users(id uuid primary key);
do $$declare i integer;f uuid;begin for i in 1..101 loop f:=pg_temp.play(10,false,false);if i<=100 then insert into poison_users select user_id from diamond_flip_flips where id=f;end if;end loop;end$$;
create function pg_temp.poison_wallet() returns trigger language plpgsql as $$begin if exists(select 1 from poison_users where id=new.user_id)then raise exception 'Synthetic persistent failure';end if;return new;end$$;
create trigger audit_poison before update on diamond_wallets for each row execute function pg_temp.poison_wallet();
select diamond_flip_tick();select diamond_flip_tick();
select pg_temp.assert((select count(*)=1 from diamond_flip_flips where status='completed' and user_id not in(select id from poison_users) and accepted_at>(select min(created_at) from diamond_flip_flips where user_id in(select id from poison_users))),'healthy 101st progresses after oldest failures');
drop trigger audit_poison on diamond_wallets;
do $$declare f record;begin for f in select id from diamond_flip_flips where status='accepted' loop perform diamond_flip_retry('e1000000-0000-4000-8000-000000000002',f.id,'flip','Dependency repaired in fixture');end loop;end$$;
select diamond_flip_tick();select pg_temp.reconcile();
rollback to poison_queue;

-- Actual grants and protected schemas, not mocked API authorization.
do $$declare denied boolean:=false;begin
 set local role anon;
 begin perform public.diamond_flip_prepare('e1000000-0000-4000-8000-000000000001',true);exception when insufficient_privilege then denied:=true;end;
 reset role;perform pg_temp.assert(denied,'actual anonymous execute denied');
end$$;
do $$declare denied integer:=0;begin
 set local role authenticated;
 begin perform 1 from public.diamond_flip_positions;exception when insufficient_privilege then denied:=denied+1;end;
 begin update public.diamond_flip_positions set claimable=999999;exception when insufficient_privilege then denied:=denied+1;end;
 begin delete from public.diamond_flip_positions;exception when insufficient_privilege then denied:=denied+1;end;
 begin insert into public.diamond_flip_positions(user_id)values('e1000000-0000-4000-8000-000000000003');exception when insufficient_privilege then denied:=denied+1;end;
 reset role;perform pg_temp.assert(denied=4,'actual browser SELECT INSERT UPDATE DELETE denied');
end$$;
select pg_temp.assert(not has_function_privilege('anon','public.diamond_flip_claim(uuid,uuid)','execute'),'anon claim RPC denied');
select pg_temp.assert(not has_function_privilege('authenticated','public.diamond_flip_admin(uuid,jsonb,text,bigint,boolean)','execute'),'authenticated admin RPC denied');
select pg_temp.assert(has_function_privilege('service_role','public.diamond_flip_set_preference(uuid,uuid,boolean,bigint)','execute'),'service preference RPC available');
select pg_temp.assert(not has_table_privilege('service_role','game_private.diamond_flip_seeds','select'),'private seed access denied');
select pg_temp.assert(not has_table_privilege('authenticated','public.diamond_flip_positions','update'),'direct cross-user position mutation denied');
select pg_temp.assert(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.proname like 'diamond_flip_%' and n.nspname in('public','game_private') and p.prosecdef and not exists(select 1 from unnest(p.proconfig)c where c like 'search_path=pg_catalog%')),'definers pin trusted search path');
select pg_temp.assert((diamond_flip_reconciliation('e1000000-0000-4000-8000-000000000002')->>'aggregateMatches')::boolean,'transactional aggregates independently match source');
do $$declare u uuid:=gen_random_uuid();i integer;begin
 for i in 1..30 loop perform diamond_flip_budget(u,'history');end loop;
 perform pg_temp.reject(format('select diamond_flip_budget(%L,''history'')',u),'Request budget exceeded. Please retry shortly.');
 -- A separate generous exact-status budget still permits recovery.
 perform diamond_flip_budget(u,'status');
end$$;
select pg_temp.reconcile();
rollback;
