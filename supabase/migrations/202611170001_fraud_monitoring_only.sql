-- LOCAL REVIEW ONLY. Monitoring is deliberately absent from all operational transactions.
-- No business triggers, enforcement callbacks, payout holds or financial mutations.
begin;
create role aiearn_fraud_monitor nologin noinherit;
create schema fraud_private;
revoke all on schema fraud_private from public,anon,authenticated,service_role;
grant usage on schema public,auth,fraud_private to aiearn_fraud_monitor;
grant execute on function auth.jwt() to aiearn_fraud_monitor;

-- This role owns only monitoring objects. It is not a member of service_role.
grant select on public.admin_staff_roles,public.withdrawals,public.eligible_chat_earning_events,
 public.referral_relationships,public.referral_reward_ledger,public.crypto_payments,
 public.earning_entitlements,public.earning_claims,public.diamond_flip_flips,public.prediction_entries
 to aiearn_fraud_monitor;
grant select(id,created_at) on auth.users to aiearn_fraud_monitor;
-- RLS read policies confer no INSERT/UPDATE/DELETE authority.
create policy fraud_observe_users on auth.users for select to aiearn_fraud_monitor using(true);
create policy fraud_observe_staff on public.admin_staff_roles for select to aiearn_fraud_monitor using(true);
create policy fraud_observe_withdrawals on public.withdrawals for select to aiearn_fraud_monitor using(true);
create policy fraud_observe_rewards on public.eligible_chat_earning_events for select to aiearn_fraud_monitor using(true);
create policy fraud_observe_referrals on public.referral_relationships for select to aiearn_fraud_monitor using(true);
create policy fraud_observe_referral_rewards on public.referral_reward_ledger for select to aiearn_fraud_monitor using(true);
create policy fraud_observe_payments on public.crypto_payments for select to aiearn_fraud_monitor using(true);
create policy fraud_observe_entitlements on public.earning_entitlements for select to aiearn_fraud_monitor using(true);
create policy fraud_observe_claims on public.earning_claims for select to aiearn_fraud_monitor using(true);
create policy fraud_observe_flip on public.diamond_flip_flips for select to aiearn_fraud_monitor using(true);
create policy fraud_observe_prediction on public.prediction_entries for select to aiearn_fraud_monitor using(true);
-- Supporting read indexes only; no operational values or validation rules are changed.
create index fraud_withdrawal_destination_recent on public.withdrawals(destination_wallet,submitted_at desc,id);
create index fraud_payment_user_recent on public.crypto_payments(user_id,detected_at desc,signature);

create table fraud_private.cases (
 id uuid primary key default gen_random_uuid(), user_id uuid not null unique,
 score integer not null check(score between 0 and 100), severity text not null check(severity in ('low','medium','high','critical')),
 assessment jsonb not null, fingerprint text not null,
 status text not null default 'open' check(status in ('open','under_review','dismissed','escalated','resolved')),
 assigned_to uuid, version integer not null default 1, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index fraud_cases_updated on fraud_private.cases(updated_at desc,id);
create table fraud_private.events (
 event_key text primary key, user_id uuid not null, category text not null,
 source_id text not null, outcome text not null, occurred_at timestamptz not null,
 collected_at timestamptz not null default now()
);
create index fraud_events_user_time on fraud_private.events(user_id,occurred_at desc);
create index fraud_events_retention on fraud_private.events(collected_at);
create table fraud_private.audit (
 id bigint generated always as identity primary key, case_id uuid not null references fraud_private.cases(id),
 actor_id uuid not null, action text not null, note text, previous_status text, next_status text,
 assessment jsonb, created_at timestamptz not null default now()
);
create index fraud_audit_case on fraud_private.audit(case_id,created_at desc);
create table fraud_private.alerts (
 id uuid primary key default gen_random_uuid(), case_id uuid not null references fraud_private.cases(id),
 fingerprint text not null, severity text not null, created_at timestamptz not null default now(),
 unique(case_id,fingerprint)
);
create table fraud_private.alert_reads (
 alert_id uuid not null references fraud_private.alerts(id), actor_id uuid not null,
 read_at timestamptz not null default now(), primary key(alert_id,actor_id)
);
alter table fraud_private.cases enable row level security;
alter table fraud_private.events enable row level security;
alter table fraud_private.audit enable row level security;
alter table fraud_private.alerts enable row level security;
alter table fraud_private.alert_reads enable row level security;
revoke all on all tables in schema fraud_private from public,anon,authenticated,service_role;
grant select,insert,update on fraud_private.cases to aiearn_fraud_monitor;
grant select,insert,delete on fraud_private.events to aiearn_fraud_monitor;
grant select,insert on fraud_private.audit,fraud_private.alerts,fraud_private.alert_reads to aiearn_fraud_monitor;
grant usage,select on all sequences in schema fraud_private to aiearn_fraud_monitor;
create policy fraud_case_access on fraud_private.cases to aiearn_fraud_monitor using(true) with check(true);
create policy fraud_event_access on fraud_private.events to aiearn_fraud_monitor using(true) with check(true);
create policy fraud_audit_access on fraud_private.audit for select to aiearn_fraud_monitor using(true);
create policy fraud_audit_append on fraud_private.audit for insert to aiearn_fraud_monitor with check(true);
create policy fraud_alert_access on fraud_private.alerts for select to aiearn_fraud_monitor using(true);
create policy fraud_alert_append on fraud_private.alerts for insert to aiearn_fraud_monitor with check(true);
create policy fraud_read_access on fraud_private.alert_reads for select to aiearn_fraud_monitor using(true);
create policy fraud_read_append on fraud_private.alert_reads for insert to aiearn_fraud_monitor with check(true);

create function fraud_private.require_staff(p_actor_id uuid, p_primary boolean default false)
returns void language plpgsql set search_path=pg_catalog as $$
declare v_role text;
begin
 if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
 select role into v_role from public.admin_staff_roles where user_id=p_actor_id;
 if v_role is null or v_role not in ('super_admin','moderator') or (p_primary and v_role <> 'super_admin') then
  raise exception 'Authorized staff required';
 end if;
end $$;
revoke all on function fraud_private.require_staff(uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function fraud_private.require_staff(uuid,boolean) to aiearn_fraud_monitor;

create function fraud_private.can_review(p_actor_id uuid,p_case_id uuid)
returns boolean language sql stable set search_path=pg_catalog as $$
 select exists(select 1 from public.admin_staff_roles where user_id=p_actor_id and role='super_admin')
  or exists(select 1 from fraud_private.cases where id=p_case_id and assigned_to=p_actor_id)
$$;
revoke all on function fraud_private.can_review(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function fraud_private.can_review(uuid,uuid) to aiearn_fraud_monitor;

create function public.fraud_sample_activity(p_user_id uuid,p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_accounts jsonb; v_events jsonb; v_since timestamptz:=now()-interval '30 days';
begin
 perform fraud_private.require_staff(p_actor_id,true);
 if not exists(select 1 from auth.users where id=p_user_id) then raise exception 'Unknown subject'; end if;
 -- At most 20 subject destinations and 20 records per destination. Shared destinations
 -- never spread through intermediary accounts. Samples explicitly advertise incompleteness.
 with destinations as (
  select id,destination_wallet from public.withdrawals where user_id=p_user_id and submitted_at>=v_since
  order by submitted_at desc,id limit 20
 ), matches as (
  select m.id,m.user_id from destinations d cross join lateral (
   select w.id,w.user_id from public.withdrawals w where w.destination_wallet=d.destination_wallet
    and w.user_id<>p_user_id and w.submitted_at>=v_since order by w.submitted_at desc,w.id limit 20
  ) m
 ), candidates as (
  select user_id,array_agg(distinct id order by id) as ids from matches group by user_id order by user_id limit 20
 ), accounts as (
  select p_user_id as user_id,'{}'::uuid[] as ids union all select user_id,ids from candidates
 )
 select jsonb_agg(jsonb_build_object('userId',a.user_id,'createdAt',u.created_at,
  'sharedWithdrawalIds',a.ids,
  'referralIds',coalesce((select jsonb_agg(r.id order by r.id) from public.referral_relationships r
   where r.status='active' and ((r.referrer_user_id=p_user_id and r.referred_user_id=a.user_id)
    or (r.referred_user_id=p_user_id and r.referrer_user_id=a.user_id))),'[]'::jsonb),
  'rewards',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'at',r.earned_at) order by r.earned_at,r.id)
   from (select id,earned_at from public.eligible_chat_earning_events where user_id=a.user_id and earned_at>=v_since
    order by earned_at desc,id limit 100) r),'[]'::jsonb)) order by a.user_id)
 into v_accounts from accounts a join auth.users u on u.id=a.user_id;

 -- Whitelist only identifiers, timestamps and committed outcomes; no chat, proof, IP,
 -- destination, session, amount, secret or unrevealed game seed is copied.
 select coalesce(jsonb_agg(jsonb_build_object('key',e.category||':'||e.id||':'||e.outcome,
  'category',e.category,'userId',p_user_id,'sourceId',e.id,'outcome',e.outcome,'occurredAt',e.at)
  order by e.category,e.id),'[]'::jsonb) into v_events from (
  (select 'withdrawal' category,id::text,status outcome,submitted_at at from public.withdrawals
    where user_id=p_user_id and submitted_at>=v_since order by submitted_at desc,id limit 100)
  union all (select 'conversation',id::text,'rewarded',earned_at from public.eligible_chat_earning_events
    where user_id=p_user_id and earned_at>=v_since order by earned_at desc,id limit 100)
  union all (select 'referral',id::text,event_type,created_at from public.referral_reward_ledger
    where referrer_user_id=p_user_id and created_at>=v_since order by created_at desc,id limit 100)
  union all (select 'payment',signature,status,detected_at from public.crypto_payments
    where user_id=p_user_id and detected_at>=v_since order by detected_at desc,signature limit 100)
  union all (select 'task',c.entitlement_id::text,'claimed',c.claimed_at from public.earning_claims c
    join public.earning_entitlements t on t.id=c.entitlement_id where t.user_id=p_user_id and c.claimed_at>=v_since
    order by c.claimed_at desc,c.entitlement_id limit 100)
  union all (select 'diamond_flip',id::text,status,created_at from public.diamond_flip_flips
    where user_id=p_user_id and created_at>=v_since order by created_at desc,id limit 100)
  union all (select 'prediction',id::text,'entered',created_at from public.prediction_entries
    where user_id=p_user_id and created_at>=v_since order by created_at desc,id limit 100)
 ) e;
 return jsonb_build_object('userId',p_user_id,'sampledAt',now(),'accounts',v_accounts,'events',v_events,
  'truncated',true); -- Always a bounded sample, never a complete history or accounting total.
end $$;

create function public.fraud_save_assessment(p_actor_id uuid,p_user_id uuid,p_assessment jsonb,p_events jsonb,p_fingerprint text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_case fraud_private.cases; v_previous text; v_changed boolean:=false;
begin
 perform fraud_private.require_staff(p_actor_id,true);
 if p_assessment->>'mode' is distinct from 'monitoring_only' or length(p_assessment::text)>100000
  or jsonb_typeof(p_assessment->'findings') is distinct from 'array'
  or coalesce((p_assessment->>'score')::integer,-1) not between 0 and 100
  or coalesce(p_assessment->>'severity','') not in ('low','medium','high','critical')
  or coalesce(p_fingerprint,'') !~ '^[a-f0-9]{64}$' or jsonb_typeof(p_events) is distinct from 'array'
  or jsonb_array_length(p_events)>700 then raise exception 'Invalid monitoring assessment'; end if;
 perform pg_advisory_xact_lock(hashtextextended('fraud:'||p_user_id::text,0));
 select * into v_case from fraud_private.cases where user_id=p_user_id for update;
 if v_case.id is null then
  insert into fraud_private.cases(user_id,score,severity,assessment,fingerprint,status)
   values(p_user_id,(p_assessment->>'score')::integer,p_assessment->>'severity',p_assessment,p_fingerprint,
    case when (p_assessment->>'score')::integer=0 then 'resolved' else 'open' end) returning * into v_case;
  v_changed:=true;
 elsif v_case.fingerprint<>p_fingerprint then
  v_previous:=v_case.status;
  update fraud_private.cases set score=(p_assessment->>'score')::integer,severity=p_assessment->>'severity',
   assessment=p_assessment,fingerprint=p_fingerprint,version=version+1,updated_at=now(),
   status=case when (p_assessment->>'score')::integer=0 then 'resolved' else 'open' end
   where id=v_case.id returning * into v_case;
  v_changed:=true;
 end if;
 insert into fraud_private.events(event_key,user_id,category,source_id,outcome,occurred_at)
 select x->>'key',p_user_id,x->>'category',x->>'sourceId',x->>'outcome',(x->>'occurredAt')::timestamptz
  from jsonb_array_elements(p_events) x where x->>'userId'=p_user_id::text
 on conflict(event_key) do nothing;
 if v_changed then
  insert into fraud_private.audit(case_id,actor_id,action,previous_status,next_status,assessment)
   values(v_case.id,p_actor_id,'assessment',v_previous,v_case.status,p_assessment);
  if v_case.score>0 then
   insert into fraud_private.alerts(case_id,fingerprint,severity) values(v_case.id,p_fingerprint,v_case.severity)
    on conflict(case_id,fingerprint) do nothing;
  end if;
 end if;
 -- Bounded retention, invoked only during explicit monitoring work. No background jobs.
 delete from fraud_private.events where event_key in (
  select event_key from fraud_private.events where collected_at<now()-interval '90 days' order by collected_at limit 1000
 );
 return jsonb_build_object('caseId',v_case.id,'version',v_case.version,'changed',v_changed,'mode','monitoring_only');
end $$;

create function public.fraud_notification_counts(p_actor_id uuid)
returns bigint language plpgsql security definer set search_path=pg_catalog as $$
begin
 perform fraud_private.require_staff(p_actor_id);
 return (select count(*) from fraud_private.alerts a where fraud_private.can_review(p_actor_id,a.case_id) and not exists(
  select 1 from fraud_private.alert_reads r where r.alert_id=a.id and r.actor_id=p_actor_id));
end $$;

create function public.fraud_review_case(p_actor_id uuid,p_case_id uuid,p_status text,p_note text,p_expected_version integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_case fraud_private.cases;
begin
 perform fraud_private.require_staff(p_actor_id);
 if not fraud_private.can_review(p_actor_id,p_case_id) then raise exception 'Assigned investigator required'; end if;
 if p_status is null or p_status not in ('under_review','dismissed','escalated','resolved') or p_note is null
  or length(btrim(p_note)) not between 8 and 2000 then raise exception 'Invalid investigation action'; end if;
 select * into strict v_case from fraud_private.cases where id=p_case_id for update;
 if p_expected_version is distinct from v_case.version then raise exception 'Version conflict'; end if;
 insert into fraud_private.audit(case_id,actor_id,action,note,previous_status,next_status)
  values(p_case_id,p_actor_id,'review',btrim(p_note),v_case.status,p_status);
 update fraud_private.cases set status=p_status,version=version+1,updated_at=now() where id=p_case_id;
 return jsonb_build_object('caseId',p_case_id,'version',v_case.version+1,'status',p_status,'mode','monitoring_only');
end $$;

create function public.fraud_assign_case(p_actor_id uuid,p_case_id uuid,p_reviewer_id uuid,p_note text,p_expected_version integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_case fraud_private.cases;
begin
 perform fraud_private.require_staff(p_actor_id,true);
 if p_note is null or length(btrim(p_note)) not between 8 and 2000 or not exists(
  select 1 from public.admin_staff_roles where user_id=p_reviewer_id and role in ('super_admin','moderator'))
 then raise exception 'Staff reviewer and reason required'; end if;
 select * into strict v_case from fraud_private.cases where id=p_case_id for update;
 if p_expected_version is distinct from v_case.version then raise exception 'Version conflict'; end if;
 update fraud_private.cases set assigned_to=p_reviewer_id,version=version+1,updated_at=now() where id=p_case_id;
 insert into fraud_private.audit(case_id,actor_id,action,note,assessment)
  values(p_case_id,p_actor_id,'assignment',btrim(p_note),jsonb_build_object('previousReviewer',v_case.assigned_to,'reviewer',p_reviewer_id));
 return jsonb_build_object('caseId',p_case_id,'version',v_case.version+1,'mode','monitoring_only');
end $$;

create function public.fraud_dashboard(p_actor_id uuid,p_case_id uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_result jsonb;
begin
 perform fraud_private.require_staff(p_actor_id);
 if p_case_id is not null then
  if not fraud_private.can_review(p_actor_id,p_case_id) then raise exception 'Assigned investigator required'; end if;
  select jsonb_build_object('case',to_jsonb(c),'history',coalesce((select jsonb_agg(to_jsonb(h) order by h.id desc)
   from (select * from fraud_private.audit where case_id=p_case_id order by id desc limit 100) h),'[]'::jsonb))
   into v_result from fraud_private.cases c where id=p_case_id;
  insert into fraud_private.alert_reads(alert_id,actor_id)
   select id,p_actor_id from fraud_private.alerts where case_id=p_case_id on conflict do nothing;
  return coalesce(v_result,'{}'::jsonb);
 end if;
 select jsonb_build_object('mode','monitoring_only','cases',coalesce((select jsonb_agg(to_jsonb(c) order by c.updated_at desc,c.id)
  from (select id,user_id,score,severity,status,version,assigned_to,updated_at from fraud_private.cases where fraud_private.can_review(p_actor_id,id) order by updated_at desc,id limit 100) c),'[]'::jsonb),
  'unreadAlerts',(select count(*) from fraud_private.alerts a where fraud_private.can_review(p_actor_id,a.case_id) and not exists(select 1 from fraud_private.alert_reads r where r.alert_id=a.id and r.actor_id=p_actor_id)),
  'openCases',(select count(*) from fraud_private.cases where fraud_private.can_review(p_actor_id,id) and status in ('open','under_review','escalated')),
  'highRiskCases',(select count(*) from fraud_private.cases where fraud_private.can_review(p_actor_id,id) and severity in ('high','critical') and status in ('open','under_review','escalated')))
 into v_result;
 return v_result;
end $$;

-- Expose only fixed, staff-gated RPCs to the backend. No dynamic SQL, caller-selected
-- RPC names or operational write privileges are available to their owner.
-- Hosted migration users are not superusers. Ownership transfer requires SET
-- membership in the new owner, in addition to its temporary schema CREATE grant.
-- PG16+ role creators receive ADMIN membership with SET disabled, so explicitly
-- enable SET rather than relying on GRANT's defaults for an existing membership.
do $ownership_membership$
begin
 if current_setting('server_version_num')::integer >= 160000 then
  execute format('grant aiearn_fraud_monitor to %I with inherit false, set true',current_user);
 else
  execute format('grant aiearn_fraud_monitor to %I',current_user);
 end if;
end
$ownership_membership$;
-- Finalize RPC ACLs while the migration user still owns the functions.
-- SET membership intentionally does not inherit the limited role's privileges.
grant create on schema public to aiearn_fraud_monitor;
revoke all on function public.fraud_sample_activity(uuid,uuid),public.fraud_save_assessment(uuid,uuid,jsonb,jsonb,text),
 public.fraud_review_case(uuid,uuid,text,text,integer),public.fraud_dashboard(uuid,uuid) from public,anon,authenticated;
grant execute on function public.fraud_sample_activity(uuid,uuid),public.fraud_save_assessment(uuid,uuid,jsonb,jsonb,text),
 public.fraud_review_case(uuid,uuid,text,text,integer),public.fraud_dashboard(uuid,uuid) to service_role;
revoke all on function public.fraud_notification_counts(uuid) from public,anon,authenticated;
grant execute on function public.fraud_notification_counts(uuid) to service_role;
revoke all on function public.fraud_assign_case(uuid,uuid,uuid,text,integer) from public,anon,authenticated;
grant execute on function public.fraud_assign_case(uuid,uuid,uuid,text,integer) to service_role;
alter function public.fraud_sample_activity(uuid,uuid) owner to aiearn_fraud_monitor;
alter function public.fraud_save_assessment(uuid,uuid,jsonb,jsonb,text) owner to aiearn_fraud_monitor;
alter function public.fraud_review_case(uuid,uuid,text,text,integer) owner to aiearn_fraud_monitor;
alter function public.fraud_dashboard(uuid,uuid) owner to aiearn_fraud_monitor;
alter function public.fraud_notification_counts(uuid) owner to aiearn_fraud_monitor;
alter function public.fraud_assign_case(uuid,uuid,uuid,text,integer) owner to aiearn_fraud_monitor;
revoke create on schema public from aiearn_fraud_monitor;
-- Membership points from the migration user to the limited role, never the
-- reverse. Remove the temporary grant after all owner-only ACL changes finish.
revoke aiearn_fraud_monitor from current_user;
commit;
