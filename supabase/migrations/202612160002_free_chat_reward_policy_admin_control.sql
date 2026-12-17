begin;

-- Add durable idempotency and a distinct action timestamp to the existing
-- policy audit. Legacy records use their immutable audit id as operation id.
alter table public.free_chat_reward_policy_audit
  add column operation_id uuid,
  add column action_effective_at timestamptz;

update public.free_chat_reward_policy_audit
set operation_id = coalesce(operation_id, id),
    action_effective_at = coalesce(action_effective_at, created_at);

alter table public.free_chat_reward_policy_audit
  alter column operation_id set not null,
  alter column action_effective_at set not null;

create unique index free_chat_reward_policy_audit_operation_unique
  on public.free_chat_reward_policy_audit(operation_id);

drop trigger if exists free_chat_reward_policy_audit_immutable on public.free_chat_reward_policy_audit;
create trigger free_chat_reward_policy_audit_immutable
before update or delete on public.free_chat_reward_policy_audit
for each row execute function public.prevent_admin_audit_mutation();

-- A disabled policy stops recording new qualifying withdrawals. It does not
-- clear a restriction already earned by a completed, qualifying withdrawal.
create or replace function public.free_chat_reward_is_restricted(p_user_id uuid,p_at timestamptz)
returns boolean language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_control public.free_chat_reward_policy_control%rowtype;
begin
  select * into strict v_control from public.free_chat_reward_policy_control where singleton;
  if v_control.effective_at is null or p_at<v_control.effective_at then return false; end if;
  if exists(select 1 from public.user_subscriptions s where s.user_id=p_user_id and s.status='active'
       and s.activated_at<=p_at and p_at<s.expires_at) then return false; end if;
  return exists(
    select 1 from public.free_chat_reward_withdrawal_events e
    join public.withdrawals w on w.id=e.withdrawal_id
    where e.user_id=p_user_id and e.event_type='qualifying_withdrawal'
      and e.policy_version=v_control.policy_version and e.event_at<=p_at
      and w.completed_at<=p_at
  );
end $$;
revoke all on function public.free_chat_reward_is_restricted(uuid,timestamptz) from public,anon,authenticated,service_role;

-- Replace the original non-idempotent signature while retaining the same
-- authoritative control and database function name. The service-side caller
-- derives the actor from its verified Super Admin session and supplies an
-- operation id that is reused on retries.
drop function public.configure_free_chat_reward_policy(uuid,boolean,timestamptz,text);

create function public.configure_free_chat_reward_policy(
  p_actor_user_id uuid,
  p_enabled boolean,
  p_reason text,
  p_operation_id uuid
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_control public.free_chat_reward_policy_control%rowtype;
  v_existing public.free_chat_reward_policy_audit%rowtype;
  v_effective_at timestamptz;
  v_action_at timestamptz;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  if p_actor_user_id is null or not exists(
      select 1 from public.admin_staff_roles where user_id=p_actor_user_id and role='super_admin'
  ) then raise exception 'Super Admin required'; end if;
  if p_enabled is null or p_operation_id is null then raise exception 'Invalid policy operation'; end if;
  if length(btrim(coalesce(p_reason,'')))<8 or length(btrim(p_reason))>1000 then
    raise exception 'A reason of 8 to 1000 characters is required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('free-chat-reward-policy-control',0));
  select * into v_existing from public.free_chat_reward_policy_audit
    where operation_id=p_operation_id for update;
  if found then
    if v_existing.actor_user_id is distinct from p_actor_user_id
       or v_existing.enabled is distinct from p_enabled
       or v_existing.reason is distinct from btrim(p_reason) then
      raise exception 'Policy operation idempotency conflict';
    end if;
    return jsonb_build_object(
      'enabled',v_existing.enabled,'policyVersion',v_existing.policy_version,
      'effectiveAt',v_existing.effective_at,'actionEffectiveAt',v_existing.action_effective_at,
      'actorUserId',v_existing.actor_user_id,'reason',v_existing.reason,
      'previousEnabled',v_existing.previous_enabled,'operationId',v_existing.operation_id,
      'auditId',v_existing.id,'duplicate',true
    );
  end if;

  select * into strict v_control from public.free_chat_reward_policy_control where singleton for update;
  if v_control.enabled=p_enabled then
    if p_enabled then
      raise exception 'Policy is already active';
    else
      raise exception 'Policy is already inactive';
    end if;
  end if;

  v_action_at:=clock_timestamp();
  if p_enabled and v_control.effective_at is null then
    -- Initial activation is effective now according to the database clock.
    v_effective_at:=v_action_at;
  else
    -- Keep the original eligibility boundary across deactivation/reactivation.
    v_effective_at:=v_control.effective_at;
  end if;

  update public.free_chat_reward_policy_control
  set enabled=p_enabled,effective_at=v_effective_at,updated_at=v_action_at
  where singleton;

  insert into public.free_chat_reward_policy_audit(
    actor_user_id,policy_version,effective_at,previous_enabled,enabled,reason,
    created_at,operation_id,action_effective_at
  ) values (
    p_actor_user_id,v_control.policy_version,v_effective_at,v_control.enabled,p_enabled,
    btrim(p_reason),v_action_at,p_operation_id,v_action_at
  ) returning * into v_existing;

  return jsonb_build_object(
    'enabled',p_enabled,'policyVersion',v_control.policy_version,
    'effectiveAt',v_effective_at,'actionEffectiveAt',v_action_at,
    'actorUserId',p_actor_user_id,'reason',btrim(p_reason),
    'previousEnabled',v_control.enabled,'operationId',p_operation_id,
    'auditId',v_existing.id,'duplicate',false
  );
end $$;
revoke all on function public.configure_free_chat_reward_policy(uuid,boolean,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.configure_free_chat_reward_policy(uuid,boolean,text,uuid) to service_role;

-- Sensitive state and history are only available through this actor-checked
-- service-role RPC; the HTTP route separately verifies the caller's session.
create function public.admin_get_free_chat_reward_policy(p_actor_user_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_control public.free_chat_reward_policy_control%rowtype;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  if p_actor_user_id is null or not exists(
      select 1 from public.admin_staff_roles where user_id=p_actor_user_id and role='super_admin'
  ) then raise exception 'Super Admin required'; end if;
  select * into strict v_control from public.free_chat_reward_policy_control where singleton;
  return jsonb_build_object(
    'enabled',v_control.enabled,
    'policyVersion',v_control.policy_version,
    'effectiveAt',v_control.effective_at,
    'updatedAt',v_control.updated_at,
    'proposedEffectiveAt',clock_timestamp(),
    'lastActivation',(select jsonb_build_object(
      'actorUserId',a.actor_user_id,'reason',a.reason,'actionEffectiveAt',a.action_effective_at,
      'effectiveAt',a.effective_at,'policyVersion',a.policy_version,'operationId',a.operation_id
    ) from public.free_chat_reward_policy_audit a
      where not a.previous_enabled and a.enabled
      order by a.action_effective_at desc,a.id desc limit 1),
    'lastDeactivation',(select jsonb_build_object(
      'actorUserId',a.actor_user_id,'reason',a.reason,'actionEffectiveAt',a.action_effective_at,
      'effectiveAt',a.effective_at,'policyVersion',a.policy_version,'operationId',a.operation_id
    ) from public.free_chat_reward_policy_audit a
      where a.previous_enabled and not a.enabled
      order by a.action_effective_at desc,a.id desc limit 1),
    'mostRecentAction',(select jsonb_build_object(
      'actorUserId',a.actor_user_id,'reason',a.reason,'actionEffectiveAt',a.action_effective_at,
      'effectiveAt',a.effective_at,'policyVersion',a.policy_version,
      'previousEnabled',a.previous_enabled,'enabled',a.enabled,'operationId',a.operation_id
    ) from public.free_chat_reward_policy_audit a
      order by a.action_effective_at desc,a.id desc limit 1),
    'history',(select coalesce(jsonb_agg(jsonb_build_object(
      'id',h.id,'actorUserId',h.actor_user_id,'policyVersion',h.policy_version,
      'effectiveAt',h.effective_at,'actionEffectiveAt',h.action_effective_at,
      'previousEnabled',h.previous_enabled,'enabled',h.enabled,'reason',h.reason,
      'operationId',h.operation_id
    ) order by h.action_effective_at desc,h.id desc),'[]'::jsonb)
      from (select * from public.free_chat_reward_policy_audit
        order by action_effective_at desc,id desc limit 50) h)
  );
end $$;
revoke all on function public.admin_get_free_chat_reward_policy(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_get_free_chat_reward_policy(uuid) to service_role;

notify pgrst,'reload schema';
commit;
