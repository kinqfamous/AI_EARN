-- Follow-up for already applied monitoring migration. No operational writes.
-- The limited runtime role must not depend on USAGE on Supabase's auth schema.
begin;
create or replace function fraud_private.require_staff(p_actor_id uuid, p_primary boolean default false)
returns void language plpgsql set search_path=pg_catalog as $$
declare v_role text;
begin
 if coalesce(coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
 select role into v_role from public.admin_staff_roles where user_id=p_actor_id;
 if v_role is null or v_role not in ('super_admin','moderator') or (p_primary and v_role <> 'super_admin') then
  raise exception 'Authorized staff required';
 end if;
end $$;

-- Fixed, STABLE read-only source bridge. Existing source RLS policies also
-- reference auth.uid(), so all source reads execute with the migration role's
-- existing access. Only bounded whitelisted metadata is returned after a primary
-- staff check. No dynamic queries, operational mutations or caller-selected SQL.
create function fraud_private.sample_activity(p_user_id uuid,p_actor_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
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

revoke all on function fraud_private.sample_activity(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function fraud_private.sample_activity(uuid,uuid) to aiearn_fraud_monitor;

-- Replace the existing monitor-owned RPC as its owner without inheriting that
-- role or granting the monitor any membership in a privileged role.
do $membership$
begin
 if current_setting('server_version_num')::integer >= 160000 then
  execute format('grant aiearn_fraud_monitor to %I with inherit false, set true',current_user);
 else
  execute format('grant aiearn_fraud_monitor to %I',current_user);
 end if;
end
$membership$;
grant create on schema public to aiearn_fraud_monitor;
do $replace_rpc$
declare migration_role name:=current_user;
begin
 execute 'set local role aiearn_fraud_monitor';
 execute $source_sql$
create or replace function public.fraud_sample_activity(p_user_id uuid,p_actor_id uuid)
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select fraud_private.sample_activity(p_user_id,p_actor_id)
$$;
$source_sql$;
 -- Reassert all public monitoring RPC ACLs as their actual owner.
 revoke all on function public.fraud_sample_activity(uuid,uuid),public.fraud_save_assessment(uuid,uuid,jsonb,jsonb,text),
  public.fraud_review_case(uuid,uuid,text,text,integer),public.fraud_dashboard(uuid,uuid),
  public.fraud_notification_counts(uuid),public.fraud_assign_case(uuid,uuid,uuid,text,integer)
  from public,anon,authenticated;
 grant execute on function public.fraud_sample_activity(uuid,uuid),public.fraud_save_assessment(uuid,uuid,jsonb,jsonb,text),
  public.fraud_review_case(uuid,uuid,text,text,integer),public.fraud_dashboard(uuid,uuid),
  public.fraud_notification_counts(uuid),public.fraud_assign_case(uuid,uuid,uuid,text,integer)
  to service_role;
 execute format('set local role %I',migration_role);
end
$replace_rpc$;
revoke create on schema public from aiearn_fraud_monitor;
revoke aiearn_fraud_monitor from current_user;
notify pgrst,'reload schema';
commit;
