-- Referral commissions settled before this migration were credited directly to
-- diamond_wallets. Treat every existing ledger row as claimed so history cannot
-- be paid twice. Future settlement rows are explicitly claimable.
alter table public.referral_reward_ledger
  add column if not exists claimed_at timestamptz default now();

create index if not exists referral_reward_ledger_claimable
  on public.referral_reward_ledger (referrer_user_id, created_at)
  where claimed_at is null;

-- Settlements continue to preserve the existing daily schedule and fractional
-- carry, but whole-diamond commissions now wait in the ledger for user claim.
create or replace function public.settle_referral_rewards(p_settlement_date date default (timezone('utc', now())::date - 1))
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_referrer uuid;
  v_pending bigint;
  v_pending_source bigint;
  v_carry bigint;
  v_total bigint;
  v_whole bigint;
  v_remainder bigint;
  v_id uuid;
  v_done integer := 0;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_settlement_date >= timezone('utc', now())::date then raise exception 'Only completed UTC days may be settled'; end if;

  for v_referrer in
    select distinct candidates.referrer_user_id from (
      select events.referrer_user_id from public.referral_commission_events events
      where events.settlement_status = 'pending'
        and events.earned_at < ((p_settlement_date + 1)::timestamp at time zone 'UTC')
      union
      select prior.referrer_user_id from public.referral_daily_settlements prior
      where prior.fractional_units_carried_forward > 0
    ) candidates order by candidates.referrer_user_id
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_referrer::text || ':' || p_settlement_date::text, 0));
    if exists (select 1 from public.referral_daily_settlements where referrer_user_id = v_referrer and settlement_date_utc = p_settlement_date and status = 'complete') then
      continue;
    end if;
    select coalesce(sum(commission_amount_fractional_units), 0), coalesce(sum(eligible_source_diamonds), 0)
      into v_pending, v_pending_source
    from public.referral_commission_events
    where referrer_user_id = v_referrer and settlement_status = 'pending'
      and earned_at < ((p_settlement_date + 1)::timestamp at time zone 'UTC');
    select coalesce((select fractional_units_carried_forward from public.referral_daily_settlements
      where referrer_user_id = v_referrer and settlement_date_utc < p_settlement_date
      order by settlement_date_utc desc limit 1), 0) into v_carry;
    v_total := v_pending + v_carry;
    if v_total = 0 then continue; end if;
    v_whole := v_total / 10;
    v_remainder := v_total % 10;

    insert into public.referral_daily_settlements (
      referrer_user_id, settlement_date_utc, total_eligible_source_diamonds,
      total_commission_fractional_units, whole_diamonds_credited,
      fractional_units_carried_forward, status, processed_at
    ) values (v_referrer, p_settlement_date, v_pending_source, v_total, v_whole, v_remainder, 'processing', now())
    on conflict (referrer_user_id, settlement_date_utc) do nothing
    returning id into v_id;
    if v_id is null then continue; end if;

    update public.referral_commission_events
      set settlement_status = 'settled', settlement_id = v_id, settled_at = now()
      where referrer_user_id = v_referrer and settlement_status = 'pending'
        and earned_at < ((p_settlement_date + 1)::timestamp at time zone 'UTC');
    if v_whole > 0 then
      insert into public.referral_reward_ledger (referrer_user_id, settlement_id, diamonds, event_type, claimed_at)
      values (v_referrer, v_id, v_whole, 'REFERRAL_COMMISSION', null);
    end if;
    update public.referral_daily_settlements set status = 'complete', processed_at = now() where id = v_id;
    v_done := v_done + 1;
  end loop;
  return v_done;
end $$;
revoke all on function public.settle_referral_rewards(date) from public, anon, authenticated;
grant execute on function public.settle_referral_rewards(date) to service_role;

-- The caller's auth.uid() scopes both row locking and wallet credit. The locked
-- ledger rows and wallet update commit or roll back as one PostgreSQL transaction.
create or replace function public.claim_referral_rewards()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_email_confirmed timestamptz;
  v_amount bigint;
  v_count bigint;
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  select email_confirmed_at into v_email_confirmed from auth.users where id = v_user;
  if v_email_confirmed is null then raise exception 'Verified account required to claim referral rewards'; end if;

  with claimable as (
    select id, diamonds from public.referral_reward_ledger
    where referrer_user_id = v_user and event_type = 'REFERRAL_COMMISSION' and claimed_at is null
    order by created_at, id
    for update
  ), claimed as (
    update public.referral_reward_ledger ledger
      set claimed_at = now()
      from claimable
      where ledger.id = claimable.id
      returning ledger.diamonds
  )
  select coalesce(sum(diamonds), 0), count(*) into v_amount, v_count from claimed;

  if v_amount <= 0 then raise exception 'No claimable referral rewards'; end if;
  insert into public.diamond_wallets (user_id, available_diamonds)
  values (v_user, v_amount)
  on conflict (user_id) do update set
    available_diamonds = public.diamond_wallets.available_diamonds + excluded.available_diamonds,
    updated_at = now();
  return jsonb_build_object('claimed', true, 'diamonds', v_amount::text, 'rewardCount', v_count);
end $$;
revoke all on function public.claim_referral_rewards() from public, anon;
grant execute on function public.claim_referral_rewards() to authenticated;

-- Refresh account-owned statistics. Legacy ledger rows remain claimed; only new
-- settlement rows with claimed_at null contribute to claimableDiamonds.
create or replace function public.get_referral_dashboard()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_code text;
  v_limit integer;
  v_unlimited boolean := false;
  v_count bigint;
  v_pending bigint;
  v_earned bigint;
  v_claimable bigint;
  v_claimed bigint;
  v_eligible boolean := false;
  v_referrals jsonb;
  v_settlements jsonb;
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  select email_confirmed_at is not null into v_eligible from auth.users where id = v_user;
  select referral_code into v_code from public.referral_profiles where user_id = v_user;
  select coalesce(bool_or(plan_id in ('pro', 'business', 'elite')), false),
         coalesce(max(case plan_id when 'starter' then 20 when 'basic' then 50 else 0 end), 0)
    into v_unlimited, v_limit from public.user_subscriptions
    where user_id = v_user and status = 'active' and activated_at <= now() and now() < expires_at;
  if not v_unlimited and v_limit = 0 then v_limit := 5; end if;
  select count(*) into v_count from public.referral_relationships where referrer_user_id = v_user and status = 'active';
  select coalesce(sum(commission_amount_fractional_units) filter (where settlement_status = 'pending'), 0),
         coalesce(sum(commission_amount_fractional_units), 0)
    into v_pending, v_earned from public.referral_commission_events where referrer_user_id = v_user;
  select coalesce(sum(diamonds) filter (where claimed_at is null and event_type = 'REFERRAL_COMMISSION'), 0),
         coalesce(sum(diamonds) filter (where claimed_at is not null and event_type = 'REFERRAL_COMMISSION'), 0)
    into v_claimable, v_claimed from public.referral_reward_ledger where referrer_user_id = v_user;
  select coalesce(jsonb_agg(jsonb_build_object(
    'displayName', 'Member ' || left(referral.referred_user_id::text, 8), 'joinedAt', referral.attributed_at,
    'earningRecently', exists(select 1 from public.eligible_chat_earning_events earnings
      where earnings.user_id = referral.referred_user_id and earnings.earned_at >= now() - interval '30 days'),
    'commissionFractionalUnits', coalesce((select sum(events.commission_amount_fractional_units) from public.referral_commission_events events
      where events.referrer_user_id = v_user and events.referred_user_id = referral.referred_user_id), 0)
  ) order by referral.attributed_at desc), '[]'::jsonb)
  into v_referrals from public.referral_relationships referral
  where referral.referrer_user_id = v_user and referral.status = 'active';
  select coalesce(jsonb_agg(jsonb_build_object(
    'date', settlement_date_utc, 'eligibleCommissionFractionalUnits', total_commission_fractional_units,
    'diamondsCredited', whole_diamonds_credited, 'fractionalUnitsCarriedForward', fractional_units_carried_forward,
    'status', status
  ) order by settlement_date_utc desc), '[]'::jsonb)
  into v_settlements from (select * from public.referral_daily_settlements
    where referrer_user_id = v_user order by settlement_date_utc desc limit 30) settlement;

  return jsonb_build_object(
    'code', v_code, 'referralCount', v_count,
    'limit', case when v_unlimited then null else v_limit end,
    'unlimited', v_unlimited, 'remaining', case when v_unlimited then null else greatest(0, v_limit - v_count) end,
    'newReferralsLocked', (not v_unlimited and v_count >= v_limit),
    'activeEarningReferrals', (select count(distinct relationship.referred_user_id)
      from public.referral_relationships relationship
      join public.eligible_chat_earning_events earnings on earnings.user_id = relationship.referred_user_id
      where relationship.referrer_user_id = v_user and relationship.status = 'active' and earnings.earned_at >= now() - interval '30 days'),
    'pendingFractionalUnits', v_pending, 'claimableDiamonds', v_claimable,
    'claimEligible', coalesce(v_eligible, false),
    'claimedDiamonds', v_claimed, 'lifetimeCommissionFractionalUnits', v_earned,
    'referrals', v_referrals, 'settlements', v_settlements
  );
end $$;
revoke all on function public.get_referral_dashboard() from public, anon;
grant execute on function public.get_referral_dashboard() to authenticated;
