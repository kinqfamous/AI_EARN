begin;

create schema account_closure_private;
revoke all on schema account_closure_private from public, anon, authenticated, service_role;

-- Independent of auth.users and wallets so historical burns survive account erasure.
create table account_closure_private.diamond_burns (
  request_id uuid primary key,
  user_id uuid not null unique,
  reason text not null default 'account_deletion' check (reason = 'account_deletion'),
  amount bigint not null check (amount >= 0),
  recorded_at timestamptz not null default statement_timestamp()
);
alter table account_closure_private.diamond_burns enable row level security;
revoke all on account_closure_private.diamond_burns from public, anon, authenticated, service_role;

create function account_closure_private.financial_blockers(p_user_id uuid)
returns text[] language sql stable set search_path = '' as $$
  select array_remove(array[
    case when exists(select 1 from public.diamond_wallets where user_id=p_user_id and reserved_diamonds<>0)
      then 'reserved_diamonds' end,
    case when exists(select 1 from public.payment_intents where user_id=p_user_id and status in ('pending','verified_awaiting_approval','manual_review'))
           or exists(select 1 from public.crypto_payments where user_id=p_user_id and status in ('verified_awaiting_approval','manual_review'))
      then 'pending_deposit' end,
    case when exists(select 1 from public.withdrawals where user_id=p_user_id and status not in ('completed','refunded'))
      then 'pending_withdrawal' end,
    case when exists(select 1 from game_private.stake_positions where user_id=p_user_id and (shares<>0 or protected<>0))
           or exists(select 1 from public.diamond_flip_positions where user_id=p_user_id and (shares<>0 or claimable<>0))
      then 'staking_position' end,
    case when exists(select 1 from game_private.stake_unstakes where user_id=p_user_id and completed_at is null)
           or exists(select 1 from public.diamond_flip_withdrawals where user_id=p_user_id and status='cooldown')
      then 'pending_unstake' end,
    case when exists(select 1 from public.diamond_flip_flips where user_id=p_user_id and status='accepted')
           or exists(select 1 from public.prediction_entries e join public.prediction_rounds r on r.id=e.round_id
                      where e.user_id=p_user_id and r.status not in ('completed','cancelled'))
           or exists(select 1 from public.prediction_allocations where user_id=p_user_id and claimed_at is null)
      then 'unsettled_game' end,
    case when exists(select 1 from public.referral_commission_events where referrer_user_id=p_user_id and settlement_status='pending')
           or exists(select 1 from public.referral_reward_ledger where referrer_user_id=p_user_id and event_type='REFERRAL_COMMISSION' and claimed_at is null)
           or coalesce((select fractional_units_carried_forward from public.referral_daily_settlements
                         where referrer_user_id=p_user_id and status='complete'
                         order by settlement_date_utc desc limit 1),0)>0
      then 'referral_rewards' end,
    case when exists(select 1 from public.chat_reward_requests where user_id=p_user_id and status='reserved' and created_at>statement_timestamp()-interval '2 minutes')
           or exists(select 1 from public.earning_submissions where user_id=p_user_id and status in ('pending','clarification','unverifiable','disputed'))
           or exists(select 1 from public.earning_entitlements e where e.user_id=p_user_id and not exists(
                       select 1 from public.earning_claims c where c.entitlement_id=e.id))
           or exists(select 1 from public.social_task_submissions where user_id=p_user_id and status='pending')
           or exists(select 1 from game_private.diamond_spin_entitlements where user_id=p_user_id and redeemed_at is null)
           or exists(select 1 from game_private.diamond_spin_gold_rewards where user_id=p_user_id and granted_at is null)
      then 'pending_rewards' end
  ]::text[],null)
$$;
revoke all on function account_closure_private.financial_blockers(uuid) from public, anon, authenticated, service_role;

-- Internal accounting primitive. A future closure worker must own the lifecycle,
-- authenticate the consent and fence off operations that can create obligations
-- without writing to a wallet. Do not grant this function to application roles.
create function account_closure_private.burn_remaining_diamonds(
  p_request_id uuid, p_user_id uuid, p_acknowledged_amount bigint
)
returns bigint language plpgsql set search_path = '' as $$
declare
  prior account_closure_private.diamond_burns%rowtype;
  remaining bigint;
begin
  if p_request_id is null or p_user_id is null or p_acknowledged_amount is null or p_acknowledged_amount < 0 then
    raise exception 'Account deletion burn requires a request, account and acknowledged balance' using errcode='22023';
  end if;

  -- Serialize closure attempts, including zero-balance users with no wallet.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('account-closure:' || p_user_id::text,0));
  select * into prior from account_closure_private.diamond_burns where user_id=p_user_id;
  if found then
    if prior.request_id<>p_request_id or prior.amount<>p_acknowledged_amount then
      raise exception 'Account deletion burn was already recorded for a different confirmation' using errcode='22023';
    end if;
    return prior.amount;
  end if;

  -- Lock the Auth row for existence and exclude a concurrent identity deletion.
  perform 1 from auth.users where id=p_user_id for key share;
  if not found then raise exception 'Account does not exist' using errcode='22023'; end if;

  -- A concrete wallet row also serializes grants, claims and new wallet writes.
  insert into public.diamond_wallets(user_id) values(p_user_id) on conflict(user_id) do nothing;
  select available_diamonds into strict remaining from public.diamond_wallets where user_id=p_user_id for update;
  if cardinality(account_closure_private.financial_blockers(p_user_id))<>0 then
    raise exception 'Account has unsettled financial obligations' using errcode='55000';
  end if;
  if remaining<>p_acknowledged_amount then
    raise exception 'Diamond balance changed since confirmation' using errcode='22023';
  end if;

  update public.diamond_wallets
     set available_diamonds=0, burned_diamonds=burned_diamonds+remaining, updated_at=clock_timestamp()
   where user_id=p_user_id and remaining>0;
  insert into account_closure_private.diamond_burns(request_id,user_id,amount)
  values(p_request_id,p_user_id,remaining);
  return remaining;
end
$$;
revoke all on function account_closure_private.burn_remaining_diamonds(uuid,uuid,bigint) from public, anon, authenticated, service_role;

create function account_closure_private.reject_closed_wallet_write()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from account_closure_private.diamond_burns
            where user_id=new.user_id or (tg_op='UPDATE' and user_id=old.user_id)) then
    raise exception 'Account wallet is closed' using errcode='55000';
  end if;
  return new;
end
$$;
revoke all on function account_closure_private.reject_closed_wallet_write() from public, anon, authenticated, service_role;
create trigger reject_closed_wallet_write before insert or update on public.diamond_wallets
for each row execute function account_closure_private.reject_closed_wallet_write();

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
   coalesce((select sum(burned_delta) from public.platform_wallet_operations where action='burn'),0) treasury_burned,
   coalesce((select sum(burned) from game_private.diamond_spin_ledger),0) spin_burned,
   coalesce((select sum(burned) from game_private.stake_ledger),0) stake_burned,
   coalesce((select sum(amount) from account_closure_private.diamond_burns),0) deletion_burned
 ) select jsonb_build_object('totalDiamondsMinted',minted::text,
  'totalDiamondsBurned',(withdrawal_burned+prediction_burned+flip_burned+treasury_burned+spin_burned+stake_burned+deletion_burned)::text,
  'withdrawalDiamondsBurned',withdrawal_burned::text,'predictionDiamondsBurned',prediction_burned::text,
  'accountDeletionDiamondsBurned',deletion_burned::text,
  'diamondSpinDiamondsBurned',spin_burned::text,'stakeDiamondsBurned',stake_burned::text,
  'diamondFlipDiamondsBurned',flip_burned::text,'platformWalletDiamondsBurned',treasury_burned::text) from totals;
$$;
revoke all on function public.get_public_diamond_totals() from public,anon,authenticated;
grant execute on function public.get_public_diamond_totals() to service_role;

notify pgrst, 'reload schema';
commit;
