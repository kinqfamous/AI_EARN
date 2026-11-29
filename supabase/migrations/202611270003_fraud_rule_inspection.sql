-- Run the same committed-evidence rules during staff inspections and automatic monitoring.
begin;
do $membership$
begin
 if current_setting('server_version_num')::integer >= 160000 then
  execute format('grant aiearn_fraud_monitor to %I with inherit false, set true',current_user);
 else
  execute format('grant aiearn_fraud_monitor to %I',current_user);
 end if;
end
$membership$;
grant create on schema public,fraud_private to aiearn_fraud_monitor;

-- Return only case identifiers and source references. Email addresses and network
-- observations are not used to score accounts in this rule.
create function fraud_private.read_coordinated_referral_rewards(p_user_id uuid)
returns setof fraud_private.rule_evidence language sql stable security definer set search_path=pg_catalog as $$
 with subject as materialized (
  select id,referrer_user_id from public.referral_relationships
  where referred_user_id=p_user_id and status='active'
 ), siblings as materialized (
  select r.id,r.referred_user_id,s.id subject_referral,s.referrer_user_id
  from subject s join public.referral_relationships r using(referrer_user_id)
  where r.status='active' and r.referred_user_id<>p_user_id
  order by r.attributed_at desc,r.id limit 20
 ), subject_rewards as materialized (
  select e.id,e.earned_at,e.eligible_diamonds
  from public.eligible_chat_earning_events e
  where e.user_id=p_user_id and e.earned_at>=now()-interval '30 days'
   and exists(select 1 from siblings)
  order by e.earned_at desc,e.id limit 150
 ), paired as (
  select s.referred_user_id,(a.earned_at at time zone 'UTC')::date as utc_day,
   a.id subject_event,b.id sibling_event,greatest(a.earned_at,b.earned_at) earned_at
  from siblings s cross join subject_rewards a
  cross join lateral (
   select e.id,e.earned_at from public.eligible_chat_earning_events e
   where e.user_id=s.referred_user_id and e.eligible_diamonds=a.eligible_diamonds
    and e.earned_at>=greatest(now()-interval '30 days',a.earned_at-interval '5 seconds')
    and e.earned_at<=a.earned_at+interval '5 seconds'
    and (e.earned_at at time zone 'UTC')::date=(a.earned_at at time zone 'UTC')::date
   order by e.earned_at,e.id limit 3
  ) b
 ), repeated_days as materialized (
  select referred_user_id,utc_day,max(earned_at) latest
  from paired group by referred_user_id,utc_day
  having count(distinct subject_event)>=3 and count(distinct sibling_event)>=3
 )
 select 'coordinated_referral_rewards_v1',
  s.referrer_user_id::text||':'||least(p_user_id,s.referred_user_id)::text||':'||greatest(p_user_id,s.referred_user_id)::text,
  array[p_user_id,s.referred_user_id],
  array[s.subject_referral::text,s.id::text]||array(
   select refs.id::text from (
    select p.subject_event id,max(p.earned_at) latest from paired p join repeated_days d using(referred_user_id,utc_day)
    where p.referred_user_id=s.referred_user_id group by p.subject_event
    union all
    select p.sibling_event id,max(p.earned_at) latest from paired p join repeated_days d using(referred_user_id,utc_day)
    where p.referred_user_id=s.referred_user_id group by p.sibling_event
   ) refs order by refs.latest desc,refs.id limit 48
  ), pattern.latest
 from siblings s cross join lateral (
  select max(d.latest) latest from repeated_days d where d.referred_user_id=s.referred_user_id
  having count(*)>=3
 ) pattern
$$;

revoke all on function fraud_private.read_coordinated_referral_rewards(uuid) from public,anon,authenticated,service_role;
grant execute on function fraud_private.read_coordinated_referral_rewards(uuid) to aiearn_fraud_monitor;

do $monitor_functions$
declare migration_role name:=current_user;
begin
 execute 'set local role aiearn_fraud_monitor';
 execute $definitions$
create or replace function fraud_private.save_rule_finding(p_evidence fraud_private.rule_evidence)
returns integer language plpgsql set search_path=pg_catalog as $$
declare
 v_title text; v_explanation text; v_confidence text; v_severity text; v_score integer;
 v_accounts uuid[]; v_sources text[]; v_key text; v_case fraud_private.cases;
 v_assessment jsonb; v_new_accounts boolean; v_latest timestamptz;
 v_status text; v_alert integer:=0; v_notification text:=gen_random_uuid()::text;
begin
 select title,explanation,confidence,severity,score into strict v_title,v_explanation,v_confidence,v_severity,v_score
 from (values
 ('shared_solana_destination_v1','Shared withdrawal destination','Distinct accounts submitted withdrawals to the same Solana wallet in 30 days. Shared custody is possible.','Informational','low',0),
 ('rewarded_conversation_cadence_v1','Repeated reward cadence','Repeated rewarded chat intervals matched the same tenth-second range at least six times on each of three UTC days. This can reflect automation or a regular workflow.','Low','low',10),
 ('referral_activation_burst_v1','Clustered referral activation','At least three direct referrals attributed in one ten-minute interval were newly registered and started earning chat rewards within an hour. A promotion can create a similar pattern.','Low','low',10),
 ('coordinated_referral_rewards_v1','Coordinated rewards among referrals','Two accounts with the same recorded referrer repeatedly earned equal chat rewards nearly simultaneously across multiple UTC days. Review the recorded events and any independent corroboration.','Moderate','medium',40),
 ('diamond_flip_settlement_stalled_v1','Stalled game settlement','An accepted Diamond Flip wager is at least 15 minutes old with at least three settlement attempts. Investigate settlement operations.','Moderate','medium',35),
 ('withdrawal_reconciliation_v1','Withdrawal reconciliation required','The committed withdrawal status calls for reconciliation or failed-payout review. Investigate payout operations.','Moderate','medium',35),
 ('chat_reward_replay_v1','Conflicting rewarded chat replay','A request referenced an already rewarded chat UUID belonging to another account or a different conversation.','High','high',75),
 ('foreign_reward_entitlement_v1','Foreign reward entitlement claim','An authenticated claim referred to a committed reward entitlement assigned to a different account.','High','high',75),
 ('campaign_proof_reuse_v1','Campaign proof reuse','A submitted proof matches a recorded public proof key for another account in the same campaign. Review attribution and whether the task required original work.','Moderate','medium',40),
 ('social_post_reuse_v1','Social task post reuse','An X task submission reused a post already submitted by a different account for the same task.','Moderate','medium',40),
 ('cross_account_payment_signature_v1','Cross-account payment signature','An authenticated invoice claim cited a verified Solana payment already associated with another account.','High','high',75),
 ('payment_invoice_key_conflict_v1','Invoice request key conflict','An invoice creation attempt used a request key already assigned to another account or plan.','Moderate','medium',40),
 ('prediction_wager_key_conflict_v1','Wager request key conflict','A Prediction wager reused an entry key with a different round or number.','Moderate','medium',40)
 ) as rules(rule,title,explanation,confidence,severity,score) where rule=p_evidence.rule;
 v_key:=encode(sha256(convert_to(p_evidence.rule||':'||p_evidence.group_key,'UTF8')),'hex');
 -- A consistent order in the committed detector and this key lock make replay and same-wallet concurrency safe.
 perform pg_advisory_xact_lock(hashtextextended('fraud-rule:'||v_key,0));
 select * into v_case from fraud_private.cases where rule_key=v_key for update;
 select array_agg(id order by id) into v_accounts from (
  select distinct id from unnest(p_evidence.account_ids) id where id is not null order by id limit 100
 ) accounts;
 if cardinality(v_accounts)=0 or v_accounts is null then return 0; end if;
 if v_case.id is not null then
  v_new_accounts:=not (v_case.assessment->'accountIds' @> to_jsonb(v_accounts));
  if not v_new_accounts and (v_case.assessment->'findings'->0->'sourceIds' @> to_jsonb(p_evidence.source_ids)) then return 0; end if;
  -- Keep current corroborating references plus prior accounts with bounded payload size.
  select array_agg(id) into v_accounts from (
   select id from (
    select id,0 as priority from unnest(v_accounts) id
    union all select value::uuid,1 from jsonb_array_elements_text(v_case.assessment->'accountIds')
   ) each_id group by id order by min(priority),id limit 100
  ) all_accounts;
 end if;
 select array_agg(id) into v_sources from (
  select id from (
   select id,0 as priority from unnest(p_evidence.source_ids) id
   union all select value,1 from jsonb_array_elements_text(coalesce(v_case.assessment->'findings'->0->'sourceIds','[]'::jsonb))
  ) each_id group by id order by min(priority),id limit 150
 ) sources;
 v_latest:=greatest(p_evidence.occurred_at,(v_case.assessment->>'sampledAt')::timestamptz);
 v_assessment:=jsonb_build_object(
  'kind','rule','mode','monitoring_only','rule',p_evidence.rule,'title',v_title,'confidence',v_confidence,
  'score',v_score,'severity',v_severity,'accountIds',v_accounts,'sampledAt',v_latest,'truncated',true,
  'findings',jsonb_build_array(jsonb_build_object('rule',p_evidence.rule,'family','independent','points',v_score,
    'explanation',v_explanation,'accountIds',v_accounts,'sourceIds',v_sources))
 );
 if v_case.id is null then
  insert into fraud_private.cases(kind,rule_key,score,severity,assessment,fingerprint)
   values('rule',v_key,v_score,v_severity,v_assessment,v_notification) returning * into v_case;
  v_alert:=1;
 else
  v_status:=case when v_new_accounts and v_case.status in ('dismissed','resolved') then 'open' else v_case.status end;
  if v_status<>v_case.status then v_alert:=1; end if;
  update fraud_private.cases set assessment=v_assessment,status=v_status,
   version=version+v_new_accounts::integer,updated_at=case when v_new_accounts then now() else updated_at end
   where id=v_case.id;
 end if;
 if v_alert=1 then
  insert into fraud_private.alerts(case_id,fingerprint,severity) values(v_case.id,v_notification,v_severity);
  insert into fraud_private.audit(case_id,action,next_status) values(v_case.id,p_evidence.rule,'open');
 end if;
 return v_alert;
end $$;

create function fraud_private.evaluate_committed_rules(p_user_id uuid)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare
 v_type text; v_ev fraud_private.rule_evidence; v_latest timestamptz;
 v_evaluated integer:=0; v_matches integer:=0; v_alerts integer:=0;
 v_rule_matches integer; v_rule_alerts integer; v_rule_latest timestamptz;
 v_errors text[]:='{}';
begin
 foreach v_type in array array['destination','conversation','referral','coordinated_referral','game','withdrawal'] loop
  v_rule_matches:=0; v_rule_alerts:=0; v_rule_latest:=null;
  begin
   for v_ev in
    select * from fraud_private.read_committed_rule(nullif(v_type,'coordinated_referral'),p_user_id)
      where v_type<>'coordinated_referral'
    union all
    select * from fraud_private.read_coordinated_referral_rewards(p_user_id)
      where v_type='coordinated_referral'
    order by rule,group_key
   loop
    v_rule_alerts:=v_rule_alerts+fraud_private.save_rule_finding(v_ev);
    v_rule_matches:=v_rule_matches+1;
    v_rule_latest:=greatest(v_rule_latest,v_ev.occurred_at);
   end loop;
   v_matches:=v_matches+v_rule_matches;
   v_alerts:=v_alerts+v_rule_alerts;
   v_latest:=greatest(v_latest,v_rule_latest);
   v_evaluated:=v_evaluated+1;
  exception when others then
   v_errors:=array_append(v_errors,sqlstate);
  end;
 end loop;
 return jsonb_build_object('evaluated',v_evaluated,'matches',v_matches,'alerts',v_alerts,
  'latestEvent',v_latest,'errors',v_errors);
end $$;

revoke all on function fraud_private.evaluate_committed_rules(uuid) from public,anon,authenticated,service_role;

create or replace function public.fraud_save_assessment(p_actor_id uuid,p_user_id uuid,p_assessment jsonb,p_events jsonb,p_fingerprint text)
returns jsonb language plpgsql security definer set search_path=pg_catalog set lock_timeout='400ms' as $$
declare v_assessment jsonb; v_rules jsonb;
begin
 perform fraud_private.require_staff(p_actor_id,true);
 v_assessment:=fraud_private.save_assessment(p_actor_id,p_user_id,p_assessment,p_events,p_fingerprint);
 -- A staff inspection evaluates existing records even if no heartbeat has run.
 -- Keep these checks separate from automatic health and its per-account cooldown.
 v_rules:=fraud_private.evaluate_committed_rules(p_user_id);
 return v_assessment||jsonb_build_object('rules',v_rules);
end $$;

create or replace function public.fraud_process_activity(p_user_id uuid,p_network_key text,p_window_hours integer)
returns void language plpgsql security definer set search_path=pg_catalog set lock_timeout='400ms' as $$
declare
 v_now timestamptz:=clock_timestamp(); v_result jsonb; v_error text;
begin
 perform fraud_private.require_service();
 if p_user_id is null then raise exception 'Subject required'; end if;
 if p_network_key is not null then
  begin
   perform fraud_private.observe_network(p_user_id,p_network_key,p_window_hours);
  exception when others then
   perform fraud_private.record_health('shared_ip',p_user_id,null,0,0,sqlstate);
  end;
 end if;
 if exists(select 1 from fraud_private.activity_rule_checks where user_id=p_user_id and checked_at>v_now-interval '15 minutes') then return; end if;
 insert into fraud_private.activity_rule_checks as a(user_id,checked_at) values(p_user_id,v_now)
 on conflict(user_id) do update set checked_at=excluded.checked_at where a.checked_at<=v_now-interval '15 minutes';
 if not found then return; end if;
 v_result:=fraud_private.evaluate_committed_rules(p_user_id);
 for v_error in select jsonb_array_elements_text(v_result->'errors') loop
  perform fraud_private.record_health('activity',p_user_id,null,0,0,v_error);
 end loop;
 perform fraud_private.record_health('activity',p_user_id,(v_result->>'latestEvent')::timestamptz,
  (v_result->>'evaluated')::integer,(v_result->>'alerts')::integer);
 delete from fraud_private.activity_rule_checks where ctid in (
  select ctid from fraud_private.activity_rule_checks where checked_at<=now()-interval '30 days'
  order by checked_at limit 40 for update skip locked);
 perform fraud_private.prune_monitoring();
end $$;

$definitions$;
 execute format('set local role %I',migration_role);
end
$monitor_functions$;
revoke create on schema public,fraud_private from aiearn_fraud_monitor;
revoke aiearn_fraud_monitor from current_user;
notify pgrst,'reload schema';
commit;
