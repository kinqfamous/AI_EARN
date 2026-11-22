-- Event-driven monitoring. The runtime can mutate only fraud-private state.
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

-- A shared-IP case belongs to an address episode, independently of any user's assessment.
alter table fraud_private.cases alter column user_id drop not null;
alter table fraud_private.cases add column kind text not null default 'account'
 check(kind in ('account','shared_ip','rule'));
alter table fraud_private.cases add constraint fraud_case_subject_check
 check((kind='account')=(user_id is not null));
alter table fraud_private.audit alter column actor_id drop not null;
create table fraud_private.network_groups (
 network_key text primary key,
 case_id uuid unique references fraud_private.cases(id),
 episode_started_at timestamptz not null,
 last_seen timestamptz not null,
 visible_until timestamptz,
 window_hours integer not null,
 last_near_time timestamptz
);
create index fraud_network_groups_expiry on fraud_private.network_groups(last_seen);
create table fraud_private.network_observations (
 network_key text not null,
 user_id uuid not null,
 first_event uuid not null default gen_random_uuid(),
 last_event uuid not null default gen_random_uuid(),
 first_seen timestamptz not null,
 last_seen timestamptz not null,
 primary key(network_key,user_id)
);
create index fraud_network_observations_recent on fraud_private.network_observations(network_key,last_seen desc,user_id);
create index fraud_network_observations_account on fraud_private.network_observations(user_id,last_seen desc);
create index fraud_network_observations_expiry on fraud_private.network_observations(last_seen);
create table fraud_private.monitoring_health (
 engine text not null,
 bucket date not null,
 shard integer not null,
 last_evaluated timestamptz,
 last_event timestamptz,
 evaluated bigint not null default 0,
 findings bigint not null default 0,
 last_error timestamptz,
 last_error_code text,
 failure_count bigint not null default 0,
 primary key(engine,bucket,shard)
);
create index fraud_monitoring_health_expiry on fraud_private.monitoring_health(bucket);

do $tables$
declare relation text;
begin
 foreach relation in array array['network_groups','network_observations','monitoring_health'] loop
  execute format('alter table fraud_private.%I enable row level security',relation);
  execute format('revoke all on fraud_private.%I from public,anon,authenticated,service_role',relation);
  execute format('grant select,insert,update,delete on fraud_private.%I to aiearn_fraud_monitor',relation);
  execute format('create policy fraud_runtime_access on fraud_private.%I to aiearn_fraud_monitor using(true) with check(true)',relation);
 end loop;
end
$tables$;

-- Source readers run with the existing Auth-capable migration owner. The
-- limited monitor gets only fixed read interfaces and the public RPC ACLs stay private.
create function fraud_private.account_names(p_ids uuid[])
returns table(user_id uuid,username text) language sql stable security definer set search_path=pg_catalog as $$
 select p.user_id,p.username from public.profiles p where p.user_id=any(p_ids)
$$;
create function fraud_private.direct_account_links(p_first uuid,p_second uuid)
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 with destinations as (
  select id,destination_wallet from public.withdrawals where user_id=p_first and submitted_at>=now()-interval '30 days'
  order by submitted_at desc,id limit 20
 ), destination_matches as (
  select d.id as first_id,w.id as second_id from destinations d cross join lateral (
   select id from public.withdrawals where user_id=p_second and destination_wallet=d.destination_wallet
    and submitted_at>=now()-interval '30 days'
   order by submitted_at desc,id limit 20
  ) w
 )
 select jsonb_build_object(
  'referralIds',coalesce((select jsonb_agg(r.id) from public.referral_relationships r
   where (r.referrer_user_id,r.referred_user_id) in ((p_first,p_second),(p_second,p_first))),'[]'::jsonb),
  'withdrawalMatches',coalesce((select jsonb_agg(to_jsonb(m)) from destination_matches m),'[]'::jsonb)
 )
$$;
create function fraud_private.read_activity(p_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare v_accounts jsonb; v_events jsonb; v_since timestamptz:=now()-interval '30 days';
begin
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

create or replace function fraud_private.sample_activity(p_user_id uuid,p_actor_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
begin
 perform fraud_private.require_staff(p_actor_id,true);
 return fraud_private.read_activity(p_user_id);
end $$;
revoke all on function fraud_private.account_names(uuid[]),fraud_private.read_activity(uuid),
 fraud_private.direct_account_links(uuid,uuid)
 from public,anon,authenticated,service_role;
grant execute on function fraud_private.account_names(uuid[]),fraud_private.read_activity(uuid),
 fraud_private.direct_account_links(uuid,uuid)
 to aiearn_fraud_monitor;

do $monitor_functions$
declare migration_role name:=current_user;
begin
 execute 'set local role aiearn_fraud_monitor';
 execute $definitions$
create function fraud_private.save_assessment(p_actor_id uuid,p_user_id uuid,p_assessment jsonb,p_events jsonb,p_fingerprint text)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare v_case fraud_private.cases; v_previous text; v_changed boolean:=false;
begin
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
 elsif v_case.fingerprint<>p_fingerprint and
       (p_actor_id is not null or (v_case.assessment->>'sampledAt')::timestamptz <= (p_assessment->>'sampledAt')::timestamptz) then
  v_previous:=v_case.status;
  update fraud_private.cases set score=(p_assessment->>'score')::integer,severity=p_assessment->>'severity',
   assessment=p_assessment,fingerprint=p_fingerprint,version=version+1,updated_at=now(),
   status=case when (p_assessment->>'score')::integer=0 then 'resolved' else 'open' end
   where id=v_case.id returning * into v_case;
  v_changed:=true;
 elsif v_case.fingerprint=p_fingerprint
       and (v_case.assessment->>'sampledAt')::timestamptz < (p_assessment->>'sampledAt')::timestamptz then
  update fraud_private.cases set assessment=p_assessment where id=v_case.id;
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

create or replace function public.fraud_save_assessment(p_actor_id uuid,p_user_id uuid,p_assessment jsonb,p_events jsonb,p_fingerprint text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
begin
 perform fraud_private.require_staff(p_actor_id,true);
 return fraud_private.save_assessment(p_actor_id,p_user_id,p_assessment,p_events,p_fingerprint);
end $$;

create function fraud_private.require_service()
returns void language plpgsql set search_path=pg_catalog as $$
begin
 if coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','') <> 'service_role'
 then raise exception 'Service role required'; end if;
end $$;

create function fraud_private.record_health(
 p_engine text,p_user_id uuid,p_event timestamptz,p_evaluated integer,p_findings integer,p_error text default null)
returns void language sql set search_path=pg_catalog as $$
 insert into fraud_private.monitoring_health as h(engine,bucket,shard,last_evaluated,last_event,evaluated,findings,last_error,last_error_code,failure_count)
 values(p_engine,(now() at time zone 'UTC')::date, (hashtext(p_user_id::text) & 15),
  case when p_error is null then now() end,p_event,p_evaluated,p_findings,case when p_error is not null then now() end,
  p_error,(p_error is not null)::integer)
 on conflict(engine,bucket,shard) do update set
  last_evaluated=greatest(h.last_evaluated,excluded.last_evaluated),last_event=greatest(h.last_event,excluded.last_event),
  evaluated=h.evaluated+excluded.evaluated,findings=h.findings+excluded.findings,
  last_error=greatest(h.last_error,excluded.last_error),
  last_error_code=coalesce(excluded.last_error_code,h.last_error_code),failure_count=h.failure_count+excluded.failure_count
$$;

create function fraud_private.prune_monitoring()
returns void language plpgsql set search_path=pg_catalog as $$
begin
 -- Incremental work on real activity. Reads also enforce expiry during idle periods.
 delete from fraud_private.network_observations where ctid in (
  select ctid from fraud_private.network_observations where last_seen<=now()-interval '30 days'
  order by last_seen limit 40 for update skip locked);
 delete from fraud_private.network_groups where ctid in (
  select ctid from fraud_private.network_groups where last_seen<=now()-interval '30 days'
  order by last_seen limit 40 for update skip locked);
 delete from fraud_private.monitoring_health where ctid in (
  select ctid from fraud_private.monitoring_health where bucket<(now() at time zone 'UTC')::date-29
  order by bucket limit 40 for update skip locked);
end $$;

create function fraud_private.observe_network(p_user_id uuid,p_network_key text,p_window_hours integer)
returns void language plpgsql set search_path=pg_catalog as $$
declare
 v_now timestamptz:=clock_timestamp(); v_group fraud_private.network_groups;
 v_previous timestamptz; v_peer timestamptz; v_new_account boolean;
 v_case fraud_private.cases; v_alert integer:=0;
begin
 perform fraud_private.require_service();
 if p_user_id is null or coalesce(p_network_key,'') !~ '^[a-f0-9]{64}$'
  or p_window_hours is null or p_window_hours not between 1 and 720 then raise exception 'Invalid network observation'; end if;
 if exists(select 1 from fraud_private.network_observations where network_key=p_network_key and user_id=p_user_id
   and last_seen>v_now-interval '1 minute') then return; end if;
 -- Serialize an address group and avoid putting a hot carrier address on the user request's critical path.
 perform pg_advisory_xact_lock(hashtextextended('fraud-network:'||p_network_key,0));
 v_now:=clock_timestamp();
 select last_seen into v_previous from fraud_private.network_observations where network_key=p_network_key and user_id=p_user_id;
 if v_previous>v_now-interval '1 minute' then return; end if;
 select * into v_group from fraud_private.network_groups where network_key=p_network_key for update;
 if v_group.network_key is null then
  insert into fraud_private.network_groups(network_key,episode_started_at,last_seen,window_hours)
   values(p_network_key,v_now,v_now,p_window_hours) returning * into v_group;
 elsif v_group.last_seen<v_now-make_interval(hours=>p_window_hours) then
  update fraud_private.network_groups set episode_started_at=v_now,case_id=null,visible_until=null,last_near_time=null
   where network_key=p_network_key returning * into v_group;
 end if;
 v_new_account:=v_previous is null or v_previous<v_group.episode_started_at or v_previous<=v_now-interval '30 days';
 insert into fraud_private.network_observations as o(network_key,user_id,first_seen,last_seen)
 values(p_network_key,p_user_id,v_now,v_now)
 on conflict(network_key,user_id) do update set
  first_seen=case when v_new_account or o.first_seen<=v_now-interval '30 days' then excluded.first_seen else o.first_seen end,
  first_event=case when v_new_account or o.first_seen<=v_now-interval '30 days' then excluded.first_event else o.first_event end,
  last_seen=excluded.last_seen,last_event=excluded.last_event;

 select last_seen into v_peer from fraud_private.network_observations
 where network_key=p_network_key and user_id<>p_user_id and last_seen>=v_group.episode_started_at
   and last_seen>v_now-make_interval(hours=>p_window_hours)
 order by last_seen desc,user_id limit 1;
 if v_peer is not null then
  if v_group.case_id is null then
   insert into fraud_private.cases(kind,score,severity,assessment,fingerprint)
    values('shared_ip',0,'low',jsonb_build_object('mode','monitoring_only','kind','shared_ip'),gen_random_uuid()::text)
    returning * into v_case;
   v_group.case_id:=v_case.id;
   v_alert:=1;
  elsif v_new_account then
   select * into v_case from fraud_private.cases where id=v_group.case_id for update;
   if v_case.status in ('dismissed','resolved') then v_alert:=1; end if;
   update fraud_private.cases set status=case when v_alert=1 then 'open' else v_case.status end,
    version=version+1,updated_at=v_now where id=v_case.id;
   insert into fraud_private.audit(case_id,action,previous_status,next_status)
    values(v_case.id,'new_shared_ip_account',v_case.status,case when v_alert=1 then 'open' else v_case.status end);
  end if;
  if v_alert=1 then
   insert into fraud_private.alerts(case_id,fingerprint,severity) values(v_group.case_id,gen_random_uuid()::text,'low');
  end if;
  v_group.visible_until:=v_peer+make_interval(hours=>p_window_hours);
  if v_peer>=v_now-interval '5 minutes' then v_group.last_near_time:=v_peer; end if;
 end if;
 -- Recalculate the expiry when the configured window changes, including when no peer is in range.
 update fraud_private.network_groups set case_id=v_group.case_id,last_seen=v_now,window_hours=p_window_hours,
  visible_until=case when v_peer is not null then v_group.visible_until end,
  last_near_time=case when v_group.last_near_time>v_now-interval '30 days' then v_group.last_near_time end
 where network_key=p_network_key;
 perform fraud_private.record_health('shared_ip',p_user_id,v_now,1,v_alert);
 perform fraud_private.prune_monitoring();
end $$;

create function public.fraud_process_activity(p_user_id uuid,p_network_key text,p_window_hours integer)
returns void language plpgsql security definer set search_path=pg_catalog set lock_timeout='400ms' as $$
begin
 perform fraud_private.require_service();
 if p_network_key is not null then
  begin
   perform fraud_private.observe_network(p_user_id,p_network_key,p_window_hours);
  exception when others then
   perform fraud_private.record_health('shared_ip',p_user_id,null,0,0,sqlstate);
  end;
 end if;
end $$;

create function fraud_private.network_case_visible(p_case_id uuid)
returns boolean language sql stable set search_path=pg_catalog as $$
 select exists(select 1 from fraud_private.network_groups where case_id=p_case_id and visible_until>now())
$$;

create function fraud_private.visible_case(p_case_id uuid)
returns boolean language sql stable set search_path=pg_catalog as $$
 select exists(select 1 from fraud_private.cases where id=p_case_id
  and (kind<>'shared_ip' or fraud_private.network_case_visible(p_case_id)))
$$;

create function fraud_private.network_details(p_case_id uuid,p_page integer)
returns jsonb language plpgsql stable set search_path=pg_catalog as $$
declare v_group fraud_private.network_groups; v_start timestamptz; v_result jsonb; v_page_size constant integer:=100;
begin
 select * into v_group from fraud_private.network_groups where case_id=p_case_id and visible_until>now();
 if not found then return null; end if;
 v_start:=greatest(v_group.episode_started_at,now()-make_interval(hours=>v_group.window_hours));
 with page as materialized (
  select user_id,first_seen,last_seen,first_event,last_event
  from fraud_private.network_observations where network_key=v_group.network_key and last_seen>=v_start
  order by last_seen desc,user_id limit v_page_size offset (p_page*v_page_size)
 ), names as (
  select * from fraud_private.account_names(array(select user_id from page))
 )
 select jsonb_build_object(
  'accountCount',(select count(*) from fraud_private.network_observations where network_key=v_group.network_key and last_seen>=v_start),
  'firstObservedAt',(select min(case when first_seen>=v_start then first_seen else last_seen end)
   from fraud_private.network_observations where network_key=v_group.network_key and last_seen>=v_start),
  'latestObservedAt',v_group.last_seen,'windowHours',v_group.window_hours,
  'lastNearTimeAt',case when v_group.last_near_time >= greatest(v_start,now()-interval '30 days') then v_group.last_near_time end,
  'expiresAt',v_group.visible_until,'page',p_page,'pageSize',v_page_size,
  'accounts',coalesce((select jsonb_agg(jsonb_build_object(
      'userId',p.user_id,'username',n.username,
      'firstObservedAt',case when p.first_seen>=v_start then p.first_seen else p.last_seen end,
      'latestObservedAt',p.last_seen,'firstEventId',case when p.first_seen>=v_start then p.first_event else p.last_event end,
      'latestEventId',p.last_event) order by p.last_seen desc,p.user_id)
   from page p left join names n using(user_id)),'[]'::jsonb))
 into v_result;
 return v_result;
end $$;

create function fraud_private.health_summary()
returns jsonb language sql stable set search_path=pg_catalog as $$
 select coalesce(jsonb_object_agg(engine,to_jsonb(summary)-'engine'),'{}'::jsonb) from (
  select engine,max(last_evaluated) as "lastEvaluated",max(last_event) as "lastEvent",
   sum(evaluated) as "evaluatedEvents",sum(findings) as findings,max(last_error) as "lastError",sum(failure_count) as failures,
   (array_agg(last_error_code order by last_error desc) filter(where last_error is not null))[1] as "lastErrorCode"
  from fraud_private.monitoring_health where bucket>=(now() at time zone 'UTC')::date-29 group by engine
 ) summary
$$;

create function fraud_private.unread_count(p_actor_id uuid)
returns bigint language sql stable set search_path=pg_catalog as $$
 select count(distinct case when c.kind<>'account' then c.id else a.id end) from fraud_private.alerts a join fraud_private.cases c on c.id=a.case_id
 where fraud_private.can_review(p_actor_id,a.case_id)
  and (c.kind='account' or (c.status not in ('dismissed','resolved')
   and (c.kind<>'shared_ip' or fraud_private.network_case_visible(c.id))))
  and not exists(select 1 from fraud_private.alert_reads r where r.alert_id=a.id and r.actor_id=p_actor_id)
$$;

create or replace function public.fraud_notification_counts(p_actor_id uuid)
returns bigint language plpgsql security definer set search_path=pg_catalog as $$
begin
 perform fraud_private.require_staff(p_actor_id);
 return fraud_private.unread_count(p_actor_id);
end $$;

create function fraud_private.dashboard_page(p_actor_id uuid,p_page integer,p_case_kind text)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare v_result jsonb; v_page_size constant integer:=20;
begin
 perform fraud_private.require_staff(p_actor_id);
 if p_page is null or p_page < 0 or p_page > 1000000 then raise exception 'Invalid dashboard page'; end if;
 with visible as materialized (
  select id,user_id,kind,assessment->>'rule' as rule,assessment->>'title' as title,assessment->>'confidence' as confidence,score,severity,status,version,assigned_to,updated_at
  from fraud_private.cases where fraud_private.can_review(p_actor_id,id)
   and (p_case_kind is null or kind=p_case_kind)
   and (kind<>'shared_ip' or fraud_private.network_case_visible(id))
 )
 select jsonb_build_object(
  'mode','monitoring_only','page',p_page,'pageSize',v_page_size,
  'totalCases',(select count(*) from visible),
  'cases',coalesce((select jsonb_agg(to_jsonb(c) order by c.score desc,c.updated_at desc,c.id)
    from (select * from visible order by score desc,updated_at desc,id limit v_page_size offset (p_page*v_page_size)) c),'[]'::jsonb),
  'unreadAlerts',fraud_private.unread_count(p_actor_id),
  'openCases',(select count(*) from visible where status in ('open','under_review','escalated')),
  'highRiskCases',(select count(*) from visible where severity in ('high','critical') and status in ('open','under_review','escalated')),
  'health',case when exists(select 1 from public.admin_staff_roles where user_id=p_actor_id and role='super_admin')
   then fraud_private.health_summary() end)
 into v_result;
 return v_result;
end $$;

create or replace function public.fraud_dashboard_page(p_actor_id uuid,p_page integer default 0)
returns jsonb language sql security definer set search_path=pg_catalog as $$
 select fraud_private.dashboard_page(p_actor_id,p_page,null)
$$;

create function public.fraud_shared_ip_page(p_actor_id uuid,p_page integer default 0)
returns jsonb language sql security definer set search_path=pg_catalog as $$
 select fraud_private.dashboard_page(p_actor_id,p_page,'shared_ip')
$$;

create function public.fraud_independent_page(p_actor_id uuid,p_page integer default 0)
returns jsonb language sql security definer set search_path=pg_catalog as $$
 select fraud_private.dashboard_page(p_actor_id,p_page,'rule')
$$;

create function public.fraud_case_details(p_actor_id uuid,p_case_id uuid,p_account_page integer default 0)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_details jsonb; v_network jsonb;
begin
 perform fraud_private.require_staff(p_actor_id);
 if p_case_id is null or p_account_page is null or p_account_page not between 0 and 1000000 then raise exception 'Invalid case page'; end if;
 if not fraud_private.can_review(p_actor_id,p_case_id) then raise exception 'Assigned investigator required'; end if;
 if not fraud_private.visible_case(p_case_id) then return '{}'::jsonb; end if;
 v_details:=public.fraud_dashboard(p_actor_id,p_case_id);
 if v_details->'case'->>'kind'='rule' then
  v_details:=jsonb_set(v_details,'{case}',(v_details->'case')-'rule_key'::text);
 end if;
 v_network:=fraud_private.network_details(p_case_id,p_account_page);
 if v_network is not null then return v_details||jsonb_build_object('sharedIp',v_network); end if;
 if v_details->'case'->>'kind'='shared_ip' then return '{}'::jsonb; end if;
 return v_details;
end $$;

-- Explicit two-account comparison reads bounded existing references without recording a case or marking alerts read.
create function public.fraud_compare_accounts(p_actor_id uuid,p_first uuid,p_second uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare v_result jsonb;
begin
 perform fraud_private.require_staff(p_actor_id,true);
 if p_first is null or p_second is null or p_first=p_second then raise exception 'Two distinct accounts required'; end if;
 with source_accounts as materialized (
  select id,fraud_private.read_activity(id) as sample from unnest(array[p_first,p_second]) id
 ), subject as (
  select id,event->>'createdAt' as created_at,sample->'events' as events,event->'rewards' as rewards
  from source_accounts cross join lateral jsonb_array_elements(sample->'accounts') event
  where event->>'userId'=id::text
 ), network_matches as (
  select g.case_id,a.last_seen as first_seen,b.last_seen as second_seen,a.last_event as first_event,b.last_event as second_event
  from fraud_private.network_observations a join fraud_private.network_observations b using(network_key)
  join fraud_private.network_groups g using(network_key)
  where a.user_id=p_first and b.user_id=p_second and g.visible_until>now() and fraud_private.can_review(p_actor_id,g.case_id)
   and least(a.last_seen,b.last_seen)>=greatest(g.episode_started_at,now()-make_interval(hours=>g.window_hours))
  order by greatest(a.last_seen,b.last_seen) desc limit 100
 )
 select jsonb_build_object(
  'accounts',(select jsonb_agg(jsonb_build_object('userId',s.id,'username',n.username,'createdAt',s.created_at,
    'rewardEvents',s.rewards,'events',s.events) order by s.id=p_second)
   from subject s left join fraud_private.account_names(array[p_first,p_second]) n on n.user_id=s.id),
  'networkMatches',coalesce((select jsonb_agg(to_jsonb(m)) from network_matches m),'[]'::jsonb),
  'ruleMatches',coalesce((select jsonb_agg(to_jsonb(m)) from (
   select id,assessment->>'title' as title,assessment->>'confidence' as confidence,updated_at
   from fraud_private.cases where kind='rule' and assessment->'accountIds' @> to_jsonb(array[p_first,p_second])
    and fraud_private.can_review(p_actor_id,id)
   order by updated_at desc,id limit 100
  ) m),'[]'::jsonb)
 ) into v_result;
 return v_result||fraud_private.direct_account_links(p_first,p_second);
end $$;

revoke all on function fraud_private.save_assessment(uuid,uuid,jsonb,jsonb,text),fraud_private.require_service(),
 fraud_private.record_health(text,uuid,timestamptz,integer,integer,text),fraud_private.prune_monitoring(),
 fraud_private.network_case_visible(uuid),fraud_private.visible_case(uuid),fraud_private.network_details(uuid,integer),
 fraud_private.health_summary(),fraud_private.unread_count(uuid),fraud_private.dashboard_page(uuid,integer,text),
 fraud_private.observe_network(uuid,text,integer) from public,anon,authenticated,service_role;

revoke all on function public.fraud_compare_accounts(uuid,uuid,uuid),
 public.fraud_case_details(uuid,uuid,integer),public.fraud_process_activity(uuid,text,integer),public.fraud_shared_ip_page(uuid,integer),public.fraud_independent_page(uuid,integer) from public,anon,authenticated;
grant execute on function public.fraud_compare_accounts(uuid,uuid,uuid),
 public.fraud_case_details(uuid,uuid,integer),public.fraud_process_activity(uuid,text,integer),public.fraud_shared_ip_page(uuid,integer),public.fraud_independent_page(uuid,integer) to service_role;
$definitions$;
 execute format('set local role %I',migration_role);
end
$monitor_functions$;
revoke create on schema public,fraud_private from aiearn_fraud_monitor;
revoke aiearn_fraud_monitor from current_user;
notify pgrst,'reload schema';
commit;
