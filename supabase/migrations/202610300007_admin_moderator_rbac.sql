-- Staff access, enforcement, configuration and append-only audit foundations.
-- The primary administrator is bootstrapped once by the server after it verifies
-- AI_EARN_ADMIN_EMAIL against the signed-in, email-confirmed Supabase user.
create table if not exists public.admin_staff_roles (
  user_id uuid primary key references auth.users(id) on delete restrict,
  role text not null check (role in ('super_admin', 'moderator')),
  assigned_by uuid references auth.users(id) on delete set null,
  assigned_at timestamptz not null default now(),
  constraint admin_staff_roles_actor check (role = 'super_admin' or assigned_by is not null)
);
create unique index if not exists admin_staff_single_primary on public.admin_staff_roles(role) where role = 'super_admin';

create table if not exists public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_role text not null check (actor_role in ('super_admin', 'moderator')),
  action_type text not null,
  target_type text,
  target_id text,
  reason text not null,
  previous_values jsonb,
  new_values jsonb,
  request_id text,
  outcome text not null default 'success' check (outcome in ('success', 'rejected')),
  transaction_signature text,
  created_at timestamptz not null default now()
);
create index if not exists admin_audit_logs_created on public.admin_audit_logs(created_at desc);

create table if not exists public.account_enforcement_events (
  id uuid primary key default gen_random_uuid(),
  target_user_id uuid not null references auth.users(id) on delete restrict,
  action text not null check (action in ('suspend', 'restore', 'block', 'unblock')),
  reason text not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  starts_at timestamptz not null default now(),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  check ((action = 'suspend' and expires_at is not null and expires_at > starts_at) or
         (action <> 'suspend' and expires_at is null))
);
create index if not exists account_enforcement_target_latest on public.account_enforcement_events(target_user_id, created_at desc);

create table if not exists public.admin_platform_settings (
  setting_key text primary key,
  setting_value jsonb not null,
  updated_by uuid references auth.users(id) on delete set null,
  effective_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.admin_setting_history (
  id uuid primary key default gen_random_uuid(),
  setting_key text not null,
  previous_value jsonb,
  new_value jsonb not null,
  reason text not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  effective_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table if not exists public.admin_reward_adjustments (
  id uuid primary key default gen_random_uuid(),
  idempotency_key uuid not null unique,
  user_id uuid not null references auth.users(id) on delete restrict,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  adjustment_type text not null check (adjustment_type in ('missing_reward','support_compensation','calculation_correction','fraud_reversal')),
  diamond_delta bigint not null check (diamond_delta <> 0),
  reason text not null,
  created_at timestamptz not null default now()
);
create index if not exists admin_reward_adjustments_user_created on public.admin_reward_adjustments(user_id,created_at desc);
insert into public.admin_platform_settings(setting_key,setting_value)
values ('maintenance', '{"enabled":false,"message":"AI EARN is under maintenance. Please check back soon."}'::jsonb)
on conflict (setting_key) do nothing;

alter table public.admin_staff_roles enable row level security;
alter table public.admin_audit_logs enable row level security;
alter table public.account_enforcement_events enable row level security;
alter table public.admin_platform_settings enable row level security;
alter table public.admin_setting_history enable row level security;
alter table public.admin_reward_adjustments enable row level security;
revoke all on public.admin_staff_roles, public.admin_audit_logs, public.account_enforcement_events,
  public.admin_platform_settings, public.admin_setting_history from anon, authenticated;
revoke all on public.admin_reward_adjustments from anon, authenticated;
grant select, insert, update, delete on public.admin_staff_roles, public.admin_audit_logs,
  public.account_enforcement_events, public.admin_platform_settings, public.admin_setting_history to service_role;
grant select, insert on public.admin_reward_adjustments to service_role;

create or replace function public.prevent_admin_audit_mutation()
returns trigger language plpgsql set search_path = pg_catalog, public as $$
begin raise exception 'Administrative history is append-only'; end $$;
drop trigger if exists admin_audit_logs_immutable on public.admin_audit_logs;
create trigger admin_audit_logs_immutable before update or delete on public.admin_audit_logs
for each row execute function public.prevent_admin_audit_mutation();
drop trigger if exists admin_setting_history_immutable on public.admin_setting_history;
create trigger admin_setting_history_immutable before update or delete on public.admin_setting_history
for each row execute function public.prevent_admin_audit_mutation();
drop trigger if exists account_enforcement_events_immutable on public.account_enforcement_events;
create trigger account_enforcement_events_immutable before update or delete on public.account_enforcement_events
for each row execute function public.prevent_admin_audit_mutation();
drop trigger if exists admin_reward_adjustments_immutable on public.admin_reward_adjustments;
create trigger admin_reward_adjustments_immutable before update or delete on public.admin_reward_adjustments
for each row execute function public.prevent_admin_audit_mutation();

create or replace function public.admin_user_is_restricted(p_user_id uuid)
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce((
    select case
      when event.action = 'block' then true
      when event.action = 'suspend' then event.expires_at > now()
      else false
    end
    from public.account_enforcement_events event
    where event.target_user_id = p_user_id
    order by event.created_at desc, event.id desc limit 1
  ), false)
$$;
revoke all on function public.admin_user_is_restricted(uuid) from public, anon, authenticated;
grant execute on function public.admin_user_is_restricted(uuid) to service_role;

create or replace function public.admin_bootstrap_primary(p_user_id uuid, p_email text)
returns void language plpgsql security definer set search_path = pg_catalog, public, auth as $$
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if exists(select 1 from public.admin_staff_roles where role='super_admin') then raise exception 'Primary administrator is already bootstrapped'; end if;
  if not exists(select 1 from auth.users where id=p_user_id and email_confirmed_at is not null and lower(email)=lower(p_email)) then
    raise exception 'A verified matching account is required';
  end if;
  insert into public.admin_staff_roles(user_id,role) values(p_user_id,'super_admin');
  insert into public.withdrawal_admins(user_id,can_review,can_refund,can_configure)
  values(p_user_id,true,true,true) on conflict(user_id) do update set can_review=true,can_refund=true,can_configure=true;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
  values(p_user_id,'super_admin','primary_admin_bootstrap','staff',p_user_id::text,'One-time primary administrator bootstrap','{"role":"super_admin"}');
end $$;
revoke all on function public.admin_bootstrap_primary(uuid,text) from public, anon, authenticated;
grant execute on function public.admin_bootstrap_primary(uuid,text) to service_role;

create or replace function public.admin_assign_moderator(p_actor_id uuid, p_target_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = pg_catalog, public, auth as $$
declare target_email text;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor_id and role='super_admin') then raise exception 'Super administrator required'; end if;
  select email into target_email from auth.users where id=p_target_id and email_confirmed_at is not null;
  if target_email is null or nullif(btrim(p_reason),'') is null then raise exception 'Verified target and reason required'; end if;
  if exists(select 1 from public.admin_staff_roles where user_id=p_target_id) then raise exception 'Target already has a staff role'; end if;
  if exists(select 1 from public.withdrawal_admins where user_id=p_target_id and (can_refund or can_configure)) then raise exception 'Existing elevated withdrawal grant requires review before moderator assignment'; end if;
  insert into public.admin_staff_roles(user_id,role,assigned_by) values(p_target_id,'moderator',p_actor_id);
  insert into public.withdrawal_admins(user_id,can_review,can_refund,can_configure)
  values(p_target_id,true,false,false) on conflict(user_id) do update set can_review=true,can_refund=false,can_configure=false;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
  values(p_actor_id,'super_admin','moderator_assigned','staff',p_target_id::text,btrim(p_reason),jsonb_build_object('email',target_email,'role','moderator'));
end $$;
revoke all on function public.admin_assign_moderator(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.admin_assign_moderator(uuid,uuid,text) to service_role;

create or replace function public.admin_revoke_moderator(p_actor_id uuid, p_target_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor_id and role='super_admin') then raise exception 'Super administrator required'; end if;
  if nullif(btrim(p_reason),'') is null then raise exception 'Reason required'; end if;
  if not exists(select 1 from public.admin_staff_roles where user_id=p_target_id and role='moderator') then raise exception 'Moderator role not found'; end if;
  delete from public.admin_staff_roles where user_id=p_target_id and role='moderator';
  delete from public.withdrawal_admins where user_id=p_target_id;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values)
  values(p_actor_id,'super_admin','moderator_revoked','staff',p_target_id::text,btrim(p_reason),jsonb_build_object('role','moderator'));
end $$;
revoke all on function public.admin_revoke_moderator(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.admin_revoke_moderator(uuid,uuid,text) to service_role;

create or replace function public.admin_enforce_account(p_actor_id uuid, p_target_id uuid, p_action text, p_reason text, p_duration_hours integer default null)
returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare actor_role text; event_id uuid; end_at timestamptz;
  previous_event record;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  select role into actor_role from public.admin_staff_roles where user_id=p_actor_id;
  if actor_role is null then raise exception 'Staff role required'; end if;
  if exists(select 1 from public.admin_staff_roles where user_id=p_target_id) then raise exception 'Staff accounts cannot be actioned here'; end if;
  if p_action not in ('suspend','restore','block','unblock') or nullif(btrim(p_reason),'') is null then raise exception 'Invalid action or reason'; end if;
  if p_action in ('block','unblock') and actor_role <> 'super_admin' then raise exception 'Super administrator required'; end if;
  if p_action in ('restore','suspend') then
    select e.action,e.actor_user_id into previous_event from public.account_enforcement_events e
      where e.target_user_id=p_target_id order by e.created_at desc,e.id desc limit 1;
    if actor_role='moderator' and previous_event.action='block' then raise exception 'Only a super administrator can remove a permanent block'; end if;
    if actor_role='moderator' and p_action='suspend' and previous_event.action='suspend' and
       previous_event.actor_user_id is distinct from p_actor_id and
       not exists(select 1 from public.admin_staff_roles where user_id=previous_event.actor_user_id and role='moderator') and
       coalesce((select e.expires_at>now() from public.account_enforcement_events e where e.target_user_id=p_target_id order by e.created_at desc,e.id desc limit 1),false) then
      raise exception 'A moderator cannot override a super administrator suspension';
    end if;
    if actor_role='moderator' and p_action='restore' and previous_event.action='suspend' and
       not exists(select 1 from public.admin_staff_roles where user_id=previous_event.actor_user_id and role='moderator') then
      raise exception 'A moderator cannot override a super administrator suspension';
    end if;
  end if;
  if p_action='suspend' and (p_duration_hours not in (24,168,720)) then raise exception 'Unsupported suspension duration'; end if;
  end_at := case when p_action='suspend' then now() + make_interval(hours=>p_duration_hours) else null end;
  insert into public.account_enforcement_events(target_user_id,action,reason,actor_user_id,expires_at)
    values(p_target_id,p_action,btrim(p_reason),p_actor_id,end_at) returning id into event_id;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
  values(p_actor_id,actor_role,'account_'||p_action,'user',p_target_id::text,btrim(p_reason),jsonb_build_object('expires_at',end_at));
  return event_id;
end $$;
revoke all on function public.admin_enforce_account(uuid,uuid,text,text,integer) from public, anon, authenticated;
grant execute on function public.admin_enforce_account(uuid,uuid,text,text,integer) to service_role;

create or replace function public.admin_management_overview(p_since timestamptz default now()-interval '30 days')
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, auth as $$
declare result jsonb;
begin
 if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
 select jsonb_build_object(
  'registeredUsers',(select count(*) from auth.users),
  'newRegistrations',(select count(*) from auth.users where created_at>=p_since),
  'activeUsers',(select count(distinct user_id) from public.chat_reward_ledger where completed_at>=p_since),
  'activeSubscriptions',(select count(*) from public.user_subscriptions where status='active' and activated_at<=now() and expires_at>now()),
  'suspendedUsers',(select count(*) from (select distinct on (target_user_id) target_user_id,action,expires_at from public.account_enforcement_events order by target_user_id,created_at desc,id desc) latest where action='suspend' and expires_at>now()),
  'blockedUsers',(select count(*) from (select distinct on (target_user_id) target_user_id,action from public.account_enforcement_events order by target_user_id,created_at desc,id desc) latest where action='block'),
  'pendingWithdrawals',(select count(*) from public.withdrawals where status='pending_review'),
  'processingWithdrawals',(select count(*) from public.withdrawals where status in ('approved','payout_preparing','payout_submitted','confirming','reconciliation_required')),
  'completedWithdrawals',(select count(*) from public.withdrawals where status='completed'),
  'verifiedPayoutUsdcBaseUnits',(select coalesce(sum(net_usdc_base_units),0)::text from public.withdrawals where status='completed'),
  'availableDiamonds',(select coalesce(sum(available_diamonds),0)::text from public.diamond_wallets),
  'reservedDiamonds',(select coalesce(sum(reserved_diamonds),0)::text from public.diamond_wallets),
  'burnedDiamonds',(select coalesce(sum(burned_diamonds),0)::text from public.diamond_wallets),
  'legitimateChatRewardDiamonds',(select coalesce(sum(diamonds),0)::text from public.chat_reward_ledger),
  'manualDiamondAdjustments',(select coalesce(sum(diamond_delta),0)::text from public.admin_reward_adjustments),
  'referralCommissionDiamonds',(select coalesce(sum(diamonds),0)::text from public.referral_reward_ledger where event_type='REFERRAL_COMMISSION'),
  'recentStaffActivity',(select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at desc),'[]'::jsonb) from (select actor_user_id,actor_role,action_type,target_type,target_id,reason,outcome,created_at from public.admin_audit_logs order by created_at desc limit 10) a),
  'paymentsAvailable',false,
  'subscriptionRevenueAvailable',false,
  'maintenance',(select setting_value from public.admin_platform_settings where setting_key='maintenance')
 ) into result;
 return result;
end $$;
revoke all on function public.admin_management_overview(timestamptz) from public, anon, authenticated;
grant execute on function public.admin_management_overview(timestamptz) to service_role;

create or replace function public.admin_search_users(p_query text default '', p_limit integer default 50, p_offset integer default 0)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, auth as $$
declare result jsonb;
begin
 if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
 p_limit := greatest(1,least(p_limit,100)); p_offset := greatest(0,p_offset);
 select jsonb_build_object(
  'total',(select count(*) from auth.users u left join public.profiles p on p.user_id=u.id
    where not exists(select 1 from public.admin_staff_roles r where r.user_id=u.id)
      and (p_query='' or u.email ilike '%'||p_query||'%' or p.username ilike '%'||p_query||'%' or u.id::text=p_query)),
  'users',coalesce((select jsonb_agg(to_jsonb(page)) from (
   select u.id,u.email,u.created_at,u.last_sign_in_at,p.username,
     coalesce(w.available_diamonds,0)::text available_diamonds,coalesce(w.reserved_diamonds,0)::text reserved_diamonds,coalesce(w.burned_diamonds,0)::text burned_diamonds,
     coalesce((select sum(l.diamonds) from public.chat_reward_ledger l where l.user_id=u.id),0)::text legitimate_chat_diamonds,
     coalesce((select jsonb_agg(jsonb_build_object('planId',s.plan_id,'status',s.status,'expiresAt',s.expires_at) order by s.created_at desc) from public.user_subscriptions s where s.user_id=u.id),'[]'::jsonb) subscriptions,
     (select e.action from public.account_enforcement_events e where e.target_user_id=u.id order by e.created_at desc,e.id desc limit 1) enforcement_action,
     (select e.expires_at from public.account_enforcement_events e where e.target_user_id=u.id order by e.created_at desc,e.id desc limit 1) enforcement_expires_at
   from auth.users u left join public.profiles p on p.user_id=u.id left join public.diamond_wallets w on w.user_id=u.id
   where not exists(select 1 from public.admin_staff_roles r where r.user_id=u.id)
     and (p_query='' or u.email ilike '%'||p_query||'%' or p.username ilike '%'||p_query||'%' or u.id::text=p_query)
   order by u.created_at desc limit p_limit offset p_offset
 ) page),'[]'::jsonb)) into result;
 return coalesce(result,'{"total":0,"users":[]}');
end $$;
revoke all on function public.admin_search_users(text,integer,integer) from public, anon, authenticated;
grant execute on function public.admin_search_users(text,integer,integer) to service_role;

create or replace function public.admin_update_maintenance(p_actor_id uuid,p_value jsonb,p_reason text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare old_value jsonb; new_value jsonb; at_time timestamptz:=now();
begin
 if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor_id and role='super_admin') then raise exception 'Super administrator required'; end if;
 if jsonb_typeof(p_value) is distinct from 'object' or jsonb_typeof(p_value->'enabled') is distinct from 'boolean' or
    jsonb_typeof(p_value->'message') is distinct from 'string' or
    not coalesce(length(btrim(p_value->>'message')) between 1 and 500,false) or
    nullif(btrim(p_reason),'') is null then raise exception 'Invalid maintenance value or reason'; end if;
 select setting_value into old_value from public.admin_platform_settings where setting_key='maintenance' for update;
 new_value:=jsonb_build_object('enabled',(p_value->>'enabled')::boolean,'message',btrim(p_value->>'message'));
 insert into public.admin_platform_settings(setting_key,setting_value,updated_by,effective_at,updated_at)
 values('maintenance',new_value,p_actor_id,at_time,at_time)
 on conflict(setting_key) do update set setting_value=excluded.setting_value,updated_by=excluded.updated_by,effective_at=excluded.effective_at,updated_at=excluded.updated_at;
 insert into public.admin_setting_history(setting_key,previous_value,new_value,reason,actor_user_id,effective_at)
 values('maintenance',old_value,new_value,btrim(p_reason),p_actor_id,at_time);
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values)
 values(p_actor_id,'super_admin','maintenance_updated','setting','maintenance',btrim(p_reason),old_value,new_value);
 return new_value;
end $$;
revoke all on function public.admin_update_maintenance(uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.admin_update_maintenance(uuid,jsonb,text) to service_role;

create or replace function public.admin_adjust_diamonds(
  p_actor_id uuid,p_user_id uuid,p_delta bigint,p_adjustment_type text,p_reason text,p_idempotency_key uuid
) returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare prior public.admin_reward_adjustments%rowtype; wallet_balance bigint; adjustment_id uuid;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor_id and role='super_admin') then raise exception 'Super administrator required'; end if;
  if p_user_id is null or p_idempotency_key is null or p_delta=0 or p_delta < -1000000000 or p_delta > 1000000000 or
     p_adjustment_type not in ('missing_reward','support_compensation','calculation_correction','fraud_reversal') or
     length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Invalid adjustment'; end if;
  if exists(select 1 from public.admin_staff_roles where user_id=p_user_id) then raise exception 'Staff balances cannot be adjusted here'; end if;
  select * into prior from public.admin_reward_adjustments where idempotency_key=p_idempotency_key;
  if found then
    if prior.user_id=p_user_id and prior.actor_user_id=p_actor_id and prior.diamond_delta=p_delta and
       prior.adjustment_type=p_adjustment_type and prior.reason=btrim(p_reason) then return prior.id; end if;
    raise exception 'Idempotency key was already used for a different adjustment';
  end if;
  insert into public.diamond_wallets(user_id,available_diamonds) values(p_user_id,0) on conflict(user_id) do nothing;
  select available_diamonds into wallet_balance from public.diamond_wallets where user_id=p_user_id for update;
  if wallet_balance+p_delta<0 then raise exception 'Adjustment would make available diamonds negative'; end if;
  insert into public.admin_reward_adjustments(idempotency_key,user_id,actor_user_id,adjustment_type,diamond_delta,reason)
    values(p_idempotency_key,p_user_id,p_actor_id,p_adjustment_type,p_delta,btrim(p_reason)) returning id into adjustment_id;
  update public.diamond_wallets set available_diamonds=available_diamonds+p_delta,updated_at=now() where user_id=p_user_id;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
    values(p_actor_id,'super_admin','manual_diamond_adjustment','user',p_user_id::text,btrim(p_reason),
      jsonb_build_object('adjustment_id',adjustment_id,'type',p_adjustment_type,'diamond_delta',p_delta,'idempotency_key',p_idempotency_key));
  return adjustment_id;
end $$;
revoke all on function public.admin_adjust_diamonds(uuid,uuid,bigint,text,text,uuid) from public,anon,authenticated;
grant execute on function public.admin_adjust_diamonds(uuid,uuid,bigint,text,text,uuid) to service_role;

create or replace view public.leaderboard_earning_events with (security_invoker=true) as
  select user_id,diamonds::bigint as amount,completed_at as earned_at from public.chat_reward_ledger
  union all
  select referrer_user_id,case when event_type='FRAUD_REVERSAL' then -diamonds else diamonds end,created_at
    from public.referral_reward_ledger where event_type in ('REFERRAL_COMMISSION','FRAUD_REVERSAL')
  union all
  select user_id,diamond_delta,created_at from public.admin_reward_adjustments;
revoke all on public.leaderboard_earning_events from anon,authenticated;

-- Existing withdrawal RPC authorization remains the source of withdrawal action
-- grants. Staff assignment synchronizes moderators to review-only and bootstrap
-- grants the one-time primary admin. MFA is checked at the database permission gate.
create or replace function public.withdrawal_is_admin(p_permission text)
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce((auth.jwt()->>'aal'='aal2') and (select case p_permission
    when 'review' then can_review when 'refund' then can_refund when 'configure' then can_configure else false end
    from public.withdrawal_admins where user_id=auth.uid()) and
    exists(select 1 from public.admin_staff_roles where user_id=auth.uid()), false)
$$;
revoke all on function public.withdrawal_is_admin(text) from public, anon;
grant execute on function public.withdrawal_is_admin(text) to authenticated, service_role;

create or replace function public.submit_withdrawal(
  p_user_id uuid, p_destination_wallet text, p_destination_token_account text,
  p_requested_diamonds bigint, p_idempotency_key uuid
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_settings public.withdrawal_settings%rowtype; v_wallet public.diamond_wallets%rowtype;
  v_existing uuid; v_submitted_at timestamptz := now(); v_daily bigint; v_gross bigint; v_fee bigint; v_net bigint; v_id uuid;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null or p_idempotency_key is null then raise exception 'User and idempotency key required'; end if;
  if public.admin_user_is_restricted(p_user_id) then raise exception 'Account activity is restricted'; end if;
  if coalesce((select (setting_value->>'enabled')::boolean from public.admin_platform_settings where setting_key='maintenance'),false) then raise exception 'AI EARN maintenance mode is enabled'; end if;
  if p_destination_wallet !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' or p_destination_token_account !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' then raise exception 'Server-validated Solana wallet and token account required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('withdrawal:'||p_user_id::text,0));
  select id into v_existing from public.withdrawals where user_id=p_user_id and idempotency_key=p_idempotency_key;
  if v_existing is not null then return v_existing; end if;
  select * into v_settings from public.withdrawal_settings where id=1 for share;
  if not v_settings.withdrawals_enabled then raise exception 'Withdrawals are disabled'; end if;
  if p_requested_diamonds is null or p_requested_diamonds<v_settings.min_withdrawal_diamonds then raise exception 'Withdrawal below minimum'; end if;
  if p_requested_diamonds>v_settings.max_daily_withdrawal_diamonds then raise exception 'Daily withdrawal limit exceeded'; end if;
  select coalesce(sum(requested_diamonds),0) into v_daily from public.withdrawals where user_id=p_user_id
    and submitted_at>=date_trunc('day',v_submitted_at at time zone 'UTC') at time zone 'UTC'
    and submitted_at<(date_trunc('day',v_submitted_at at time zone 'UTC')+interval '1 day') at time zone 'UTC';
  if v_daily+p_requested_diamonds>v_settings.max_daily_withdrawal_diamonds then raise exception 'Daily withdrawal limit exceeded'; end if;
  select * into v_wallet from public.diamond_wallets where user_id=p_user_id for update;
  if not found or v_wallet.available_diamonds<p_requested_diamonds then raise exception 'Insufficient available diamonds'; end if;
  v_gross:=floor(p_requested_diamonds::numeric*1000000/v_settings.diamonds_per_usdc)::bigint;
  v_fee:=floor(v_gross::numeric*v_settings.withdrawal_fee_bps/10000)::bigint; v_net:=v_gross-v_fee;
  if v_gross<=0 or v_net<=0 then raise exception 'Net USDC payout must be positive'; end if;
  insert into public.withdrawals(user_id,idempotency_key,destination_wallet,destination_token_account,requested_diamonds,gross_usdc_base_units,fee_usdc_base_units,net_usdc_base_units,diamonds_per_usdc_snapshot,fee_bps_snapshot,processing_notice_hours_snapshot,network_snapshot,usdc_mint_snapshot,submitted_at)
  values(p_user_id,p_idempotency_key,p_destination_wallet,p_destination_token_account,p_requested_diamonds,v_gross,v_fee,v_net,v_settings.diamonds_per_usdc,v_settings.withdrawal_fee_bps,v_settings.processing_notice_hours,v_settings.network,v_settings.usdc_mint,v_submitted_at) returning id into v_id;
  update public.diamond_wallets set available_diamonds=available_diamonds-p_requested_diamonds,reserved_diamonds=reserved_diamonds+p_requested_diamonds,updated_at=now() where user_id=p_user_id;
  insert into public.withdrawal_wallet_ledger(user_id,withdrawal_id,event_type,available_delta,reserved_delta,burned_delta) values(p_user_id,v_id,'withdrawal_reserve',-p_requested_diamonds,p_requested_diamonds,0);
  return v_id;
end $$;
revoke all on function public.submit_withdrawal(uuid,text,text,bigint,uuid) from public,anon,authenticated;
grant execute on function public.submit_withdrawal(uuid,text,text,bigint,uuid) to service_role;

-- Financial/admin RPCs previously callable directly by authenticated clients are
-- moved behind service-only actor wrappers. The Next.js server first verifies
-- the signed user session, primary-admin email where applicable, current staff
-- role, account status, and aal2 MFA; wrappers independently re-check the
-- persisted actor role and operation-specific permission before setting scoped
-- claims for the existing audited transactional functions.
create or replace function public.admin_set_withdrawal_actor(p_actor_id uuid,p_permission text)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare actor_role text; grant_row public.withdrawal_admins%rowtype;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  select role into actor_role from public.admin_staff_roles where user_id=p_actor_id;
  if actor_role is null then raise exception 'Staff role required'; end if;
  select * into grant_row from public.withdrawal_admins where user_id=p_actor_id;
  if not found or (p_permission='review' and not grant_row.can_review) or
     (p_permission='refund' and (actor_role<>'super_admin' or not grant_row.can_refund)) or
     (p_permission='configure' and (actor_role<>'super_admin' or not grant_row.can_configure)) then
    raise exception 'Staff permission required';
  end if;
  perform set_config('request.jwt.claim.sub',p_actor_id::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor_id,'role','authenticated','aal','aal2')::text,true);
end $$;
revoke all on function public.admin_set_withdrawal_actor(uuid,text) from public,anon,authenticated;
grant execute on function public.admin_set_withdrawal_actor(uuid,text) to service_role;

create or replace function public.admin_review_withdrawal(p_actor_id uuid,p_withdrawal_id uuid,p_approve boolean,p_reason text)
returns text language plpgsql security definer set search_path = pg_catalog, public as $$
begin perform public.admin_set_withdrawal_actor(p_actor_id,'review'); return public.review_withdrawal(p_withdrawal_id,p_approve,p_reason); end $$;
create or replace function public.admin_retry_withdrawal_payout(p_actor_id uuid,p_withdrawal_id uuid,p_reason text)
returns text language plpgsql security definer set search_path = pg_catalog, public as $$
begin perform public.admin_set_withdrawal_actor(p_actor_id,'review'); return public.retry_withdrawal_payout(p_withdrawal_id,p_reason); end $$;
create or replace function public.admin_refund_withdrawal(p_actor_id uuid,p_withdrawal_id uuid,p_reason text)
returns text language plpgsql security definer set search_path = pg_catalog, public as $$
begin perform public.admin_set_withdrawal_actor(p_actor_id,'refund'); return public.approve_withdrawal_refund(p_withdrawal_id,p_reason); end $$;
create or replace function public.admin_confirm_withdrawal_absent(p_actor_id uuid,p_attempt_id uuid,p_reason text,p_evidence_reference text)
returns text language plpgsql security definer set search_path = pg_catalog, public as $$
begin perform public.admin_set_withdrawal_actor(p_actor_id,'refund'); return public.confirm_withdrawal_payout_absent(p_attempt_id,p_reason,p_evidence_reference); end $$;
create or replace function public.admin_update_withdrawal_settings(p_actor_id uuid,p_values jsonb,p_reason text)
returns public.withdrawal_settings language plpgsql security definer set search_path = pg_catalog, public as $$
begin perform public.admin_set_withdrawal_actor(p_actor_id,'configure'); return public.update_withdrawal_settings(p_values,p_reason); end $$;

-- Some projects may have installed only part of the optional withdrawal RPCs.
-- Revoke direct client access where the underlying function actually exists;
-- a missing retry/refund helper must not prevent unrelated admin setup.
do $$
begin
  if to_regprocedure('public.review_withdrawal(uuid,boolean,text)') is not null then
    execute 'revoke all on function public.review_withdrawal(uuid,boolean,text) from public,anon,authenticated';
  end if;
  if to_regprocedure('public.retry_withdrawal_payout(uuid,text)') is not null then
    execute 'revoke all on function public.retry_withdrawal_payout(uuid,text) from public,anon,authenticated';
  end if;
  if to_regprocedure('public.approve_withdrawal_refund(uuid,text)') is not null then
    execute 'revoke all on function public.approve_withdrawal_refund(uuid,text) from public,anon,authenticated';
  end if;
  if to_regprocedure('public.confirm_withdrawal_payout_absent(uuid,text,text)') is not null then
    execute 'revoke all on function public.confirm_withdrawal_payout_absent(uuid,text,text) from public,anon,authenticated';
  end if;
  if to_regprocedure('public.update_withdrawal_settings(jsonb,text)') is not null then
    execute 'revoke all on function public.update_withdrawal_settings(jsonb,text) from public,anon,authenticated';
  end if;
end $$;
grant execute on function public.admin_review_withdrawal(uuid,uuid,boolean,text) to service_role;
grant execute on function public.admin_retry_withdrawal_payout(uuid,uuid,text) to service_role;
grant execute on function public.admin_refund_withdrawal(uuid,uuid,text) to service_role;
grant execute on function public.admin_confirm_withdrawal_absent(uuid,uuid,text,text) to service_role;
grant execute on function public.admin_update_withdrawal_settings(uuid,jsonb,text) to service_role;

-- Fail closed on user activity that would credit the authoritative chat ledger.
create or replace function public.reject_reward_for_restricted_user()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if public.admin_user_is_restricted(new.user_id) then raise exception 'Account activity is restricted'; end if;
  return new;
end $$;
drop trigger if exists chat_reward_restricted_account on public.chat_reward_ledger;
create trigger chat_reward_restricted_account before insert on public.chat_reward_ledger
for each row execute function public.reject_reward_for_restricted_user();
