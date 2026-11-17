-- Staff dashboard pages investigations by highest risk first. Read-only over the
-- monitoring records; this does not change any operational eligibility or action.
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
grant create on schema public to aiearn_fraud_monitor;

do $create_rpc$
declare migration_role name:=current_user;
begin
 execute 'set local role aiearn_fraud_monitor';
 execute $source_sql$
create function public.fraud_dashboard_page(p_actor_id uuid,p_page integer default 0)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_result jsonb; v_page_size constant integer:=20;
begin
 perform fraud_private.require_staff(p_actor_id);
 if p_page is null or p_page < 0 or p_page > 1000000 then raise exception 'Invalid dashboard page'; end if;
 select jsonb_build_object(
  'mode','monitoring_only','page',p_page,'pageSize',v_page_size,
  'totalCases',(select count(*) from fraud_private.cases c where fraud_private.can_review(p_actor_id,c.id)),
  'cases',coalesce((select jsonb_agg(to_jsonb(c) order by c.score desc,c.updated_at desc,c.id)
    from (select id,user_id,score,severity,status,version,assigned_to,updated_at
      from fraud_private.cases where fraud_private.can_review(p_actor_id,id)
      order by score desc,updated_at desc,id limit v_page_size offset (p_page*v_page_size)) c),'[]'::jsonb),
  'unreadAlerts',(select count(*) from fraud_private.alerts a where fraud_private.can_review(p_actor_id,a.case_id) and not exists(
    select 1 from fraud_private.alert_reads r where r.alert_id=a.id and r.actor_id=p_actor_id)),
  'openCases',(select count(*) from fraud_private.cases where fraud_private.can_review(p_actor_id,id) and status in ('open','under_review','escalated')),
  'highRiskCases',(select count(*) from fraud_private.cases where fraud_private.can_review(p_actor_id,id) and severity in ('high','critical') and status in ('open','under_review','escalated')))
 into v_result;
 return v_result;
end $$;
$source_sql$;
 execute format('set local role %I',migration_role);
end
$create_rpc$;

do $acl$
declare migration_role name:=current_user;
begin
 execute 'set local role aiearn_fraud_monitor';
 revoke all on function public.fraud_dashboard_page(uuid,integer) from public,anon,authenticated;
 grant execute on function public.fraud_dashboard_page(uuid,integer) to service_role;
 execute format('set local role %I',migration_role);
end
$acl$;
revoke create on schema public from aiearn_fraud_monitor;
revoke aiearn_fraud_monitor from current_user;
notify pgrst,'reload schema';
commit;
