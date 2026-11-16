-- Treasury identity isolation and independent publication policy. Local review only.
begin;
create table public.platform_wallet_identities (
 user_id uuid primary key references auth.users(id) on delete restrict,
 registered_at timestamptz not null default clock_timestamp()
);
alter table public.platform_wallet_identities enable row level security;
revoke all on public.platform_wallet_identities from public,anon,authenticated,service_role;
create trigger treasury_identity_immutable before update or delete on public.platform_wallet_identities
 for each row execute function public.prevent_admin_audit_mutation();
insert into public.platform_wallet_identities(user_id)
 select platform_user_id from public.community_pricing where platform_user_id is not null
 union select platform_user_id from public.community_funding where platform_user_id is not null
 union select treasury_user_id from public.platform_wallet_operations;
do $$begin
 if exists(select 1 from public.platform_wallet_identities t join public.admin_staff_roles s on s.user_id=t.user_id) then
  raise exception 'Release blocked: configured treasury identity has a staff role. Separate the institutional treasury from staff accounts before applying this migration.';
 end if;
end $$;
create function public.platform_wallet_is_treasury(p_user_id uuid) returns boolean
language sql volatile security definer set search_path=pg_catalog,public as $$
 select exists(select 1 from public.platform_wallet_identities where user_id=p_user_id)
$$;
revoke all on function public.platform_wallet_is_treasury(uuid) from public,anon;
grant execute on function public.platform_wallet_is_treasury(uuid) to authenticated,service_role;
-- Preserve the verified financial session in an inaccessible transaction context
-- so freshness can be checked again after locks inside the legacy service engine.
create table campaign_private.treasury_financial_context (
 transaction_id xid8 not null, backend integer not null, action text not null,
 verified_claims jsonb not null, primary key(transaction_id,backend)
);
revoke all on campaign_private.treasury_financial_context from public,anon,authenticated,service_role;
create function campaign_private.assert_treasury_financial_context(p_action text) returns void
language plpgsql set search_path=pg_catalog,public as $$
declare verified jsonb; previous text:=current_setting('request.jwt.claims',true); code text;
begin
 select verified_claims into verified from campaign_private.treasury_financial_context
  where transaction_id=pg_current_xact_id() and backend=pg_backend_pid() and action=p_action;
 if verified is null then raise exception 'Verified financial session required' using errcode='42501'; end if;
 perform set_config('request.jwt.claims',verified::text,true);
 code:=campaign_private.platform_wallet_access(true);
 perform set_config('request.jwt.claims',coalesce(previous,''),true);
 if code is not null then raise exception '%',code using errcode='42501'; end if;
exception when others then
 perform set_config('request.jwt.claims',coalesce(previous,''),true);
 raise;
end $$;
create function campaign_private.register_treasury() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('treasury-identity-configuration',0));
 if new.platform_user_id is not null then
  insert into public.diamond_wallets(user_id) values(new.platform_user_id) on conflict do nothing;
  perform 1 from public.diamond_wallets where user_id=new.platform_user_id for update;
 end if;
 perform campaign_private.assert_treasury_financial_context('pricing');
 if new.platform_user_id is null then return new; end if;
 if exists(select 1 from public.admin_staff_roles where user_id=new.platform_user_id) then raise exception 'Separate institutional treasury required'; end if;
 insert into public.platform_wallet_identities(user_id) values(new.platform_user_id) on conflict do nothing;
 return new;
end $$;
create trigger register_treasury_identity before insert on public.community_pricing for each row execute function campaign_private.register_treasury();
create function campaign_private.prevent_treasury_staff() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('treasury-identity-configuration',0));
 if public.platform_wallet_is_treasury(new.user_id) then raise exception 'Treasury identity cannot become staff'; end if;
 return new;
end $$;
create trigger prevent_treasury_staff before insert or update on public.admin_staff_roles for each row execute function campaign_private.prevent_treasury_staff();
alter function public.admin_user_is_restricted(uuid) set schema campaign_private;
alter function campaign_private.admin_user_is_restricted(uuid) rename to original_user_restriction;
revoke all on function campaign_private.original_user_restriction(uuid) from public,anon,authenticated,service_role;
create function public.admin_user_is_restricted(p_user_id uuid) returns boolean
language sql security definer set search_path=pg_catalog,public as $$
 select public.platform_wallet_is_treasury(p_user_id) or campaign_private.original_user_restriction(p_user_id)
$$;
revoke all on function public.admin_user_is_restricted(uuid) from public,anon,authenticated;
grant execute on function public.admin_user_is_restricted(uuid) to service_role;
-- Even a treasury owner's valid JWT cannot SELECT the institutional wallet.
alter table public.diamond_wallets enable row level security;
create policy treasury_wallet_read_isolation on public.diamond_wallets as restrictive for select to authenticated
 using (not public.platform_wallet_is_treasury(user_id));

-- Unforgeable transaction-local exact-delta permits. No client-settable GUC is authority.
create table campaign_private.treasury_wallet_permits (
 transaction_id xid8 not null, backend integer not null, user_id uuid not null,
 old_available bigint not null, old_reserved bigint not null, old_burned bigint not null,
 new_available bigint not null, new_reserved bigint not null, new_burned bigint not null,
 primary key(transaction_id,backend,user_id)
);
revoke all on campaign_private.treasury_wallet_permits from public,anon,authenticated,service_role;
create function campaign_private.permit_treasury_delta(p_user uuid,p_available bigint,p_reserved bigint,p_burned bigint) returns void
language sql set search_path=pg_catalog,public as $$
 insert into campaign_private.treasury_wallet_permits
 select pg_current_xact_id(),pg_backend_pid(),user_id,available_diamonds,reserved_diamonds,burned_diamonds,
 available_diamonds+p_available,reserved_diamonds+p_reserved,burned_diamonds+p_burned
 from public.diamond_wallets where user_id=p_user and public.platform_wallet_is_treasury(user_id)
$$;
create function campaign_private.guard_treasury_wallet() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare permitted boolean;
begin
 if tg_op='INSERT' then
  if public.platform_wallet_is_treasury(new.user_id) and (new.reserved_diamonds<>0 or new.burned_diamonds<>0) then raise exception 'Treasury wallet initialization denied'; end if;
  return new;
 end if;
 if new.user_id is distinct from old.user_id and tg_op<>'DELETE' then raise exception 'Wallet identity is immutable'; end if;
 if not public.platform_wallet_is_treasury(old.user_id) then
  if tg_op='DELETE' then return old; else return new; end if;
 end if;
 if tg_op='DELETE' then raise exception 'Treasury wallet deletion denied' using errcode='42501'; end if;
 -- Legitimate incoming credits do not grant any spending authority.
 if new.available_diamonds>=old.available_diamonds and new.reserved_diamonds=old.reserved_diamonds and new.burned_diamonds=old.burned_diamonds then return new; end if;
 delete from campaign_private.treasury_wallet_permits where transaction_id=pg_current_xact_id() and backend=pg_backend_pid()
  and user_id=old.user_id and old_available=old.available_diamonds and old_reserved=old.reserved_diamonds and old_burned=old.burned_diamonds
  and new_available=new.available_diamonds and new_reserved=new.reserved_diamonds and new_burned=new.burned_diamonds returning true into permitted;
 if permitted then return new; end if;
 -- Pre-existing reserved obligations can settle through their existing journaled
 -- engines. No new reservation or available-balance debit is possible here.
 if new.available_diamonds>=old.available_diamonds and new.reserved_diamonds<old.reserved_diamonds
  and new.burned_diamonds>=old.burned_diamonds and new.burned_diamonds-old.burned_diamonds<=old.reserved_diamonds-new.reserved_diamonds then return new; end if;
 raise exception 'Treasury spending requires an authenticated primary administrator with fresh MFA' using errcode='42501';
end $$;
create trigger treasury_wallet_guard before insert or update or delete on public.diamond_wallets for each row execute function campaign_private.guard_treasury_wallet();
create function campaign_private.reconcile_treasury_reserve() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare actual numeric; journal numeric;
begin
 if not public.platform_wallet_is_treasury(new.user_id) then return null; end if;
 select reserved_diamonds into actual from public.diamond_wallets where user_id=new.user_id;
 select coalesce(sum(delta),0) into journal from (
 select reserved_delta delta from public.withdrawal_wallet_ledger where user_id=new.user_id
 union all select reserved_delta from public.prediction_wallet_ledger where user_id=new.user_id
 union all select reserved_delta from public.diamond_flip_ledger where user_id=new.user_id
 union all select reserved_delta from public.community_transfers where user_id=new.user_id
 ) q;
 if actual is distinct from journal then raise exception 'Treasury reserved obligations do not reconcile'; end if;
 return null;
end $$;
create constraint trigger treasury_reserve_reconciliation after update on public.diamond_wallets
 deferrable initially deferred for each row when(old.reserved_diamonds is distinct from new.reserved_diamonds)
 execute function campaign_private.reconcile_treasury_reserve();

-- Generic adjustments must not mutate an institutional account through an older
-- service-only admin route (including positive adjustments).
create function campaign_private.guard_treasury_adjustment() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if public.platform_wallet_is_treasury(new.user_id) then raise exception 'Use treasury financial operations for treasury accounts' using errcode='42501'; end if;
 return new;
end $$;
create trigger treasury_adjustment_guard before insert on public.admin_reward_adjustments for each row execute function campaign_private.guard_treasury_adjustment();

-- Service-role campaign entrypoints cannot manufacture an MFA assertion.
alter function public.earning_command(uuid,text,uuid,jsonb) set schema campaign_private;
alter function campaign_private.earning_command(uuid,text,uuid,jsonb) rename to earning_command_core;
revoke all on function campaign_private.earning_command_core(uuid,text,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.earning_command(p_actor uuid,p_action text,p_id uuid default null,p_values jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if p_action in ('pricing','fee_refund','approve_campaign','reject_campaign','refund') then raise exception 'Authenticated primary administrator with fresh MFA required' using errcode='42501'; end if;
 return campaign_private.earning_command_core(p_actor,p_action,p_id,p_values);
end $$;
revoke all on function public.earning_command(uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.earning_command(uuid,text,uuid,jsonb) to service_role;
create function public.earning_financial_command(p_action text,p_id uuid default null,p_values jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare code text; claims text:=current_setting('request.jwt.claims',true); actor uuid:=auth.uid(); result jsonb;
begin
 code:=campaign_private.platform_wallet_access(true);
 if code is not null then raise exception '%',code using errcode='42501'; end if;
 if p_action not in ('pricing','fee_refund','approve_campaign','reject_campaign','refund') or p_action is null then raise exception 'Invalid financial action'; end if;
 -- Acquire the financial engine's relevant locks before checking MFA again.
 perform pg_advisory_xact_lock(hashtextextended('treasury-identity-configuration',0));
 perform 1 from public.earning_campaigns where id=p_id for update;
 perform 1 from public.diamond_wallets where user_id in (
  select creator_id from public.earning_campaigns where id=p_id
  union select platform_user_id from public.community_funding where campaign_id=p_id
 ) order by user_id for update;
 code:=campaign_private.platform_wallet_access(true);
 if code is not null then raise exception '%',code using errcode='42501'; end if;
 -- The inaccessible core still expects the existing service gate. Actor is derived
 -- above from the verified JWT; no caller-supplied actor or destination is accepted.
 insert into campaign_private.treasury_financial_context values(pg_current_xact_id(),pg_backend_pid(),p_action,auth.jwt());
 perform set_config('request.jwt.claims',jsonb_set(auth.jwt(),'{role}','"service_role"')::text,true);
 result:=campaign_private.earning_command_core(actor,p_action,p_id,p_values);
 delete from campaign_private.treasury_financial_context where transaction_id=pg_current_xact_id() and backend=pg_backend_pid();
 perform set_config('request.jwt.claims',claims,true);
 return result;
exception when others then
 perform set_config('request.jwt.claims',coalesce(claims,''),true);
 raise;
end $$;
revoke all on function public.earning_financial_command(text,uuid,jsonb) from public,anon,service_role;
grant execute on function public.earning_financial_command(text,uuid,jsonb) to authenticated;
create or replace function public.platform_wallet_command(p_action text,p_amount text,p_reason text,p_operation_id uuid,p_expected_treasury uuid,p_confirmed boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_actor uuid:=auth.uid(); v_treasury uuid; v_amount bigint; v_code text; v_prior public.platform_wallet_operations;
 v_balance bigint; v_transaction public.platform_wallet_operations; v_result jsonb;
begin
 v_code:=campaign_private.platform_wallet_access(true);
 if v_code is not null then return campaign_private.platform_wallet_attempt(v_actor,null,p_action,null,p_operation_id,v_code); end if;
 if p_action is null or p_action not in ('transfer','burn') or p_operation_id is null or p_confirmed is distinct from true
  or p_expected_treasury is null or length(btrim(coalesce(p_reason,''))) not between 8 and 1000 then
  return campaign_private.platform_wallet_attempt(v_actor,null,p_action,null,p_operation_id,'INVALID_REQUEST'); end if;
 begin
  if coalesce(p_amount,'') !~ '^[1-9][0-9]{0,18}$' then raise invalid_text_representation; end if;
  v_amount:=p_amount::bigint;
 exception when invalid_text_representation or numeric_value_out_of_range then
  return campaign_private.platform_wallet_attempt(v_actor,null,p_action,null,p_operation_id,'INVALID_AMOUNT');
 end;
 perform pg_advisory_xact_lock(hashtextextended('platform-wallet:'||p_operation_id,0));
 select * into v_prior from public.platform_wallet_operations where operation_id=p_operation_id;
 if found then
  if v_prior.actor_user_id<>v_actor or v_prior.action<>p_action or v_prior.amount<>v_amount
    or v_prior.treasury_user_id<>p_expected_treasury or v_prior.reason<>btrim(p_reason) then
   return campaign_private.platform_wallet_attempt(v_actor,null,p_action,v_amount,p_operation_id,'IDEMPOTENCY_CONFLICT'); end if;
  return jsonb_build_object('ok',true,'replayed',true,'transaction',to_jsonb(v_prior)||jsonb_build_object('amount',v_prior.amount::text,'available_delta',v_prior.available_delta::text,'destination_available_delta',v_prior.destination_available_delta::text,'burned_delta',v_prior.burned_delta::text));
 end if;
 select platform_user_id into v_treasury from public.community_pricing order by id desc limit 1;
 if v_treasury is null then return campaign_private.platform_wallet_attempt(v_actor,null,p_action,v_amount,p_operation_id,'TREASURY_NOT_CONFIGURED'); end if;
 if v_treasury<>p_expected_treasury then return campaign_private.platform_wallet_attempt(v_actor,null,p_action,v_amount,p_operation_id,'TREASURY_CHANGED'); end if;
 -- Never treat the primary administrator's own personal holdings as treasury.
 if v_treasury=v_actor then return campaign_private.platform_wallet_attempt(v_actor,v_treasury,p_action,v_amount,p_operation_id,'SEPARATE_TREASURY_REQUIRED'); end if;
 begin
  insert into public.diamond_wallets(user_id) select u from unnest(array[v_treasury,v_actor]) u order by u on conflict do nothing;
  perform 1 from public.diamond_wallets where user_id in(v_treasury,v_actor) order by user_id for update;
  -- A request waiting for locks cannot outlive its MFA freshness window.
  v_code:=campaign_private.platform_wallet_access(true);
  if v_code is not null then return campaign_private.platform_wallet_attempt(v_actor,v_treasury,p_action,v_amount,p_operation_id,v_code); end if;
  select available_diamonds into v_balance from public.diamond_wallets where user_id=v_treasury;
  if v_balance<v_amount then return campaign_private.platform_wallet_attempt(v_actor,v_treasury,p_action,v_amount,p_operation_id,'INSUFFICIENT_TREASURY_FUNDS'); end if;
  perform campaign_private.permit_treasury_delta(v_treasury,-v_amount,0,case when p_action='burn' then v_amount else 0 end);
  update public.diamond_wallets set available_diamonds=available_diamonds-v_amount,
    burned_diamonds=burned_diamonds+case when p_action='burn' then v_amount else 0 end,updated_at=clock_timestamp()
   where user_id=v_treasury;
  if p_action='transfer' then
   update public.diamond_wallets set available_diamonds=available_diamonds+v_amount,updated_at=clock_timestamp() where user_id=v_actor;
  end if;
  insert into public.platform_wallet_operations(operation_id,treasury_user_id,actor_user_id,destination_user_id,action,amount,reason,available_delta,destination_available_delta,burned_delta)
  values(p_operation_id,v_treasury,v_actor,case when p_action='transfer' then v_actor end,p_action,v_amount,btrim(p_reason),-v_amount,
   case when p_action='transfer' then v_amount else 0 end,case when p_action='burn' then v_amount else 0 end) returning * into v_transaction;
  v_result:=campaign_private.platform_wallet_attempt(v_actor,v_treasury,p_action,v_amount,p_operation_id,'COMPLETED',v_transaction.id);
  return v_result||jsonb_build_object('transaction',to_jsonb(v_transaction)||jsonb_build_object('amount',v_amount::text,'available_delta',v_transaction.available_delta::text,'destination_available_delta',v_transaction.destination_available_delta::text,'burned_delta',v_transaction.burned_delta::text));
 exception when others then
  -- Subtransaction rollback includes both wallets, journal and success audit.
  -- Only the safe failure outcome is committed outside that subtransaction.
 end;
 return campaign_private.platform_wallet_attempt(v_actor,v_treasury,p_action,v_amount,p_operation_id,'OPERATION_FAILED');
end $$;
revoke all on function public.platform_wallet_command(text,text,text,uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.platform_wallet_command(text,text,text,uuid,uuid,boolean) to authenticated;

create or replace function campaign_private.transfer(c public.earning_campaigns,f public.community_funding,p_actor uuid,p_event text,p_key text,p_to uuid,p_amount bigint,p_reason text) returns void
language plpgsql set search_path=pg_catalog,public as $$
begin
 if exists(select 1 from public.community_transfers where operation_key=p_key) then
  if not exists(select 1 from public.community_transfers where operation_key=p_key and campaign_id=c.id and event=p_event and amount=p_amount and actor_id=p_actor and reason=p_reason) then raise exception 'Idempotency key conflict'; end if;
  return;
 end if;
 if p_amount<=0 or p_to is null then raise exception 'Invalid transfer'; end if;
 -- Stable wallet order avoids creator/participant/treasury deadlocks.
 insert into public.diamond_wallets(user_id) values(c.creator_id),(p_to) on conflict do nothing;
 perform 1 from public.diamond_wallets where user_id in(c.creator_id,p_to) order by user_id for update;
 if p_event='fund' then
  update public.diamond_wallets set available_diamonds=available_diamonds-p_amount,reserved_diamonds=reserved_diamonds+p_amount,updated_at=clock_timestamp()
   where user_id=c.creator_id and available_diamonds>=p_amount;
  if not found then raise exception 'Insufficient available diamonds'; end if;
  update public.community_funding set escrow=escrow+p_amount,funded_at=clock_timestamp() where campaign_id=c.id;
  insert into public.community_transfers(campaign_id,operation_key,event,user_id,amount,available_delta,reserved_delta,actor_id,reason)
  values(c.id,p_key,p_event,c.creator_id,p_amount,-p_amount,p_amount,p_actor,p_reason);
 elsif p_event='fee_refund' then
  perform campaign_private.assert_treasury_financial_context('fee_refund');
  perform 1 from public.diamond_wallets where user_id=f.platform_user_id for update;
  perform campaign_private.permit_treasury_delta(f.platform_user_id,-p_amount,0,0);
  update public.diamond_wallets set available_diamonds=available_diamonds-p_amount,updated_at=clock_timestamp()
   where user_id=f.platform_user_id and available_diamonds>=p_amount;
  if not found then raise exception 'Insufficient platform funds'; end if;
  update public.diamond_wallets set available_diamonds=available_diamonds+p_amount,updated_at=clock_timestamp() where user_id=c.creator_id;
  update public.community_funding set fee_refunded=fee_refunded+p_amount where campaign_id=c.id and fee_refunded+p_amount<=fee;
  if not found then raise exception 'Fee refund exceeds fee'; end if;
  insert into public.community_transfers(campaign_id,operation_key,event,user_id,counterparty_id,amount,available_delta,reserved_delta,counterparty_available_delta,actor_id,reason)
  values(c.id,p_key,p_event,c.creator_id,f.platform_user_id,p_amount,p_amount,0,-p_amount,p_actor,p_reason);
 else
  update public.community_funding set escrow=escrow-p_amount,paid=paid+case when p_event='payout' then p_amount else 0 end,
    refunded=refunded+case when p_event='refund' then p_amount else 0 end where campaign_id=c.id and escrow>=p_amount;
  if not found then raise exception 'Insufficient escrow'; end if;
  update public.diamond_wallets set reserved_diamonds=reserved_diamonds-p_amount,updated_at=clock_timestamp() where user_id=c.creator_id and reserved_diamonds>=p_amount;
  if not found then raise exception 'Escrow reconciliation failed'; end if;
  update public.diamond_wallets set available_diamonds=available_diamonds+p_amount,updated_at=clock_timestamp() where user_id=p_to;
  insert into public.community_transfers(campaign_id,operation_key,event,user_id,counterparty_id,amount,available_delta,reserved_delta,counterparty_available_delta,actor_id,reason)
  values(c.id,p_key,p_event,c.creator_id,p_to,p_amount,case when p_to=c.creator_id then p_amount else 0 end,-p_amount,case when p_to=c.creator_id then 0 else p_amount end,p_actor,p_reason);
 end if;
 perform campaign_private.audit(p_actor,c.id,'community_'||p_event,jsonb_build_object('amount',p_amount,'operation',p_key,'reason',p_reason));
end $$;


create table public.platform_wallet_security_settings (
 singleton boolean primary key default true check(singleton),
 balance_visibility text not null default 'private' check(balance_visibility in ('private','staff','public')),
 updated_at timestamptz not null default clock_timestamp()
);
insert into public.platform_wallet_security_settings default values;
create table public.platform_wallet_visibility_history (
 operation_id uuid primary key,actor_user_id uuid not null references auth.users(id),
 visibility text not null check(visibility in ('private','staff','public')),
 reason text not null,created_at timestamptz not null default clock_timestamp()
);
alter table public.platform_wallet_security_settings enable row level security;
alter table public.platform_wallet_visibility_history enable row level security;
revoke all on public.platform_wallet_security_settings,public.platform_wallet_visibility_history from public,anon,authenticated,service_role;
create trigger treasury_visibility_history_immutable before update or delete on public.platform_wallet_visibility_history for each row execute function public.prevent_admin_audit_mutation();
create function public.platform_wallet_set_visibility(p_visibility text,p_operation_id uuid,p_reason text,p_confirmed boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare code text; prior public.platform_wallet_visibility_history;
begin
 code:=campaign_private.platform_wallet_access(true);
 if code is not null then raise exception '%',code using errcode='42501'; end if;
 if p_visibility is null or p_visibility not in ('private','staff','public') or p_operation_id is null
  or length(btrim(coalesce(p_reason,''))) not between 8 and 1000 or p_confirmed is distinct from true then raise exception 'Invalid visibility request'; end if;
 perform 1 from public.platform_wallet_security_settings where singleton for update;
 code:=campaign_private.platform_wallet_access(true);
 if code is not null then raise exception '%',code using errcode='42501'; end if;
 select * into prior from public.platform_wallet_visibility_history where operation_id=p_operation_id;
 if found then
  if prior.actor_user_id<>auth.uid() or prior.visibility<>p_visibility or prior.reason<>btrim(p_reason) then raise exception 'Idempotency conflict'; end if;
  return jsonb_build_object('ok',true,'replayed',true,'visibility',prior.visibility,'operationId',prior.operation_id);
 end if;
 update public.platform_wallet_security_settings set balance_visibility=p_visibility,updated_at=clock_timestamp() where singleton;
 insert into public.platform_wallet_visibility_history(operation_id,actor_user_id,visibility,reason) values(p_operation_id,auth.uid(),p_visibility,btrim(p_reason));
 perform campaign_private.audit(auth.uid(),null,'treasury_balance_visibility',jsonb_build_object('visibility',p_visibility,'operation_id',p_operation_id,'reason',btrim(p_reason)));
 return jsonb_build_object('ok',true,'visibility',p_visibility,'operationId',p_operation_id);
end $$;
revoke all on function public.platform_wallet_set_visibility(text,uuid,text,boolean) from public,anon,service_role;
grant execute on function public.platform_wallet_set_visibility(text,uuid,text,boolean) to authenticated;
-- This is deliberately a separate DTO from the privileged snapshot. No identity,
-- transaction, fee record, audit log or financial control is published.
create function campaign_private.treasury_balance_aggregate() returns jsonb
language sql set search_path=pg_catalog,public as $$
 select jsonb_build_object('available',coalesce(sum(w.available_diamonds),0)::text,
  'reserved',coalesce(sum(w.reserved_diamonds),0)::text,
  'total',coalesce(sum(w.available_diamonds::numeric+w.reserved_diamonds),0)::text,'asOf',clock_timestamp())
 from public.platform_wallet_identities t left join public.diamond_wallets w on w.user_id=t.user_id
$$;
create function public.platform_wallet_public_balance() returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if (select balance_visibility from public.platform_wallet_security_settings where singleton) is distinct from 'public' then raise exception 'Balance unavailable' using errcode='42501'; end if;
 return campaign_private.treasury_balance_aggregate();
end $$;
revoke all on function public.platform_wallet_public_balance() from public;
grant execute on function public.platform_wallet_public_balance() to anon,authenticated,service_role;
create function public.platform_wallet_balance() returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare visibility text;
begin
 select balance_visibility into visibility from public.platform_wallet_security_settings where singleton;
 if visibility='public' then return campaign_private.treasury_balance_aggregate(); end if;
 if campaign_private.platform_wallet_access(false) is null then return campaign_private.treasury_balance_aggregate(); end if;
 if visibility='staff' and auth.jwt()->>'role'='authenticated' and coalesce((auth.jwt()->>'exp')::numeric,0)>extract(epoch from clock_timestamp())
  and exists(select 1 from public.admin_staff_roles s join auth.users u on u.id=s.user_id where s.user_id=auth.uid() and s.role='moderator' and u.email_confirmed_at is not null)
  and not public.admin_user_is_restricted(auth.uid()) then return campaign_private.treasury_balance_aggregate(); end if;
 raise exception 'Balance unavailable' using errcode='42501';
end $$;
revoke all on function public.platform_wallet_balance() from public,anon,service_role;
grant execute on function public.platform_wallet_balance() to authenticated;
alter function public.platform_wallet_snapshot(integer,uuid) set schema campaign_private;
alter function campaign_private.platform_wallet_snapshot(integer,uuid) rename to platform_wallet_snapshot_core;
revoke all on function campaign_private.platform_wallet_snapshot_core(integer,uuid) from public,anon,authenticated,service_role;
create function public.platform_wallet_snapshot(p_page integer default 0,p_operation_id uuid default null) returns jsonb
language sql security definer set search_path=pg_catalog,public as $$
 select campaign_private.platform_wallet_snapshot_core(p_page,p_operation_id)||jsonb_build_object('balanceVisibility',(select balance_visibility from public.platform_wallet_security_settings where singleton))
$$;
revoke all on function public.platform_wallet_snapshot(integer,uuid) from public,anon,service_role;
grant execute on function public.platform_wallet_snapshot(integer,uuid) to authenticated;
create or replace function public.admin_search_users(p_query text default '', p_limit integer default 50, p_offset integer default 0)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, auth as $$
declare result jsonb;
begin
 if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
 p_limit := greatest(1,least(p_limit,100)); p_offset := greatest(0,p_offset);
 select jsonb_build_object(
  'total',(select count(*) from auth.users u left join public.profiles p on p.user_id=u.id
    where not public.platform_wallet_is_treasury(u.id) and not exists(select 1 from public.admin_staff_roles r where r.user_id=u.id)
      and (p_query='' or u.email ilike '%'||p_query||'%' or p.username ilike '%'||p_query||'%' or u.id::text=p_query)),
  'users',coalesce((select jsonb_agg(to_jsonb(page)) from (
   select u.id,u.email,u.created_at,u.last_sign_in_at,p.username,
     coalesce(w.available_diamonds,0)::text available_diamonds,coalesce(w.reserved_diamonds,0)::text reserved_diamonds,coalesce(w.burned_diamonds,0)::text burned_diamonds,
     coalesce((select sum(l.diamonds) from public.chat_reward_ledger l where l.user_id=u.id),0)::text legitimate_chat_diamonds,
     coalesce((select jsonb_agg(jsonb_build_object('planId',s.plan_id,'status',s.status,'expiresAt',s.expires_at) order by s.created_at desc) from public.user_subscriptions s where s.user_id=u.id),'[]'::jsonb) subscriptions,
     (select e.action from public.account_enforcement_events e where e.target_user_id=u.id order by e.created_at desc,e.id desc limit 1) enforcement_action,
     (select e.expires_at from public.account_enforcement_events e where e.target_user_id=u.id order by e.created_at desc,e.id desc limit 1) enforcement_expires_at
   from auth.users u left join public.profiles p on p.user_id=u.id left join public.diamond_wallets w on w.user_id=u.id
   where not public.platform_wallet_is_treasury(u.id) and not exists(select 1 from public.admin_staff_roles r where r.user_id=u.id)
     and (p_query='' or u.email ilike '%'||p_query||'%' or p.username ilike '%'||p_query||'%' or u.id::text=p_query)
   order by u.created_at desc limit p_limit offset p_offset
 ) page),'[]'::jsonb)) into result;
 return coalesce(result,'{"total":0,"users":[]}');
end $$;
revoke all on function public.admin_search_users(text,integer,integer) from public, anon, authenticated;
grant execute on function public.admin_search_users(text,integer,integer) to service_role;
-- Private schema functions must never be executable via exposed RPCs or service impersonation.
revoke all on all functions in schema campaign_private from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
