begin;
set local lock_timeout='5s';

-- Admin deductions are a distinct burn source. The adjustment itself remains
-- the immutable source of actor, target, reason, request key and timestamp.
create table public.admin_adjustment_burns (
  id uuid primary key default gen_random_uuid(),
  adjustment_id uuid not null unique references public.admin_reward_adjustments(id) on delete restrict,
  request_id uuid not null unique,
  user_id uuid not null references auth.users(id) on delete restrict,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  amount bigint not null check (amount > 0),
  reason text not null check (length(btrim(reason)) >= 8),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (request_id) references public.admin_reward_adjustments(idempotency_key) on delete restrict
);
create index admin_adjustment_burns_user_created on public.admin_adjustment_burns(user_id,created_at desc);
alter table public.admin_adjustment_burns enable row level security;
revoke all on public.admin_adjustment_burns from public,anon,authenticated,service_role;
grant select on public.admin_adjustment_burns to service_role;
create trigger admin_adjustment_burns_immutable before update or delete on public.admin_adjustment_burns
  for each row execute function public.prevent_admin_audit_mutation();

-- Extend the private rollup by one metric while retaining every existing bucket
-- and pending transaction exactly as recorded.
-- Quiesce every table whose triggers enqueue rollup deltas before changing the
-- array width. Otherwise a transaction already inside an old trigger could
-- enqueue a nine-element row after the migration commits.
lock table public.admin_reward_adjustments,public.chat_reward_ledger,public.chat_reward_requests,
  public.diamond_flip_ledger,public.eligible_chat_earning_events,public.platform_wallet_operations,
  public.prediction_fee_burns,public.referral_reward_ledger,public.withdrawals,public.withdrawal_wallet_ledger,
  account_closure_private.diamond_burns,careers_private.financial_burns,game_private.diamond_spin_ledger,
  game_private.stake_ledger,public.admin_adjustment_burns,
  diamond_supply_private.buckets,diamond_supply_private.pending in share row exclusive mode;
alter table diamond_supply_private.buckets alter column amounts set default array_fill(0::numeric,array[10]);
alter table diamond_supply_private.pending alter column amounts set default array_fill(0::numeric,array[10]);
update diamond_supply_private.buckets set amounts=amounts||0::numeric where cardinality(amounts)=9;
update diamond_supply_private.pending set amounts=amounts||0::numeric where cardinality(amounts)=9;

create or replace function diamond_supply_private.flush()
returns trigger language plpgsql security definer set search_path='' as $$
declare delta numeric[];
begin
  delete from diamond_supply_private.pending where tx=new.tx returning amounts into delta;
  if not found or delta=array_fill(0::numeric,array[10]) then return null; end if;
  insert into diamond_supply_private.buckets as current(bucket,amounts)
    values(1+mod(new.tx,127)::integer,delta)
    on conflict(bucket) do update set amounts=array(
      select current.amounts[i]+excluded.amounts[i] from generate_series(1,10) as indexes(i) order by i
    );
  return null;
end $$;

create or replace function diamond_supply_private.apply_delta(metric integer, delta numeric)
returns void language plpgsql security definer set search_path='' as $$
declare amounts numeric[]:=array_fill(0::numeric,array[10]);
begin
  if coalesce(delta,0)=0 then return; end if;
  amounts[metric]:=delta;
  insert into diamond_supply_private.pending as current(tx,amounts)
    values(pg_current_xact_id()::text::bigint,amounts)
    on conflict(tx) do update set amounts[metric]=current.amounts[metric]+delta;
end $$;

create or replace function diamond_supply_private.ledger_totals()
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
   coalesce((select sum(l.burned_delta) from public.withdrawal_wallet_ledger l join public.withdrawals w on w.id=l.withdrawal_id where l.event_type='withdrawal_burn' and w.status='completed' and w.completed_at is not null and w.verified_payout_signature is not null),0) withdrawal_burned,
   coalesce((select sum(amount) from public.prediction_fee_burns),0) prediction_burned,
   coalesce((select sum(burned_delta) from public.diamond_flip_ledger),0) flip_burned,
   coalesce((select sum(burned_delta) from public.platform_wallet_operations where action='burn'),0) treasury_burned,
   coalesce((select sum(burned) from game_private.diamond_spin_ledger),0) spin_burned,
   coalesce((select sum(burned) from game_private.stake_ledger),0) stake_burned,
   coalesce((select sum(amount) from account_closure_private.diamond_burns),0) deletion_burned,
   coalesce((select sum(amount) from careers_private.financial_burns),0) careers_burned,
   coalesce((select sum(amount) from public.admin_adjustment_burns),0) admin_adjustment_burned
 ) select jsonb_build_object(
  'totalDiamondsMinted',minted::text,
  'totalDiamondsBurned',(withdrawal_burned+prediction_burned+flip_burned+treasury_burned+spin_burned+stake_burned+deletion_burned+careers_burned+admin_adjustment_burned)::text,
  'withdrawalDiamondsBurned',withdrawal_burned::text,'predictionDiamondsBurned',prediction_burned::text,
  'accountDeletionDiamondsBurned',deletion_burned::text,'careersDiamondsBurned',careers_burned::text,
  'diamondSpinDiamondsBurned',spin_burned::text,'stakeDiamondsBurned',stake_burned::text,
  'diamondFlipDiamondsBurned',flip_burned::text,'platformWalletDiamondsBurned',treasury_burned::text,
  'adminAdjustmentDiamondsBurned',admin_adjustment_burned::text
 ) from totals;
$$;

create or replace function public.get_public_diamond_totals()
returns jsonb language sql stable security definer set search_path='' as $$
  with sources as (
    select amounts from diamond_supply_private.buckets
    union all
    select amounts from diamond_supply_private.pending where tx=pg_current_xact_id_if_assigned()::text::bigint
  ), totals as (
    select sum(amounts[1]) minted,sum(amounts[2]) withdrawal,sum(amounts[3]) prediction,sum(amounts[4]) flip,
      sum(amounts[5]) platform,sum(amounts[6]) spin,sum(amounts[7]) stake,sum(amounts[8]) deletion,sum(amounts[9]) careers,
      sum(amounts[10]) admin_adjustment from sources
  )
  select jsonb_build_object(
    'totalDiamondsMinted',minted::text,
    'totalDiamondsBurned',(withdrawal+prediction+flip+platform+spin+stake+deletion+careers+admin_adjustment)::text,
    'withdrawalDiamondsBurned',withdrawal::text,'predictionDiamondsBurned',prediction::text,
    'diamondFlipDiamondsBurned',flip::text,'platformWalletDiamondsBurned',platform::text,
    'diamondSpinDiamondsBurned',spin::text,'stakeDiamondsBurned',stake::text,
    'accountDeletionDiamondsBurned',deletion::text,'careersDiamondsBurned',careers::text,
    'adminAdjustmentDiamondsBurned',admin_adjustment::text
  ) from totals;
$$;

create trigger diamond_supply_admin_adjustment_burn after insert or update of amount or delete on public.admin_adjustment_burns
  for each row execute function diamond_supply_private.simple_delta('10','amount');

create or replace function public.admin_adjust_diamonds(
  p_actor_id uuid,p_user_id uuid,p_delta bigint,p_adjustment_type text,p_reason text,p_idempotency_key uuid
) returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare prior public.admin_reward_adjustments%rowtype; wallet_balance bigint; burned_balance bigint; adjustment_id uuid; burn_amount bigint;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor_id and role='super_admin') then raise exception 'Super administrator required'; end if;
  if p_user_id is null or p_idempotency_key is null or p_delta is null or p_adjustment_type is null or p_delta=0 or p_delta < -1000000000 or p_delta > 1000000000 or
     p_adjustment_type not in ('missing_reward','support_compensation','calculation_correction','fraud_reversal') or
     length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Invalid adjustment' using errcode='22023'; end if;
  if exists(select 1 from public.admin_staff_roles where user_id=p_user_id) then raise exception 'Staff balances cannot be adjusted here'; end if;
  if public.platform_wallet_is_treasury(p_user_id) then raise exception 'Platform wallet cannot be adjusted here'; end if;

  -- Serialize retries on the request key before inspecting the immutable ledger.
  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text,0));
  select * into prior from public.admin_reward_adjustments where idempotency_key=p_idempotency_key;
  if found then
    if prior.user_id=p_user_id and prior.actor_user_id=p_actor_id and prior.diamond_delta=p_delta and
       prior.adjustment_type=p_adjustment_type and prior.reason=btrim(p_reason) then return prior.id; end if;
    raise exception 'Idempotency key was already used for a different adjustment' using errcode='22023';
  end if;

  insert into public.diamond_wallets(user_id,available_diamonds) values(p_user_id,0) on conflict(user_id) do nothing;
  select available_diamonds,burned_diamonds into wallet_balance,burned_balance
    from public.diamond_wallets where user_id=p_user_id for update;
  if p_delta<0 and wallet_balance < -p_delta then
    raise exception 'INSUFFICIENT_AVAILABLE_DIAMONDS' using errcode='22023';
  end if;
  if p_delta<0 and burned_balance > 9223372036854775807-(-p_delta) then
    raise exception 'Burned Diamond balance overflow' using errcode='22003';
  end if;
  if p_delta>0 and wallet_balance > 9223372036854775807-p_delta then
    raise exception 'Available Diamond balance overflow' using errcode='22003';
  end if;

  insert into public.admin_reward_adjustments(idempotency_key,user_id,actor_user_id,adjustment_type,diamond_delta,reason)
    values(p_idempotency_key,p_user_id,p_actor_id,p_adjustment_type,p_delta,btrim(p_reason)) returning id into adjustment_id;
  burn_amount:=case when p_delta<0 then -p_delta else 0 end;
  update public.diamond_wallets set available_diamonds=available_diamonds+p_delta,
    burned_diamonds=burned_diamonds+burn_amount,updated_at=clock_timestamp() where user_id=p_user_id;
  if burn_amount>0 then
    insert into public.admin_adjustment_burns(adjustment_id,request_id,user_id,actor_user_id,amount,reason)
      values(adjustment_id,p_idempotency_key,p_user_id,p_actor_id,burn_amount,btrim(p_reason));
  end if;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
    values(p_actor_id,'super_admin','manual_diamond_adjustment','user',p_user_id::text,btrim(p_reason),
      jsonb_build_object('adjustment_id',adjustment_id,'type',p_adjustment_type,'diamond_delta',p_delta,
        'burned_amount',burn_amount,'idempotency_key',p_idempotency_key));
  return adjustment_id;
end $$;
revoke all on function public.admin_adjust_diamonds(uuid,uuid,bigint,text,text,uuid) from public,anon,authenticated;
grant execute on function public.admin_adjust_diamonds(uuid,uuid,bigint,text,text,uuid) to service_role;

do $$
begin
  if diamond_supply_private.ledger_totals() is distinct from public.get_public_diamond_totals() then
    raise exception 'DIAMOND_SUPPLY_BASELINE_MISMATCH_AFTER_ADMIN_BURN_MIGRATION';
  end if;
end $$;

commit;
