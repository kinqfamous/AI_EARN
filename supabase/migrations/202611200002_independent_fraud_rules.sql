-- Independent rules read committed state and verified server observations.
-- The monitoring role may write cases only. No application table is a trigger target.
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

alter table fraud_private.cases add column rule_key text;
create unique index fraud_independent_case_key on fraud_private.cases(rule_key) where rule_key is not null;
create index fraud_independent_case_accounts on fraud_private.cases using gin((assessment->'accountIds') jsonb_path_ops) where kind='rule';
create table fraud_private.activity_rule_checks (
 user_id uuid primary key,
 checked_at timestamptz not null
);
create index fraud_activity_rule_checks_expiry on fraud_private.activity_rule_checks(checked_at);
alter table fraud_private.activity_rule_checks enable row level security;
revoke all on fraud_private.activity_rule_checks from public,anon,authenticated,service_role;
grant select,insert,update,delete on fraud_private.activity_rule_checks to aiearn_fraud_monitor;
create policy fraud_activity_check_runtime on fraud_private.activity_rule_checks to aiearn_fraud_monitor using(true) with check(true);

create index fraud_game_recent_failed_settlement on public.diamond_flip_flips(last_attempt_at desc,id)
 where status='accepted' and attempts>=3;

create type fraud_private.rule_evidence as (
 rule text, group_key text, account_ids uuid[], source_ids text[], occurred_at timestamptz
);

-- Source queries run under the existing migration owner to retain the Auth/RLS boundary.
-- Outputs contain only the source references, matched account IDs and timestamps.
create function fraud_private.read_committed_rule(p_type text,p_user_id uuid,p_reference uuid default null)
returns setof fraud_private.rule_evidence language plpgsql stable security definer set search_path=pg_catalog as $$
declare v_since timestamptz:=now()-interval '30 days';
begin
 case p_type
 when 'destination' then
  return query
  with subject as materialized (
   select id,destination_wallet,submitted_at from public.withdrawals where user_id=p_user_id and submitted_at>=v_since and (p_reference is null or id=p_reference)
   order by submitted_at desc,id limit 20
  ), destinations as (
   select distinct on (destination_wallet) * from subject order by destination_wallet,submitted_at desc,id
  )
  select 'shared_solana_destination_v1',
   encode(sha256(convert_to(d.destination_wallet,'UTF8')),'hex'),
   array_prepend(p_user_id,matched.accounts),array_prepend(d.id::text,matched.sources),
   greatest(d.submitted_at,matched.latest)
  from destinations d cross join lateral (
   select array_agg(distinct m.user_id) accounts,array_agg(m.id::text order by m.submitted_at desc,m.id) sources,max(m.submitted_at) latest
   from (
    select w.id,w.user_id,w.submitted_at from public.withdrawals w
    where w.destination_wallet=d.destination_wallet and w.user_id<>p_user_id and w.submitted_at>=v_since
    order by w.submitted_at desc,w.id limit 50
   ) m
  ) matched where cardinality(matched.accounts)>0;
 when 'conversation' then
  return query
  with recent as materialized (
   select id,earned_at from public.eligible_chat_earning_events where user_id=p_user_id and earned_at>=now()-interval '14 days'
   order by earned_at desc,id limit 150
  ), intervals as (
   select id,earned_at,(earned_at at time zone 'UTC')::date as day,
    extract(epoch from earned_at-lag(earned_at) over (partition by (earned_at at time zone 'UTC')::date order by earned_at,id)) as gap
   from recent
  ), repeated as (
   select day,floor(gap*10) as cadence,array_agg(id::text order by earned_at,id) as sources,max(earned_at) latest
   from intervals where gap>=1 and gap<=20 group by day,floor(gap*10) having count(*)>=6
  ), candidate as (
   select cadence,max(latest) latest from repeated group by cadence having count(*)>=3
   order by max(latest) desc,cadence limit 1
  )
  select 'rewarded_conversation_cadence_v1',p_user_id::text,array[p_user_id],
   array(select id from repeated r cross join unnest(r.sources) id where r.cadence=c.cadence order by r.latest desc,id limit 50),c.latest
  from candidate c;
 when 'referral' then
  return query
  with referrers as (
   select p_user_id as id union
   select referrer_user_id from public.referral_relationships where referred_user_id=p_user_id and status='active'
  ), invited as materialized (
   select r.id as referrer,a.id,a.referred_user_id,a.attributed_at
   from referrers r cross join lateral (
    select id,referred_user_id,attributed_at from public.referral_relationships
    where referrer_user_id=r.id and status='active' and attributed_at>=v_since
    order by attributed_at desc,id limit 100
   ) a
  ), active_invites as materialized (
   select i.*,e.id as earning_id,e.earned_at
   from invited i join auth.users u on u.id=i.referred_user_id
   cross join lateral (
    select id,earned_at from public.eligible_chat_earning_events
    where user_id=i.referred_user_id and earned_at>=i.attributed_at and earned_at<i.attributed_at+interval '1 hour'
    order by earned_at,id limit 1
   ) e
   where abs(extract(epoch from i.attributed_at-u.created_at))<=3600
  )
  select 'referral_activation_burst_v1',r.id::text,array_prepend(r.id,burst.accounts),
    burst.referrals||burst.earnings,burst.latest
  from referrers r cross join lateral (
   select array_agg(a.referred_user_id order by a.attributed_at,a.id) accounts,
    array_agg(a.id::text order by a.attributed_at,a.id) referrals,
    array_agg(a.earning_id::text order by a.attributed_at,a.id) earnings,max(a.earned_at) latest
   from active_invites a where a.referrer=r.id
   group by date_bin(interval '10 minutes',a.attributed_at,'2000-01-01 UTC'::timestamptz)
   having count(*)>=3 order by max(a.earned_at) desc limit 1
  ) burst;
 when 'game' then
  return query
  select 'diamond_flip_settlement_stalled_v1',f.id::text,array[p_user_id],array[f.id::text],f.last_attempt_at
  from public.diamond_flip_flips f where f.user_id=p_user_id and f.status='accepted' and (p_reference is null or f.id=p_reference)
   and f.accepted_at>=v_since and f.accepted_at<now()-interval '15 minutes' and f.attempts>=3 and f.last_attempt_at is not null
  order by f.accepted_at desc,f.id limit 20;
 when 'withdrawal' then
  return query
  select 'withdrawal_reconciliation_v1',w.id::text,array[p_user_id],array[w.id::text],w.updated_at
  from (
   select id,status,updated_at from public.withdrawals where user_id=p_user_id and submitted_at>=v_since and (p_reference is null or id=p_reference)
   order by submitted_at desc,id limit 50
  ) w where w.status in ('reconciliation_required','failed_review_required');
 else raise exception 'Unknown committed monitoring rule';
 end case;
end $$;

create function fraud_private.read_attempt_rule(p_type text,p_user_id uuid,p_ref text,p_context jsonb)
returns setof fraud_private.rule_evidence language plpgsql stable security definer set search_path=pg_catalog as $$
declare v_ref uuid; v_proof text;
begin
 if p_type<>'social_proof' then
  if p_ref !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return; end if;
  v_ref:=p_ref::uuid;
 end if;
 case p_type
 when 'reward_replay' then
  return query
  select 'chat_reward_replay_v1',e.id::text,array[p_user_id,e.user_id],array[e.id::text,e.chat_request_id::text],now()
  from public.eligible_chat_earning_events e left join public.chat_messages m on m.id=e.chat_request_id and m.role='user'
  where e.chat_request_id=v_ref and (
   e.user_id<>p_user_id or (m.user_id=p_user_id and m.conversation_id::text<>lower(p_context->>'conversationId'))
  );
 when 'foreign_entitlement' then
  return query
  select 'foreign_reward_entitlement_v1',e.id::text,array[p_user_id,e.user_id],array[e.id::text],now()
  from public.earning_entitlements e where e.id=v_ref and e.user_id<>p_user_id;
 when 'task_proof' then
  v_proof:=case when p_context ? 'xPostUrl' then 'x:'||substring(p_context->>'xPostUrl' from '/status/([0-9]+)')
   when p_context->>'publicUrl' ~ '^https://(www[.]|mobile[.])?(x[.]com|twitter[.]com)/([A-Za-z0-9_]+/status/|i/web/status/)[1-9][0-9]*'
    then 'x:'||substring(p_context->>'publicUrl' from '/status/([0-9]+)')
   else nullif(p_context->>'publicUrl','') end;
  return query
  select 'campaign_proof_reuse_v1',s.id::text,array[p_user_id,s.user_id],array[s.id::text,s.campaign_id::text],now()
  from public.earning_submissions s where s.campaign_id=v_ref and s.proof_key=v_proof and s.user_id<>p_user_id;
 when 'social_proof' then
  return query
  select 'social_post_reuse_v1',s.id::text,array[p_user_id,s.user_id],array[s.id::text],now()
  from public.social_task_submissions s where s.task_id=p_ref and s.post_id=p_context->>'postId' and s.user_id<>p_user_id;
 when 'payment_signature' then
  return query
  select 'cross_account_payment_signature_v1',p.intent_id::text||':'||p.signature,array[p_user_id,p.user_id],
   array[p.intent_id::text,v_ref::text,p.signature],now()
  from public.crypto_payments p join public.payment_intents i on i.id=v_ref and i.user_id=p_user_id
  where p.signature=p_context->>'signature' and p.user_id<>p_user_id and p.intent_id is not null
   and p.status in ('approved','verified_awaiting_approval','manual_review');
 when 'payment_invoice_key' then
  return query
  select 'payment_invoice_key_conflict_v1',i.id::text,array[p_user_id,i.user_id],array[i.id::text],now()
  from public.payment_intents i where i.idempotency_key=v_ref
   and (i.user_id<>p_user_id or i.plan_id<>p_context->>'planId');
 when 'prediction_wager' then
  if jsonb_typeof(p_context->'entries') is distinct from 'array'
   or jsonb_array_length(p_context->'entries') not between 1 and 100 then return; end if;
  return query
  select 'prediction_wager_key_conflict_v1',e.id::text,array[p_user_id],array[e.id::text,e.round_id::text,v_ref::text],now()
  from jsonb_to_recordset(p_context->'entries') as input(key uuid,number integer)
  join public.prediction_entries e on e.user_id=p_user_id and e.idempotency_key=input.key
  where e.round_id<>v_ref or e.number<>input.number
  order by e.id limit 20;
 else raise exception 'Unknown monitoring attempt';
 end case;
end $$;

-- Signals run after the producer commits. The database re-reads the specific
-- source and derives affected accounts from authoritative rows.
create function fraud_private.read_committed_signal(p_source text,p_references uuid[])
returns setof fraud_private.rule_evidence language plpgsql stable security definer set search_path=pg_catalog as $$
begin
 if p_source in ('withdrawal_submitted','withdrawal_outcome') then
  return query
  select e.*
  from public.withdrawals w cross join lateral fraud_private.read_committed_rule(
   case when p_source='withdrawal_submitted' then 'destination' else 'withdrawal' end,w.user_id,w.id
  ) e where w.id=any(p_references);
 elsif p_source='game_retry' then
  return query
  select e.* from (
   select id,user_id from public.diamond_flip_flips
   where status='accepted' and attempts>=3 and last_attempt_at>=now()-interval '2 minutes'
   order by last_attempt_at desc,id limit 30
  ) f cross join lateral fraud_private.read_committed_rule('game',f.user_id,f.id) e;
 end if;
end $$;

revoke all on function fraud_private.read_committed_rule(text,uuid,uuid),fraud_private.read_attempt_rule(text,uuid,text,jsonb),
 fraud_private.read_committed_signal(text,uuid[])
 from public,anon,authenticated,service_role;
grant execute on function fraud_private.read_committed_rule(text,uuid,uuid),fraud_private.read_attempt_rule(text,uuid,text,jsonb),
 fraud_private.read_committed_signal(text,uuid[])
 to aiearn_fraud_monitor;

do $monitor_functions$
declare migration_role name:=current_user;
begin
 execute 'set local role aiearn_fraud_monitor';
 execute $definitions$
create function fraud_private.save_rule_finding(p_evidence fraud_private.rule_evidence)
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

create or replace function public.fraud_process_activity(p_user_id uuid,p_network_key text,p_window_hours integer)
returns void language plpgsql security definer set search_path=pg_catalog set lock_timeout='400ms' as $$
declare
 v_now timestamptz:=clock_timestamp(); v_type text; v_ev fraud_private.rule_evidence;
 v_latest timestamptz; v_evaluated integer:=0; v_found integer:=0; v_error text;
 v_rule_found integer; v_rule_latest timestamptz;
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
 foreach v_type in array array['destination','conversation','referral','game','withdrawal'] loop
  v_rule_found:=0; v_rule_latest:=null;
  begin
   for v_ev in select * from fraud_private.read_committed_rule(v_type,p_user_id) order by rule,group_key loop
    v_rule_found:=v_rule_found+fraud_private.save_rule_finding(v_ev);
    v_rule_latest:=greatest(v_rule_latest,v_ev.occurred_at);
   end loop;
   v_found:=v_found+v_rule_found;
   v_latest:=greatest(v_latest,v_rule_latest);
   v_evaluated:=v_evaluated+1;
  exception when others then
   v_error:=sqlstate;
   perform fraud_private.record_health('activity',p_user_id,null,0,0,v_error);
  end;
 end loop;
 perform fraud_private.record_health('activity',p_user_id,v_latest,v_evaluated,v_found);
 delete from fraud_private.activity_rule_checks where ctid in (
  select ctid from fraud_private.activity_rule_checks where checked_at<=now()-interval '30 days'
  order by checked_at limit 40 for update skip locked);
 perform fraud_private.prune_monitoring();
end $$;

create function public.fraud_record_attempt(p_user_id uuid,p_type text,p_reference text,p_context jsonb)
returns void language plpgsql security definer set search_path=pg_catalog set lock_timeout='400ms' as $$
declare v_ev fraud_private.rule_evidence; v_found integer:=0;
begin
 perform fraud_private.require_service();
 if p_user_id is null or p_reference is null or length(p_reference)>100
  or jsonb_typeof(p_context) is distinct from 'object' or length(p_context::text)>12000 or p_type is null
  or p_type not in ('reward_replay','foreign_entitlement','task_proof','social_proof','payment_signature','payment_invoice_key','prediction_wager')
 then raise exception 'Invalid monitoring attempt'; end if;
 begin
  for v_ev in select * from fraud_private.read_attempt_rule(p_type,p_user_id,p_reference,p_context) order by rule,group_key loop
   v_found:=v_found+fraud_private.save_rule_finding(v_ev);
  end loop;
  perform fraud_private.record_health('attempts',p_user_id,now(),1,v_found);
 exception when others then
  perform fraud_private.record_health('attempts',p_user_id,null,0,0,sqlstate);
 end;
end $$;

create function public.fraud_record_committed_signal(p_source text,p_references uuid[])
returns void language plpgsql security definer set search_path=pg_catalog set lock_timeout='400ms' as $$
declare v_ev fraud_private.rule_evidence; v_found integer:=0; v_count integer:=0; v_latest timestamptz;
 v_actor uuid;
begin
 perform fraud_private.require_service();
 if p_source is null or p_source not in ('withdrawal_submitted','withdrawal_outcome','game_retry')
  or p_references is null or cardinality(p_references)>100 then raise exception 'Invalid committed signal'; end if;
 for v_ev in select * from fraud_private.read_committed_signal(p_source,p_references) order by rule,group_key loop
  v_found:=v_found+fraud_private.save_rule_finding(v_ev);
  v_count:=v_count+1;
  v_latest:=greatest(v_latest,v_ev.occurred_at);
  v_actor:=v_ev.account_ids[1];
 end loop;
 if v_actor is not null then perform fraud_private.record_health('activity',v_actor,v_latest,v_count,v_found); end if;
end $$;

revoke all on function fraud_private.save_rule_finding(fraud_private.rule_evidence) from public,anon,authenticated,service_role;
revoke all on function public.fraud_record_attempt(uuid,text,text,jsonb),public.fraud_record_committed_signal(text,uuid[]) from public,anon,authenticated;
grant execute on function public.fraud_record_attempt(uuid,text,text,jsonb),public.fraud_record_committed_signal(text,uuid[]) to service_role;
$definitions$;
 execute format('set local role %I',migration_role);
end
$monitor_functions$;
revoke create on schema public,fraud_private from aiearn_fraud_monitor;
revoke aiearn_fraud_monitor from current_user;
notify pgrst,'reload schema';
commit;
