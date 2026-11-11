\set ON_ERROR_STOP on
begin;
set local search_path=pg_catalog,public,game_private;
create function pg_temp.check(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAIL: %',label;end if;end$$;
insert into auth.users values('61111111-1111-4111-8111-111111111111'),('62222222-2222-4222-8222-222222222222'),('63333333-3333-4333-8333-333333333333');
insert into admin_staff_roles values('61111111-1111-4111-8111-111111111111','super_admin');
insert into diamond_wallets(user_id,available_diamonds) select id,1000 from auth.users;
select diamond_flip_admin('61111111-1111-4111-8111-111111111111','{"state":"testing","visible":true,"armed":false,"readiness_approved":false,"launch_at":null,"audience":"everyone"}','Enable isolated testing without launch approval');
select pg_temp.check((select previous_values->>'state'='hidden' and new_values->>'state'='testing' from admin_audit_logs),'admin save uses canonical audit schema');
select pg_temp.check(game_private.diamond_flip_state(true)='testing','no public readiness/date/arming required for testing');
select pg_temp.check(game_private.diamond_flip_state(false)='hidden','production cannot unlock testing');
select pg_temp.check((diamond_flip_availability('62222222-2222-4222-8222-222222222222',null,true)->>'visible')='false','unenrolled user cannot see testing game');
insert into diamond_flip_testers values('62222222-2222-4222-8222-222222222222'),('63333333-3333-4333-8333-333333333333');
select pg_temp.check((diamond_flip_availability('62222222-2222-4222-8222-222222222222',null,true)->>'state')='testing','testing game registry is visible to enrolled tester');
select pg_temp.check((diamond_flip_availability('62222222-2222-4222-8222-222222222222',null,false)->>'visible')='false','testing registry hidden on production deployment');
select pg_temp.check((select enabled and activity_type='game' from earn_activities where id='diamond_flip'),'admin visibility updates games registry');
select diamond_flip_accept_terms(id,(select terms_version from diamond_flip_config)) from auth.users;
do $$begin
 begin perform diamond_flip_prepare('61111111-1111-4111-8111-111111111111',true,true);raise exception 'Admin bypassed tester enrollment';exception when others then if sqlerrm<>'Authorized staging tester required' then raise;end if;end;
 begin perform diamond_flip_prepare('62222222-2222-4222-8222-222222222222',true,false);raise exception 'Production bypassed testing gate';exception when others then if sqlerrm<>'Diamond Flip is not accepting new participation' then raise;end if;end;
 begin perform diamond_flip_prepare('62222222-2222-4222-8222-222222222222',false,true);raise exception 'Enable flag bypassed';exception when others then if sqlerrm<>'Diamond Flip is not accepting new participation' then raise;end if;end;
end$$;
select diamond_flip_liquidity('62222222-2222-4222-8222-222222222222',gen_random_uuid(),'deposit',100,true,true,true);
do $$declare f uuid;begin
 f:=(diamond_flip_prepare('63333333-3333-4333-8333-333333333333',true,true)->>'id')::uuid;
 perform diamond_flip_accept('63333333-3333-4333-8333-333333333333',f,10,'heads',repeat('11',32),true,true,1000);
 perform diamond_flip_finalize(f);
 perform pg_temp.check((select status='completed' and fee=1 and payout in (0,18) from diamond_flip_flips where id=f),'testing settles existing economics');
end$$;
select pg_temp.check(game_private.diamond_flip_reconciled(),'testing preserves financial reconciliation');
select diamond_flip_admin('61111111-1111-4111-8111-111111111111','{"audience":"subscribers"}','Preserve subscriber restrictions during testing');
do $$begin
 begin perform diamond_flip_prepare('62222222-2222-4222-8222-222222222222',true,true);raise exception 'Testing bypassed subscriber eligibility';exception when others then if sqlerrm<>'Active paid membership required' then raise;end if;end;
end$$;
select diamond_flip_admin('61111111-1111-4111-8111-111111111111','{"visible":false}','Visibility remains an explicit admin choice');
select pg_temp.check(game_private.diamond_flip_state(true)='hidden','visibility off remains hidden');
select diamond_flip_admin('61111111-1111-4111-8111-111111111111','{"state":"coming_soon","visible":true,"armed":false,"readiness_approved":false}','Coming Soon remains financially closed');
select pg_temp.check(game_private.diamond_flip_state(true)='coming_soon','staging does not bypass Coming Soon');
select diamond_flip_admin('61111111-1111-4111-8111-111111111111','{"state":"live","armed":true,"launch_at":"2026-01-01T00:00:00Z"}','Public launch still requires readiness approval');
select pg_temp.check(game_private.diamond_flip_state(true)='coming_soon','testing flag cannot bypass public readiness');
select pg_temp.check((select fee_bps=1000 and claim_fee_bps=1000 and single_risk_bps=5000 and combined_risk_bps=5000 from diamond_flip_config),'default fees and risk unchanged');
do $$declare d jsonb;begin
 d:=diamond_flip_diagnostics('61111111-1111-4111-8111-111111111111');
 perform pg_temp.check((d->>'tablesReady')::boolean and (d->>'rlsReady')::boolean and (d->>'tableGrantsReady')::boolean and (d->>'rpcGrantsReady')::boolean and (d->>'auditSchemaReady')::boolean and (d->>'seedPrivate')::boolean,'database diagnostics verify schema and grants');
 perform pg_temp.check(not (d->>'testerEnrolled')::boolean,'diagnostics show current admin is not automatically a tester');
 begin perform diamond_flip_diagnostics('62222222-2222-4222-8222-222222222222');raise exception 'Tester read privileged diagnostics';exception when others then if sqlerrm<>'Super administrator required' then raise;end if;end;
end$$;
rollback;
\echo Staging availability, canonical audit saves and production guards passed.
