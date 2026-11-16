-- Run only against a disposable local Supabase database after migrations.
-- All fixture changes are rolled back, including auth users and wallet balances.
\set ON_ERROR_STOP on
begin;
set local search_path=public,extensions,pg_catalog;
DO $$
declare
 u1 uuid:=gen_random_uuid(); u2 uuid:=gen_random_uuid(); u3 uuid:=gen_random_uuid(); r uuid; r2 uuid; future_round uuid;
 seed bytea; future_seed bytea; winner integer; loser integer; result jsonb; allocation uuid; historic_allocation uuid;
 total bigint; before_claim bigint; after_claim bigint; entry_key uuid:=gen_random_uuid(); admin_actor uuid; initial_game_burns bigint;
 claim_all_result jsonb; unclaimed_before integer; bulk_expected bigint; notification_count integer;
 option_count integer; option_round uuid; option_seed bytea; option_winner integer; invalid_count jsonb;
begin
 select (public.get_public_diamond_totals()->>'predictionDiamondsBurned')::bigint into initial_game_burns;
 insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 values('00000000-0000-0000-0000-000000000000',u1,'authenticated','authenticated','predict-test-1-'||u1||'@example.invalid','',now(),'{}',jsonb_build_object('username','PredTestOne','terms_version','2026-10-30','terms_accepted',true),now(),now()),
       ('00000000-0000-0000-0000-000000000000',u2,'authenticated','authenticated','predict-test-2-'||u2||'@example.invalid','',now(),'{}',jsonb_build_object('username','PredTestTwo','terms_version','2026-10-30','terms_accepted',true),now(),now()),
       ('00000000-0000-0000-0000-000000000000',u3,'authenticated','authenticated','predict-test-3-'||u3||'@example.invalid','',now(),'{}',jsonb_build_object('username','PredTestThree','terms_version','2026-10-30','terms_accepted',true),now(),now());
 insert into public.diamond_wallets(user_id,available_diamonds) values(u1,100),(u2,100),(u3,100)
 on conflict(user_id) do update set available_diamonds=100,reserved_diamonds=0,burned_diamonds=0;
 update public.prediction_config set enabled=true,auto_create=false,entry_cost=10,max_user_diamonds=30,max_pool=100,fee_bps=1000,duration_seconds=60,audience='everyone',number_min=0,number_max=9 where id=1;
 begin
  update public.prediction_config set max_user_diamonds=25 where id=1;
  raise exception 'Invalid multiple was accepted';
 exception when check_violation then null;
 end;
 if (select max_user_diamonds from public.prediction_config where id=1)<>30 then raise exception 'Invalid config changed persisted settings'; end if;
 perform public.prediction_accept_terms(u1,'2026-11-08');
 perform public.prediction_accept_terms(u2,'2026-11-08');
 perform public.prediction_accept_terms(u3,'2026-11-08');
 select user_id into admin_actor from public.admin_staff_roles where role='super_admin';
 if admin_actor is null then insert into public.admin_staff_roles(user_id,role) values(u1,'super_admin'); admin_actor:=u1; end if;
 if has_function_privilege('authenticated','public.prediction_enter(uuid,uuid,integer[],uuid[])','EXECUTE') then raise exception 'Client can call financial RPC'; end if;
 future_round:=public.prediction_create_round(admin_actor,clock_timestamp()+interval '1 second');
 if (select status from public.prediction_rounds where id=future_round)<>'scheduled' then raise exception 'Future round did not start scheduled'; end if;
 begin
  perform public.prediction_enter(u1,future_round,array[1],array[gen_random_uuid()]);
  raise exception 'Scheduled round accepted an entry';
 exception when others then if sqlerrm='Scheduled round accepted an entry' or sqlerrm<>'Round closed' then raise; end if; end;
 perform pg_sleep(1.1);
 perform public.prediction_tick();
 if (select status from public.prediction_rounds where id=future_round)<>'open' then raise exception 'Due round was not activated'; end if;
 perform public.prediction_tick();
 if (select status from public.prediction_rounds where id=future_round)<>'open' then raise exception 'Repeated tick changed active round'; end if;
 alter table public.prediction_rounds disable trigger prediction_round_snapshot_immutable;
 update public.prediction_rounds set opens_at=clock_timestamp()-interval '2 seconds',closes_at=clock_timestamp()-interval '1 second' where id=future_round;
 alter table public.prediction_rounds enable trigger prediction_round_snapshot_immutable;
 select s.seed into future_seed from game_private.prediction_seeds s where s.round_id=future_round;
 update game_private.prediction_seeds set seed=decode(repeat('ff',32),'hex') where round_id=future_round;
 perform public.prediction_tick();
 if (select status from public.prediction_rounds where id=future_round)<>'settlement_failed' then raise exception 'Scheduler failure was not recorded'; end if;
 update game_private.prediction_seeds set seed=future_seed where round_id=future_round;
 perform public.prediction_tick();
 if (select status from public.prediction_rounds where id=future_round)<>'completed' then raise exception 'Expired future round did not complete'; end if;
 perform public.prediction_tick();
 if (select count(*) from public.prediction_settlements where round_id=future_round)<>1 or (select count(*) from public.prediction_fee_burns where round_id=future_round)>1 then raise exception 'Repeated scheduler tick duplicated settlement'; end if;
 update public.prediction_config set auto_create=true where id=1;
 perform public.prediction_tick(false);
 if exists(select 1 from public.prediction_rounds where status in ('scheduled','open','entries_closed','settling','settlement_failed')) then raise exception 'Disabled participation created a new round'; end if;
 future_round:=public.prediction_create_round(admin_actor,clock_timestamp()+interval '1 second');
 perform pg_sleep(1.1);
 perform public.prediction_tick(false);
 if (select status from public.prediction_rounds where id=future_round)<>'scheduled' then raise exception 'Disabled participation opened a scheduled round'; end if;
 perform public.prediction_tick(true);
 if (select status from public.prediction_rounds where id=future_round)<>'open' then raise exception 'Enabled participation did not activate scheduled round'; end if;
 perform public.prediction_cancel(admin_actor,future_round,'Disabled scheduler lifecycle test');
 r:=public.prediction_create_round(admin_actor,now());
 if (select status from public.prediction_rounds where id=r)<>'open' then raise exception 'Start Now did not create an open round'; end if;
 update public.prediction_config set auto_create=true where id=1;
 begin
  update public.prediction_rounds set entry_cost=20 where id=r;
  raise exception 'Round snapshot was mutable';
 exception when others then if sqlerrm<>'Published round rules are immutable' then raise; end if; end;
 -- Test clock advancement is local fixture setup, rolled back with this transaction.
 alter table public.prediction_rounds disable trigger prediction_round_snapshot_immutable;
 select s.seed into seed from game_private.prediction_seeds s where s.round_id=r;
 select (game_private.prediction_draw(seed,r,0,9)->>'number')::integer into winner;
 loser:=(winner+1)%10;
 if encode(digest(seed||uuid_send(r),'sha256'),'hex')<>(select seed_commitment from public.prediction_rounds where id=r) then raise exception 'Commitment mismatch'; end if;
 result:=public.prediction_enter(u1,r,array[winner,winner],array[gen_random_uuid(),gen_random_uuid()]);
 if (result->>'pool')::bigint<>20 then raise exception 'Batch pool mismatch'; end if;
 perform public.prediction_enter(u2,r,array[loser],array[entry_key]);
 perform public.prediction_enter(u3,r,array[winner],array[gen_random_uuid()]);
 result:=public.prediction_enter(u2,r,array[loser],array[entry_key]);
 if result->>'replayed'<>'true' or (select count(*) from public.prediction_entries where round_id=r)<>4 then raise exception 'Idempotency replay duplicated entry'; end if;
 begin
  perform public.prediction_enter(u1,r,array[loser,loser],array[gen_random_uuid(),gen_random_uuid()]);
  raise exception 'Personal entry cap was not enforced';
 exception when others then if sqlerrm<>'Personal entry limit' then raise; end if; end;
 if (select count(*) from public.prediction_entries where round_id=r and user_id=u1)<>2 then raise exception 'Duplicate number entries lost'; end if;
 if public.prediction_current_entry_count(u1,r)<>'2' or public.prediction_current_entry_count(u2,r)<>'1' then raise exception 'Authoritative current entry counts are incorrect'; end if;
 if (select reserved_diamonds from public.diamond_wallets where user_id=u1)<>20 then raise exception 'Entry reserve mismatch'; end if;
 update public.prediction_rounds set opens_at=now()-interval '2 minutes',closes_at=now()-interval '1 minute' where id=r;
 begin
  perform public.prediction_enter(u1,r,array[loser],array[gen_random_uuid()]);
  raise exception 'Expired entry was accepted';
 exception when others then if sqlerrm<>'Round closed' then raise; end if; end;
 perform public.prediction_tick(false);
 if (select status from public.prediction_rounds where id=r)<>'completed' or (select winning_entries from public.prediction_settlements where round_id=r)<>3 then raise exception 'Disabled participation blocked winner settlement'; end if;
 if (select sum(amount) from public.prediction_allocations where round_id=r)<>36 then raise exception 'Winner allocations do not reconcile'; end if;
 if (select count(*) from public.prediction_round_winners_page(r,20,null,null))<>2 or (select sum(amount::bigint) from public.prediction_round_winners_page(r,20,null,null))<>36 then raise exception 'Winner pagination did not group repeat winners'; end if;
 if (select amount from public.prediction_fee_burns where round_id=r)<>4 then raise exception 'Fee burn mismatch'; end if;
 if (select sum(burned_diamonds) from public.diamond_wallets where user_id in (u1,u2,u3))<>4 then raise exception 'Wallet burn mismatch'; end if;
 perform public.prediction_finalize(r);
 if (select count(*) from public.prediction_settlements where round_id=r)<>1 then raise exception 'Double settlement'; end if;
 select id into allocation from public.prediction_allocations where round_id=r and user_id=u1 order by id limit 1;
 select available_diamonds into before_claim from public.diamond_wallets where user_id=u1;
 perform public.prediction_claim(u1,allocation);
 select available_diamonds into after_claim from public.diamond_wallets where user_id=u1;
 if after_claim<=before_claim then raise exception 'Claim did not credit balance'; end if;
 -- A notification outage is a separate operation: it cannot roll back the wallet credit.
 create or replace function pg_temp.reject_prediction_winner_notification()
 returns trigger language plpgsql as $trigger$ begin
  if new.notification_type='prediction_winner' then raise exception 'Simulated winner notification outage'; end if;
  return new;
 end $trigger$;
 create trigger prediction_notification_outage_test
 before insert on public.user_notifications for each row execute function pg_temp.reject_prediction_winner_notification();
 begin
  perform public.prediction_notify_claimed_winners();
  raise exception 'Expected simulated notification outage';
 exception when others then
  if sqlerrm<>'Simulated winner notification outage' then raise; end if;
 end;
 if (select available_diamonds from public.diamond_wallets where user_id=u1)<>after_claim then raise exception 'Notification failure reversed a committed credit'; end if;
 drop trigger prediction_notification_outage_test on public.user_notifications;
 perform public.prediction_notify_claimed_winners();
 if (select count(*) from public.user_notifications where recipient_user_id=u1 and notification_type='prediction_winner' and source_key='predict_number:allocation:'||allocation::text)<>1 then raise exception 'Claimed entry did not get exactly one winner notification'; end if;
 if (select message from public.user_notifications where source_key='predict_number:allocation:'||allocation::text)<>'You won '||(select amount::text from public.prediction_allocations where id=allocation)||' diamonds in Predict Number! Your winnings have been credited to your diamond balance.' then raise exception 'Winner notification did not use the actual credited amount'; end if;
 perform public.prediction_claim(u1,allocation);
 historic_allocation:=allocation;
 if (select available_diamonds from public.diamond_wallets where user_id=u1)<>after_claim then raise exception 'Double claim'; end if;
 select count(*) into unclaimed_before from public.prediction_allocations where user_id=u1 and claimed_at is null;
 if unclaimed_before<1 then raise exception 'Multiple winning allocations were not available for bulk claim test'; end if;
 select sum(amount) into bulk_expected from public.prediction_allocations where user_id=u1 and claimed_at is null;
 claim_all_result:=public.prediction_claim_all(u1);
 if (claim_all_result->>'claimed_count')::integer<>unclaimed_before then raise exception 'Bulk claim missed unclaimed winning allocations'; end if;
 if (claim_all_result->>'amount')::bigint<>bulk_expected then raise exception 'Bulk claim amount mismatch'; end if;
 before_claim:=(claim_all_result->>'available_diamonds')::bigint;
 claim_all_result:=public.prediction_claim_all(u1);
 if (claim_all_result->>'claimed_count')::integer<>0 or (claim_all_result->>'available_diamonds')::bigint<>before_claim then raise exception 'Repeated bulk claim credited twice'; end if;
 perform public.prediction_notify_claimed_winners();
 select count(*) into notification_count from public.user_notifications where recipient_user_id=u1 and notification_type='prediction_winner';
 if notification_count<>(select count(*) from public.prediction_wallet_ledger where user_id=u1 and event_type='claim' and round_id=r) then raise exception 'A repeated claim entry notification is missing or duplicated'; end if;
 perform public.prediction_claim_all(u3);
 perform public.prediction_notify_claimed_winners();
 if (select count(*) from public.user_notifications where recipient_user_id=u3 and notification_type='prediction_winner' and source_key like 'predict_number:allocation:%')<>1 then raise exception 'A second winning user did not receive their own notification'; end if;
 if exists(select 1 from public.user_notifications where recipient_user_id=u2 and notification_type='prediction_winner') then raise exception 'A losing user received a winner notification'; end if;
 perform public.prediction_notify_claimed_winners();
 if (select count(*) from public.user_notifications where notification_type='prediction_winner' and source_key like 'predict_number:allocation:%')<>notification_count+1 then raise exception 'Notification retry duplicated a winner notification'; end if;
 if exists(select 1 from public.user_notifications notification join public.prediction_allocations allocation on notification.source_key='predict_number:allocation:'||allocation.id::text where notification.notification_type='prediction_winner' and (notification.recipient_user_id<>allocation.user_id or notification.message not like 'You won '||allocation.amount::text||' diamonds in Predict Number! Your winnings have been credited to your diamond balance.' or notification.action_url<>'/earn-more/predict-number?roundId='||allocation.round_id::text)) then raise exception 'Winner notification identity, credited amount, or result link is incorrect'; end if;
 r2:=public.prediction_create_round(null,now());
 if (select claimed_at from public.prediction_allocations where id=allocation) is null then raise exception 'Historic claim was lost'; end if;
 select s.seed into seed from game_private.prediction_seeds s where s.round_id=r2;
 winner:=(game_private.prediction_draw(seed,r2,0,9)->>'number')::integer;
 loser:=(winner+1)%10;
 perform public.prediction_enter(u1,r2,array[loser],array[gen_random_uuid()]);
 perform public.prediction_enter(u2,r2,array[loser],array[gen_random_uuid()]);
 update public.prediction_rounds set opens_at=now()-interval '2 minutes',closes_at=now()-interval '1 minute' where id=r2;
 perform public.prediction_finalize(r2);
 if (select sum(amount) from public.prediction_refunds where round_id=r2)<>18 then raise exception 'No-winner refund mismatch'; end if;
 if (select amount from public.prediction_fee_burns where round_id=r2)<>2 then raise exception 'No-winner fee missing'; end if;
 r2:=public.prediction_create_round(null,now());
 perform public.prediction_enter(u1,r2,array[0],array[gen_random_uuid()]);
 perform public.prediction_cancel(admin_actor,r2,'Technical test cancellation');
 if (select sum(amount) from public.prediction_refunds where round_id=r2)<>10 then raise exception 'Cancellation was not fully refunded'; end if;
 if exists(select 1 from public.prediction_fee_burns where round_id=r2) then raise exception 'Cancellation burned diamonds'; end if;
 update public.prediction_config set max_pool=10,auto_create=true where id=1;
 r2:=public.prediction_create_round(null,now());
 perform public.prediction_enter(u1,r2,array[0],array[gen_random_uuid()]);
 if (select status from public.prediction_rounds where id=r2)<>'entries_closed' or (select closes_at from public.prediction_rounds where id=r2)<=now() then raise exception 'Pool-full countdown was not preserved'; end if;
 perform public.prediction_tick(false);
 if (select status from public.prediction_rounds where id=r2)<>'entries_closed' then raise exception 'Disabled participation changed pool-full round state'; end if;
 begin
  perform public.prediction_enter(u2,r2,array[0],array[gen_random_uuid()]);
  raise exception 'Pool cap was not enforced';
 exception when others then if sqlerrm<>'Round closed' then raise; end if; end;
 perform public.prediction_cancel(admin_actor,r2,'Pool capacity test cancellation');
 update public.prediction_config set max_pool=100,audience='subscribers' where id=1;
 r2:=public.prediction_create_round(null,now());
 begin
  perform public.prediction_enter(u1,r2,array[0],array[gen_random_uuid()]);
  raise exception 'Subscriber rule was not enforced';
 exception when others then if sqlerrm<>'Active paid membership required' then raise; end if; end;
 insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at) values(u1,'starter','active',now()-interval '31 days',now()-interval '1 day');
 begin
  perform public.prediction_enter(u1,r2,array[0],array[gen_random_uuid()]);
  raise exception 'Expired membership entered';
 exception when others then if sqlerrm<>'Active paid membership required' then raise; end if; end;
 update public.user_subscriptions set activated_at=now()-interval '1 day',expires_at=now()+interval '29 days' where user_id=u1 and plan_id='starter';
 select s.seed into seed from game_private.prediction_seeds s where s.round_id=r2;
 winner:=(game_private.prediction_draw(seed,r2,0,9)->>'number')::integer;
 perform public.prediction_enter(u1,r2,array[winner],array[gen_random_uuid()]);
 update public.user_subscriptions set activated_at=now()-interval '31 days',expires_at=now()-interval '1 day' where user_id=u1 and plan_id='starter';
 update public.prediction_rounds set opens_at=now()-interval '2 minutes',closes_at=now()-interval '1 minute' where id=r2;
 perform public.prediction_finalize(r2);
 select id into allocation from public.prediction_allocations where round_id=r2;
 perform public.prediction_claim(u1,allocation);
 if (select claimed_at from public.prediction_allocations where id=allocation) is null then raise exception 'Expired membership blocked historic claim'; end if;
 update public.prediction_config set audience='everyone' where id=1;
 r2:=public.prediction_create_round(null,now());
 update public.prediction_rounds set opens_at=now()-interval '2 minutes',closes_at=now()-interval '1 minute' where id=r2;
 perform public.prediction_finalize(r2);
 if exists(select 1 from public.prediction_fee_burns where round_id=r2) then raise exception 'Empty round burned diamonds'; end if;
 if (select gross_pool from public.prediction_settlements where round_id=r2)<>0 then raise exception 'Empty round pool mismatch'; end if;
 update public.prediction_terms set active=false where active;
 insert into public.prediction_terms(version,reference,body,active) values('prediction-test-v2','prediction-test/v2','Updated test terms',true);
 r2:=public.prediction_create_round(null,now());
 begin
  perform public.prediction_enter(u1,r2,array[0],array[gen_random_uuid()]);
  raise exception 'Changed terms were ignored';
 exception when others then if sqlerrm<>'Prediction terms not accepted' then raise; end if; end;
 perform public.prediction_accept_terms(u1,'prediction-test-v2');
 perform public.prediction_enter(u1,r2,array[0],array[gen_random_uuid()]);
 perform public.prediction_cancel(admin_actor,r2,'End terms test safely');
 if (select number_min from public.prediction_config where id=1)<>0 or (select number_max from public.prediction_config where id=1)<>9 or (select number_options from public.prediction_config where id=1)<>10 then
  raise exception 'Legacy default range was changed before admin selection';
 end if;
 for invalid_count in select jsonb_array_elements('[0,-1,1,1.5,31,1000]'::jsonb) loop
  begin
   perform public.prediction_update_config(admin_actor,jsonb_build_object('number_options',invalid_count),'Invalid options test');
   raise exception 'Invalid option count was accepted';
  exception when others then if sqlerrm='Invalid option count was accepted' then raise; end if; end;
 end loop;
 foreach option_count in array array[3,5,8,10,15] loop
  perform public.prediction_update_config(admin_actor,jsonb_build_object('number_options',option_count),'Adjust options test');
  if (select number_min from public.prediction_config where id=1)<>1 or (select number_max from public.prediction_config where id=1)<>option_count or (select number_options from public.prediction_config where id=1)<>option_count then
   raise exception 'Admin option setting did not produce 1 through %',option_count;
  end if;
  option_round:=public.prediction_create_round(null,clock_timestamp());
  if (select number_min from public.prediction_rounds where id=option_round)<>1 or (select number_max from public.prediction_rounds where id=option_round)<>option_count or (select number_options from public.prediction_rounds where id=option_round)<>option_count then
   raise exception 'Round did not snapshot % options',option_count;
  end if;
  select s.seed into option_seed from game_private.prediction_seeds s where s.round_id=option_round;
  option_winner:=(game_private.prediction_draw(option_seed,option_round,1,option_count)->>'number')::integer;
  if option_winner not between 1 and option_count then raise exception 'Draw outside configured options'; end if;
  if option_count=3 then
   begin
    perform public.prediction_enter(u1,option_round,array[0],array[gen_random_uuid()]);
    raise exception 'Zero was accepted in a 1–3 round';
   exception when others then if sqlerrm='Zero was accepted in a 1–3 round' or sqlerrm<>'Invalid prediction number' then raise; end if; end;
   begin
    perform public.prediction_enter(u1,option_round,array[4],array[gen_random_uuid()]);
    raise exception 'Four was accepted in a 1–3 round';
   exception when others then if sqlerrm='Four was accepted in a 1–3 round' or sqlerrm<>'Invalid prediction number' then raise; end if; end;
   perform public.prediction_enter(u1,option_round,array[1,1],array[gen_random_uuid(),gen_random_uuid()]);
   if (select count(*) from public.prediction_entries where round_id=option_round and user_id=u1)<>2 then raise exception 'Same-number multiple entries failed'; end if;
  end if;
  perform public.prediction_cancel(admin_actor,option_round,'Option count test cancellation');
 end loop;
 if (select number_min from public.prediction_rounds where id=r)<>0 or (select number_max from public.prediction_rounds where id=r)<>9 or (select number_options from public.prediction_rounds where id=r)<>10 then raise exception 'Old round changed after admin updates'; end if;
 if (select winning_number from public.prediction_rounds where id=r)<0 or (select winning_number from public.prediction_rounds where id=r)>9 then raise exception 'Old result invalid after admin updates'; end if;
 if (select claimed_at from public.prediction_allocations where id=historic_allocation) is null then raise exception 'Old claim lost after option updates'; end if;
 select s.seed into seed from game_private.prediction_seeds s where s.round_id=r;
 if (game_private.prediction_draw(seed,r,0,9)->>'number')::integer<>(select winning_number from public.prediction_rounds where id=r) then raise exception 'Old result no longer verifies'; end if;
 -- Across settled rounds and current wallets, every fixture diamond remains
 -- available, burned, or in an unclaimed winner allocation.
 select coalesce(sum(available_diamonds+reserved_diamonds+burned_diamonds),0)+
   (select coalesce(sum(amount),0) from public.prediction_allocations where user_id in (u1,u2,u3) and claimed_at is null)
 into total from public.diamond_wallets where user_id in (u1,u2,u3);
 if total<>300 then raise exception 'Global diamond conservation failed: %',total; end if;
 -- Four-entry winning round (4), no-winner round (2), subscriber round (1).
 if (public.get_public_diamond_totals()->>'predictionDiamondsBurned')::bigint-initial_game_burns<>7 then raise exception 'Public game burn total mismatch'; end if;
 if (public.get_public_diamond_totals()->>'totalDiamondsBurned')::bigint<>(public.get_public_diamond_totals()->>'withdrawalDiamondsBurned')::bigint+(public.get_public_diamond_totals()->>'predictionDiamondsBurned')::bigint then raise exception 'Public global burns do not reconcile'; end if;

 -- Characterize indivisible-diamond remainders without changing the payout policy.
 update public.prediction_config set entry_cost=1,max_user_diamonds=2,max_pool=2,fee_bps=5000,audience='everyone',number_min=0,number_max=9 where id=1;
 perform public.prediction_accept_terms(u1,(select version from public.prediction_terms where active));
 perform public.prediction_accept_terms(u2,(select version from public.prediction_terms where active));
 r2:=public.prediction_create_round(null,now());
 select s.seed into seed from game_private.prediction_seeds s where s.round_id=r2;
 winner:=(game_private.prediction_draw(seed,r2,0,9)->>'number')::integer;
 perform public.prediction_enter(u1,r2,array[winner],array[gen_random_uuid()]);
 perform public.prediction_enter(u2,r2,array[winner],array[gen_random_uuid()]);
 update public.prediction_rounds set opens_at=now()-interval '2 minutes',closes_at=now()-interval '1 minute' where id=r2;
 perform public.prediction_finalize(r2);
 if (select gross_pool from public.prediction_settlements where round_id=r2)<>(select fee+distributable from public.prediction_settlements where round_id=r2)
   or (select fee from public.prediction_settlements where round_id=r2)<>1
   or (select sum(amount) from public.prediction_allocations where round_id=r2)<>1
   or (select count(*) from public.prediction_allocations where round_id=r2)<>1 then raise exception 'Small winning-pool remainder did not reconcile'; end if;

 r2:=public.prediction_create_round(null,now());
 select s.seed into seed from game_private.prediction_seeds s where s.round_id=r2;
 winner:=(game_private.prediction_draw(seed,r2,0,9)->>'number')::integer;
 loser:=(winner+1)%10;
 perform public.prediction_enter(u1,r2,array[loser],array[gen_random_uuid()]);
 perform public.prediction_enter(u2,r2,array[loser],array[gen_random_uuid()]);
 update public.prediction_rounds set opens_at=now()-interval '2 minutes',closes_at=now()-interval '1 minute' where id=r2;
 perform public.prediction_finalize(r2);
 if (select sum(amount) from public.prediction_refunds where round_id=r2)<>1
   or (select count(*) from public.prediction_refunds where round_id=r2 and amount=0)<>1
   or (select fee from public.prediction_settlements where round_id=r2)<>1 then raise exception 'Small no-winner refund remainder did not reconcile'; end if;
 select coalesce(sum(available_diamonds+reserved_diamonds+burned_diamonds),0)+
   (select coalesce(sum(amount),0) from public.prediction_allocations where user_id in (u1,u2,u3) and claimed_at is null)
 into total from public.diamond_wallets where user_id in (u1,u2,u3);
 if total<>300 then raise exception 'Small-pool remainder broke global diamond conservation: %',total; end if;
 if (public.get_public_diamond_totals()->>'predictionDiamondsBurned')::bigint-initial_game_burns<>9 then raise exception 'Small-pool fees were not included in global burned total'; end if;
end $$;
rollback;
