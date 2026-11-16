-- Platform Wallet: reviewed transfers/burns against existing wallets only.
-- Apply separately to staging. No balances or historical fees are migrated.
begin;
-- Ordinary campaign actions cannot be inserted into the existing staff-only
-- admin log. Keep their audit metadata without inventing a staff role.
create table public.campaign_user_audit_events (
 id uuid primary key default gen_random_uuid(), actor_user_id uuid not null references auth.users(id) on delete restrict,
 campaign_id uuid references public.earning_campaigns(id) on delete restrict,
 action_type text not null,new_values jsonb not null,created_at timestamptz not null default clock_timestamp()
);
alter table public.campaign_user_audit_events enable row level security;
revoke all on public.campaign_user_audit_events from public,anon,authenticated,service_role;
grant select on public.campaign_user_audit_events to service_role;
create index campaign_user_audit_campaign_time on public.campaign_user_audit_events(campaign_id,created_at desc);
create trigger campaign_user_audit_immutable before update or delete on public.campaign_user_audit_events
 for each row execute function public.prevent_admin_audit_mutation();
create or replace function campaign_private.audit(p_actor uuid,p_campaign uuid,p_action text,p_values jsonb default '{}') returns void
language plpgsql set search_path=pg_catalog,public as $$
declare v_role text;
begin
 select role into v_role from public.admin_staff_roles where user_id=p_actor;
 if v_role in ('super_admin','moderator') then
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
   values(p_actor,v_role,p_action,'earning_campaign',p_campaign::text,p_action,p_values);
 else
  insert into public.campaign_user_audit_events(actor_user_id,campaign_id,action_type,new_values) values(p_actor,p_campaign,p_action,p_values);
 end if;
end $$;

create table public.platform_wallet_operations (
 id uuid primary key default gen_random_uuid(), operation_id uuid not null unique,
 treasury_user_id uuid not null references auth.users(id) on delete restrict,
 actor_user_id uuid not null references auth.users(id) on delete restrict,
 destination_user_id uuid references auth.users(id) on delete restrict,
 action text not null check(action in ('transfer','burn')),
 amount bigint not null check(amount>0), reason text not null check(length(btrim(reason)) between 8 and 1000),
 available_delta bigint not null, destination_available_delta bigint not null, burned_delta bigint not null,
 created_at timestamptz not null default clock_timestamp(),
 check(treasury_user_id<>actor_user_id),
 check(available_delta=-amount),
 check(available_delta+destination_available_delta+burned_delta=0),
 check((action='transfer' and destination_user_id=actor_user_id and destination_available_delta=amount and burned_delta=0)
    or (action='burn' and destination_user_id is null and destination_available_delta=0 and burned_delta=amount))
);
create index platform_wallet_operations_account_time on public.platform_wallet_operations(treasury_user_id,created_at desc,id);
create table public.platform_wallet_attempts (
 id uuid primary key default gen_random_uuid(), operation_id uuid,
 actor_user_id uuid references auth.users(id) on delete restrict,
 treasury_user_id uuid references auth.users(id) on delete restrict,
 action text check(action in ('transfer','burn')), amount bigint,
 outcome text not null check(outcome in ('success','rejected')), code text not null,
 transaction_id uuid references public.platform_wallet_operations(id) on delete restrict,
 created_at timestamptz not null default clock_timestamp(),
 check((outcome='success' and transaction_id is not null) or (outcome='rejected' and transaction_id is null))
);
create index platform_wallet_attempts_time on public.platform_wallet_attempts(created_at desc,id);
create index platform_wallet_attempts_operation on public.platform_wallet_attempts(operation_id);
create index community_treasury_history on public.community_transfers(counterparty_id,event,created_at desc) where event in ('fee','fee_refund');
alter table public.platform_wallet_operations enable row level security;
alter table public.platform_wallet_attempts enable row level security;
revoke all on public.platform_wallet_operations,public.platform_wallet_attempts from public,anon,authenticated,service_role;
grant select on public.platform_wallet_operations,public.platform_wallet_attempts to service_role;
create trigger platform_wallet_operations_immutable before update or delete on public.platform_wallet_operations
 for each row execute function public.prevent_admin_audit_mutation();
create trigger platform_wallet_attempts_immutable before update or delete on public.platform_wallet_attempts
 for each row execute function public.prevent_admin_audit_mutation();

-- Called under the actual authenticated JWT, never a service-role impersonation.
create function campaign_private.platform_wallet_access(p_fresh boolean) returns text
language plpgsql set search_path=pg_catalog,public as $$
declare v_jwt jsonb:=auth.jwt(); v_actor uuid:=auth.uid(); v_now numeric:=extract(epoch from clock_timestamp());
begin
 if coalesce(v_jwt->>'role','')<>'authenticated' or v_actor is null then return 'AUTH_REQUIRED'; end if;
 if coalesce(v_jwt->>'exp','') !~ '^[0-9]{1,12}$' or (v_jwt->>'exp')::numeric<=v_now then return 'AUTH_REQUIRED'; end if;
 if not exists(select 1 from public.admin_staff_roles where user_id=v_actor and role='super_admin')
   or (select count(*) from public.admin_staff_roles where role='super_admin')<>1
   or not exists(select 1 from auth.users where id=v_actor and email_confirmed_at is not null)
   then return 'PRIMARY_ADMIN_REQUIRED'; end if;
 if public.admin_user_is_restricted(v_actor) then return 'ACCOUNT_RESTRICTED'; end if;
 if p_fresh then
  if coalesce(v_jwt->>'aal','')<>'aal2' then return 'MFA_REQUIRED'; end if;
  if jsonb_typeof(v_jwt->'amr') is distinct from 'array' then return 'FRESH_MFA_REQUIRED'; end if;
  if not exists(select 1 from jsonb_array_elements(v_jwt->'amr') m
    where m->>'method' in ('totp','mfa/totp') and
     case when jsonb_typeof(m->'timestamp')='number' and coalesce(m->>'timestamp','') ~ '^[0-9]{1,12}$'
      then (m->>'timestamp')::numeric between v_now-300 and v_now+30 else false end)
   then return 'FRESH_MFA_REQUIRED'; end if;
 end if;
 return null;
end $$;

create function campaign_private.platform_wallet_attempt(p_actor uuid,p_treasury uuid,p_action text,p_amount bigint,p_operation uuid,p_code text,p_transaction uuid default null) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare v_id uuid; v_role text;
begin
 insert into public.platform_wallet_attempts(operation_id,actor_user_id,treasury_user_id,action,amount,outcome,code,transaction_id)
 values(p_operation,(select id from auth.users where id=p_actor),(select id from auth.users where id=p_treasury),
  case when p_action in ('transfer','burn') then p_action end,p_amount,case when p_transaction is null then 'rejected' else 'success' end,p_code,p_transaction) returning id into v_id;
 select role into v_role from public.admin_staff_roles where user_id=p_actor;
 if v_role in ('super_admin','moderator') then
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,outcome,new_values)
  values(p_actor,v_role,'platform_wallet_'||coalesce(p_action,'request'),'platform_wallet',p_treasury::text,
    case when p_transaction is null then 'Platform Wallet request rejected: '||p_code else 'Authorized Platform Wallet '||p_action end,
    case when p_transaction is null then 'rejected' else 'success' end,
    jsonb_build_object('attempt_id',v_id,'operation_id',p_operation,'transaction_id',p_transaction,'amount',p_amount::text,'code',p_code));
 end if;
 return jsonb_build_object('ok',p_transaction is not null,'code',p_code,'attemptId',v_id,'transactionId',p_transaction);
end $$;

-- This narrow server-only logger records rejections before the session RPC runs.
-- It never receives a token, arbitrary error message, destination or financial delta.
create function public.platform_wallet_rejection(p_actor uuid,p_code text,p_operation uuid default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if p_code not in ('AUTH_REQUIRED','PRIMARY_ADMIN_REQUIRED','ACCOUNT_RESTRICTED','MFA_REQUIRED','FRESH_MFA_REQUIRED','INVALID_REQUEST','INVALID_AMOUNT','ORIGIN_NOT_ALLOWED') then raise exception 'Invalid rejection code'; end if;
 return campaign_private.platform_wallet_attempt(p_actor,null,null,null,p_operation,p_code);
end $$;
revoke all on function public.platform_wallet_rejection(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.platform_wallet_rejection(uuid,text,uuid) to service_role;

create function public.platform_wallet_command(p_action text,p_amount text,p_reason text,p_operation_id uuid,p_expected_treasury uuid,p_confirmed boolean) returns jsonb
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

create function public.platform_wallet_snapshot(p_page integer default 0,p_operation_id uuid default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_code text; v_treasury uuid; v_actor uuid:=auth.uid(); v_history jsonb; v_attempts jsonb; v_receipt jsonb;
begin
 v_code:=campaign_private.platform_wallet_access(false);
 if v_code is not null then raise exception 'Primary administrator session required' using errcode='42501'; end if;
 if p_page is null or p_page not between 0 and 10000 then raise exception 'Invalid page'; end if;
 if p_operation_id is not null then perform pg_advisory_xact_lock(hashtextextended('platform-wallet:'||p_operation_id,0)); end if;
 select platform_user_id into v_treasury from public.community_pricing order by id desc limit 1;
 select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc,q.id desc),'[]') into v_history from (
  select id,created_at,actor_user_id,action,amount::text amount,treasury_user_id source_user_id,destination_user_id,null::uuid campaign_id,operation_id,reason
  from public.platform_wallet_operations
  union all
  select t.id,t.created_at,t.actor_id,case when t.event='fee' then 'community_fee' else 'exceptional_fee_refund' end,t.amount::text,
   case when t.event='fee' then t.user_id else t.counterparty_id end,
   case when t.event='fee' then t.counterparty_id else t.user_id end,t.campaign_id,null::uuid,t.reason
  from public.community_transfers t where t.event in ('fee','fee_refund')
  order by created_at desc,id desc limit 25 offset p_page*25
 ) q;
 select coalesce(jsonb_agg(to_jsonb(q)||jsonb_build_object('amount',q.amount::text) order by q.created_at desc,q.id desc),'[]') into v_attempts from (
  select * from public.platform_wallet_attempts order by created_at desc,id desc limit 25 offset p_page*25
 ) q;
 select to_jsonb(o)||jsonb_build_object('amount',o.amount::text,'available_delta',o.available_delta::text,'destination_available_delta',o.destination_available_delta::text,'burned_delta',o.burned_delta::text) into v_receipt from public.platform_wallet_operations o where operation_id=p_operation_id and actor_user_id=v_actor;
 return jsonb_build_object('treasuryUserId',v_treasury,'personalUserId',v_actor,'configured',v_treasury is not null,
  'available',coalesce((select available_diamonds::text from public.diamond_wallets where user_id=v_treasury),'0'),
  'reserved',coalesce((select reserved_diamonds::text from public.diamond_wallets where user_id=v_treasury),'0'),
  'lifetimeFees',coalesce((select sum(amount)::text from public.community_transfers where event='fee'),'0'),
  'lifetimeFeeRefunds',coalesce((select sum(amount)::text from public.community_transfers where event='fee_refund'),'0'),
  'lifetimeTransfers',coalesce((select sum(amount)::text from public.platform_wallet_operations where action='transfer'),'0'),
  'lifetimeBurns',coalesce((select sum(burned_delta)::text from public.platform_wallet_operations),'0'),
  'history',v_history,'audit',v_attempts,'hasMore',jsonb_array_length(v_history)=25 or jsonb_array_length(v_attempts)=25,
  'receipt',v_receipt,'serverTime',clock_timestamp(),'mfaMaxAgeSeconds',300);
end $$;
revoke all on function public.platform_wallet_snapshot(integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_wallet_snapshot(integer,uuid) to authenticated;

-- Preserve every existing mint/burn source and add treasury burns exactly once.
create or replace function public.get_public_diamond_totals()
returns jsonb language sql stable security definer set search_path='' as $$
 with chat_mints as (
  select coalesce(sum(e.eligible_diamonds),0)::numeric amount from public.eligible_chat_earning_events e
  union all
  select coalesce(sum(l.diamonds),0)::numeric from public.chat_reward_ledger l
   where not exists(select 1 from public.eligible_chat_earning_events e where e.user_id=l.user_id and e.chat_request_id=l.chat_request_id)
  union all
  select coalesce(sum(r.reward_diamonds),0)::numeric from public.chat_reward_requests r
   where r.status='completed' and r.free_reward and r.reward_diamonds>0
    and not exists(select 1 from public.eligible_chat_earning_events e where e.user_id=r.user_id and e.chat_request_id=r.chat_request_id)
    and not exists(select 1 from public.chat_reward_ledger l where l.user_id=r.user_id and l.chat_request_id=r.chat_request_id)
 ), totals as (
  select (select sum(amount) from chat_mints)
   +coalesce((select sum(r.diamonds) from public.referral_reward_ledger r where r.event_type='REFERRAL_COMMISSION'),0)
   +coalesce((select sum(a.diamond_delta) from public.admin_reward_adjustments a where a.adjustment_type='support_compensation' and a.diamond_delta>0),0) minted,
   coalesce((select sum(l.burned_delta) from public.withdrawal_wallet_ledger l join public.withdrawals w on w.id=l.withdrawal_id
    where l.event_type='withdrawal_burn' and w.status='completed' and w.completed_at is not null and w.verified_payout_signature is not null),0) withdrawal_burned,
   coalesce((select sum(amount) from public.prediction_fee_burns),0) prediction_burned,
   coalesce((select sum(burned_delta) from public.diamond_flip_ledger),0) flip_burned,
   coalesce((select sum(burned_delta) from public.platform_wallet_operations where action='burn'),0) treasury_burned
 ) select jsonb_build_object('totalDiamondsMinted',minted::text,
  'totalDiamondsBurned',(withdrawal_burned+prediction_burned+flip_burned+treasury_burned)::text,
  'withdrawalDiamondsBurned',withdrawal_burned::text,'predictionDiamondsBurned',prediction_burned::text,
  'diamondFlipDiamondsBurned',flip_burned::text,'platformWalletDiamondsBurned',treasury_burned::text) from totals;
$$;
revoke all on function public.get_public_diamond_totals() from public,anon,authenticated;
grant execute on function public.get_public_diamond_totals() to service_role;
notify pgrst,'reload schema';
commit;
