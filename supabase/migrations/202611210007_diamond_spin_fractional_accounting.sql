begin;

-- Serialize the accounting cutover with the existing settlement entry point.
select id from game_private.stake_pools where id='general' for update;

create sequence game_private.diamond_spin_fraction_sequence as bigint;
revoke all on sequence game_private.diamond_spin_fraction_sequence from public,anon,authenticated,service_role;

alter table game_private.diamond_spin_results
  add column accounting_version smallint not null default 1 check (accounting_version in (1,2)),
  add column fraction_sequence bigint,
  add column player_tenths_before smallint,
  add column player_tenths_after smallint,
  add constraint diamond_spin_fraction_shape check (
    (fraction_sequence is null and player_tenths_before is null and player_tenths_after is null
      and (accounting_version=1 or kind='paid'))
    or (fraction_sequence is not null and fraction_sequence>0 and accounting_version=2 and kind<>'paid'
      and player_tenths_before is not null and player_tenths_before between -9 and 9
      and player_tenths_after is not null and player_tenths_after between -9 and 9
      and (player_tenths_before<0 or player_tenths_after>=0)
      and (gross=0 or player_tenths_after>=0)
      and player_tenths_before+fee_carry_before in (0,10)
      and player_tenths_after+fee_carry_after in (0,10))
  );
create unique index diamond_spin_fraction_sequence_unique on game_private.diamond_spin_results(fraction_sequence)
  where fraction_sequence is not null;
create index diamond_spin_latest_fraction on game_private.diamond_spin_results(user_id,fraction_sequence desc)
  where fraction_sequence is not null;

-- Retain legacy per-result checks alongside the exact settlement checks.
do $$
declare constraint_name text;
begin
  select conname into strict constraint_name from pg_constraint
    where conrelid='game_private.diamond_spin_results'::regclass and contype='c'
      and pg_get_constraintdef(oid) like '%player_credit = (gross - fee)%';
  execute format('alter table game_private.diamond_spin_results drop constraint %I',constraint_name);
end
$$;

alter table game_private.diamond_spin_results add constraint diamond_spin_fraction_conservation check (
  kind='paid'
  or (
    gross::numeric + fee_carry_before = fee::numeric*10 + fee_carry_after
    and case when fraction_sequence is null then player_credit=gross-fee else
      gross::numeric*9 + player_tenths_before = player_credit::numeric*10 + player_tenths_after
    end
    and (gross>0 or (player_credit=0 and fee=0))
  )
);

alter table game_private.diamond_spin_ledger
  add column escrow_delta smallint not null default 0 check (escrow_delta between -1 and 1),
  add column wallet_before bigint,
  add column wallet_after bigint,
  add column wallet_burn_before bigint,
  add column wallet_burn_after bigint,
  add constraint diamond_spin_wallet_receipt check (
    num_nonnulls(wallet_before,wallet_after,wallet_burn_before,wallet_burn_after)=0
    or (num_nonnulls(wallet_before,wallet_after,wallet_burn_before,wallet_burn_after)=4
      and least(wallet_before,wallet_after,wallet_burn_before,wallet_burn_after)>=0
      and wallet_after::numeric-wallet_before=wallet_delta
      and wallet_burn_after::numeric-wallet_burn_before=burned)
  );
do $$
declare constraint_name text;
begin
  select conname into strict constraint_name from pg_constraint
    where conrelid='game_private.diamond_spin_ledger'::regclass and contype='c'
      and pg_get_constraintdef(oid) like '%wallet_delta%general_pnl%independent_pnl%';
  execute format('alter table game_private.diamond_spin_ledger drop constraint %I',constraint_name);
end
$$;
alter table game_private.diamond_spin_ledger add constraint diamond_spin_escrow_conservation
  check (wallet_delta::numeric+burned+general_pnl+independent_pnl+escrow_delta=0);

-- The old algorithm issued the residual to the player ahead of accrual.
-- Its signed opening offset is an advance, with equal deferred fee and zero
-- cash backing. A future payout clears it without debiting the existing wallet.
create function game_private.diamond_spin_fraction_position(p_user uuid)
returns table(player_tenths smallint,fee_tenths smallint)
language sql stable set search_path=pg_catalog,game_private as $$
  select coalesce(r.player_tenths_after,-coalesce(c.remainder,0)::smallint),
    coalesce(r.fee_carry_after,c.remainder,0::smallint)
  from (select p_user user_id) u
  left join game_private.diamond_spin_fee_carry c using(user_id)
  left join lateral (
    select player_tenths_after,fee_carry_after
    from game_private.diamond_spin_results
    where user_id=u.user_id and fraction_sequence is not null
    order by fraction_sequence desc limit 1
  ) r on true
$$;

create function game_private.diamond_spin_split_payout(p_gross bigint,p_player smallint,p_fee smallint)
returns table(credit bigint,burn bigint,player_tenths smallint,fee_tenths smallint,escrow_delta smallint)
language sql immutable strict set search_path=pg_catalog as $$
  with accrued as (
    select p_gross*9+p_player as player,p_gross+p_fee as fee
  ), whole as (
    select greatest(player/10,0) as credit,fee/10 as burn,player,fee from accrued
  )
  select credit,burn,(player-credit*10)::smallint,(fee-burn*10)::smallint,
    (p_gross-credit-burn)::smallint from whole
$$;

create function game_private.diamond_spin_require_exact_receipt()
returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if new.accounting_version<>2 then
    raise exception 'Diamond Spin requires an exact accounting receipt';
  end if;
  return new;
end
$$;
create trigger diamond_spin_exact_receipt before insert on game_private.diamond_spin_results
  for each row execute function game_private.diamond_spin_require_exact_receipt();

revoke all on function game_private.diamond_spin_fraction_position(uuid),
  game_private.diamond_spin_split_payout(bigint,smallint,smallint),game_private.diamond_spin_require_exact_receipt()
  from public,anon,authenticated,service_role;

create or replace function game_private.diamond_spin_result(p_result game_private.diamond_spin_results)
returns jsonb language sql stable set search_path = pg_catalog, game_private as $$
  select jsonb_build_object('id',p_result.id,'requestId',p_result.request_id,'kind',p_result.kind,
    'wager',p_result.wager::text,'grid',p_result.grid,'matches',p_result.matches,'category',p_result.category,
    'gross',p_result.gross::text,'credit',p_result.player_credit::text,'fee',p_result.fee::text,
    'fractional',case when p_result.fraction_sequence is not null then jsonb_build_object(
      'feeTenths',p_result.gross::text,'netTenths',(p_result.gross*9)::text,
      'playerPendingTenths',greatest(p_result.player_tenths_after,0),
      'feePendingTenths',p_result.fee_carry_after,'legacyAdvanceTenths',greatest(-p_result.player_tenths_after,0)
    ) end,
    'createdAt',p_result.created_at,'gold',(select jsonb_build_object(
      'state',case when granted_at is null then 'pending' else 'active' end,'expiresAt',expires_at)
      from game_private.diamond_spin_gold_rewards where spin_id = p_result.id))
$$;

create or replace function public.diamond_spin_play(
  p_user uuid, p_request uuid, p_wager bigint, p_entitlement uuid, p_enabled boolean
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, game_private as $$
declare
  existing game_private.diamond_spin_results%rowtype;
  token game_private.diamond_spin_entitlements%rowtype;
  result game_private.diamond_spin_results%rowtype;
  funding game_private.stake_fundings%rowtype;
  settings game_private.diamond_spin_settings%rowtype;
  spin_id uuid := gen_random_uuid();
  kind text := 'paid';
  wager bigint;
  risk bigint;
  grid smallint[];
  matches smallint[];
  gross bigint;
  credited bigint;
  fee bigint;
  pnl bigint;
  carry_before smallint := 0;
  carry_after smallint := 0;
  player_before smallint;
  player_after smallint;
  escrow_delta smallint := 0;
  fraction_sequence bigint;
  wallet_burn_before bigint;
  wallet_after bigint;
  wallet_burn_after bigint;
  created timestamptz;
  balance bigint;
  max_profit bigint;
  general_max_profit bigint;
begin
  if p_user is null or p_request is null then raise exception 'Invalid Diamond Spin request'; end if;
  perform 1 from game_private.stake_pools where id = 'general' for update;
  select * into existing from game_private.diamond_spin_results where user_id = p_user and request_id = p_request;
  if found then
    if existing.entitlement_id is distinct from p_entitlement or
      (p_entitlement is null and existing.wager is distinct from p_wager) or
      (p_entitlement is not null and p_wager is not null) then raise exception 'Idempotency key conflict'; end if;
    return game_private.diamond_spin_result(existing);
  end if;
  if p_enabled is distinct from true or not game_private.diamond_spin_active() then
    raise exception 'Diamond Spin is paused';
  end if;
  perform game_private.stake_entry_guard(p_user);
  if not exists(select 1 from game_private.diamond_spin_terms where user_id = p_user) then
    raise exception 'Diamond Spin terms required';
  end if;
  if exists(select 1 from game_private.diamond_spin_results
    where user_id = p_user and created_at > clock_timestamp() - interval '1 second')
    then raise exception 'Please wait before your next spin'; end if;
  if p_entitlement is null then
    if p_wager is null or p_wager < 10 or p_wager > 1000000000000 or p_wager % 10 <> 0 then
      raise exception 'Invalid Diamond Spin wager';
    end if;
    wager := p_wager;
    risk := 4 * wager - (wager - wager / 10);
  else
    if p_wager is not null then raise exception 'Invalid Diamond Spin request'; end if;
    select * into token from game_private.diamond_spin_entitlements
      where id = p_entitlement and user_id = p_user for update;
    if not found or token.redeemed_at is not null then raise exception 'Spin entitlement unavailable'; end if;
    kind := token.kind;
    wager := token.denomination;
    risk := 4 * wager;
    select player_tenths,fee_tenths into strict player_before,carry_before
      from game_private.diamond_spin_fraction_position(p_user);
  end if;

  -- Complementary spin entitlements are gated and separately admitted when redeemed.
  -- This reservation covers the entire possible loss of this transaction.
  funding := game_private.stake_reserve('diamond_spin',spin_id,risk,null,null);
  perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user::text,0));
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select available_diamonds,burned_diamonds into balance,wallet_burn_before from public.diamond_wallets where user_id = p_user for update;
  if balance is null then raise exception 'Diamond wallet unavailable'; end if;
  if kind = 'paid' and balance < wager then raise exception 'Insufficient available diamonds'; end if;
  if balance::numeric + (case when kind='paid' then 3*wager else 36*wager/10 end) > 9223372036854775807
    or wallet_burn_before::numeric + (case when kind='paid' then wager/10 else 4*wager/10 end) > 9223372036854775807
    then raise exception 'Diamond wallet limit reached'; end if;
  if kind='paid' then
    max_profit := wager - wager / 10;
    general_max_profit := game_private.stake_funding_split(max_profit,funding.general_contribution,funding.independent_contribution);
    if exists(select 1 from game_private.stake_pools where
      (id='general' and equity::numeric + general_max_profit > 9223372036854775807) or
      (id='diamond_spin' and equity::numeric + max_profit - general_max_profit > 9223372036854775807))
      then raise exception 'Not Enough Liquidity'; end if;
  end if;
  select * into strict settings from game_private.diamond_spin_settings where id;
  grid := game_private.diamond_spin_grid(settings.model_version);
  matches := game_private.diamond_spin_matches(grid);
  gross := case matches[1] when 3 then wager * 3 / 2 when 4 then wager * 2 when 5 then wager * 4 else 0 end;
  created := clock_timestamp();

  if kind='paid' then
    fee := wager/10;
    credited := gross;
    pnl := wager-fee-gross;
  else
    select p.credit,p.burn,p.player_tenths,p.fee_tenths,p.escrow_delta
      into strict credited,fee,player_after,carry_after,escrow_delta
      from game_private.diamond_spin_split_payout(gross,player_before,carry_before) p;
    fraction_sequence := nextval('game_private.diamond_spin_fraction_sequence');
    pnl := -gross;
    update game_private.diamond_spin_entitlements set redeemed_at=created where id=p_entitlement;
  end if;

  update public.diamond_wallets
    set available_diamonds=available_diamonds-(case when kind='paid' then wager else 0 end)+credited,
      burned_diamonds=burned_diamonds+fee,updated_at=created where user_id=p_user
    returning available_diamonds,burned_diamonds into strict wallet_after,wallet_burn_after;
  insert into game_private.diamond_spin_results (
    id,request_id,user_id,entitlement_id,wager,kind,model_version,grid,gross,player_credit,fee,pnl,
    fee_carry_before,fee_carry_after,created_at,accounting_version,fraction_sequence,player_tenths_before,player_tenths_after
  ) values (
    spin_id,p_request,p_user,p_entitlement,wager,kind,settings.model_version,grid,gross,credited,fee,pnl,
    carry_before,carry_after,created,2,fraction_sequence,player_before,player_after
  ) returning * into result;
  funding := game_private.stake_settle('diamond_spin',spin_id,pnl);
  insert into game_private.diamond_spin_ledger(
    spin_id,wallet_delta,burned,general_pnl,independent_pnl,escrow_delta,
    wallet_before,wallet_after,wallet_burn_before,wallet_burn_after
  ) values (
    spin_id,credited-(case when kind='paid' then wager else 0 end),fee,funding.general_pnl,
    funding.independent_pnl,escrow_delta,balance,wallet_after,wallet_burn_before,wallet_burn_after
  );
  if matches[2] = 5 then
    insert into game_private.diamond_spin_entitlements(user_id,kind,denomination,source,source_id,ordinal)
      values (p_user,'free',wager,'moon',spin_id,1);
  end if;
  if matches[3] = 5 then
    insert into game_private.diamond_spin_crown_rewards (spin_id,user_id,utc_day)
      values (spin_id,p_user,(created at time zone 'UTC')::date);
  end if;
  if matches[4] = 5 then
    insert into game_private.diamond_spin_entitlements(user_id,kind,denomination,source,source_id,ordinal)
      values (p_user,'respin',wager,'boost',spin_id,1), (p_user,'respin',wager,'boost',spin_id,2);
  end if;
  if matches[5] = 5 then
    insert into game_private.diamond_spin_gold_rewards (spin_id,user_id) values (spin_id,p_user);
    perform game_private.diamond_spin_grant_gold(p_user,spin_id);
  end if;
  return game_private.diamond_spin_result(result);
end
$$;

create or replace function public.diamond_spin_snapshot(p_user uuid,p_request uuid default null)
returns jsonb language sql stable security definer set search_path = pg_catalog, public, game_private as $$
  select jsonb_build_object(
    'state',case when game_private.diamond_spin_active() then 'active' else s.state end,
    'launchAt',s.launch_at, 'termsAccepted',exists(select 1 from game_private.diamond_spin_terms where user_id = p_user),
    'balance',coalesce((select available_diamonds::text from public.diamond_wallets where user_id = p_user),'0'),
    'liquidity',(p.equity::numeric + game_private.stake_general_allocation('diamond_spin'))::text,
    'wagered',(select coalesce(sum(wager),0)::text from game_private.diamond_spin_results where kind = 'paid'),
    'burned',(select coalesce(sum(burned),0)::text from game_private.diamond_spin_ledger),
    'pendingPlayerTenths',greatest(fraction.player_tenths,0),
    'freeSpins',(select count(*) from game_private.diamond_spin_entitlements
      where user_id = p_user and redeemed_at is null and kind = 'free'),
    'respins',(select count(*) from game_private.diamond_spin_entitlements
      where user_id = p_user and redeemed_at is null and kind = 'respin'),
    'entitlements',coalesce((select jsonb_agg(to_jsonb(t) order by t.created_at,t.id) from (
      select id,kind,denomination::text,source,created_at from game_private.diamond_spin_entitlements
      where user_id = p_user and redeemed_at is null order by created_at,id limit 50
    ) t),'[]'::jsonb),
    'pendingGold',coalesce((select jsonb_agg(spin_id) from game_private.diamond_spin_gold_rewards
      where user_id = p_user and granted_at is null),'[]'::jsonb),
    'result',(select game_private.diamond_spin_result(r) from game_private.diamond_spin_results r
      where user_id = p_user and (p_request is null or request_id = p_request)
      order by created_at desc,id desc limit 1)
  ) from game_private.diamond_spin_settings s cross join game_private.stake_pools p
    cross join lateral game_private.diamond_spin_fraction_position(p_user) fraction
    where s.id and p.id = 'diamond_spin'
$$;

create or replace function public.get_public_roadmap_supply()
returns jsonb language sql stable security definer
set search_path = ''
set statement_timeout = '8s'
as $$
 with minted_burned as (
   select public.get_public_diamond_totals() data
 ), wallets as (
   select coalesce(sum(available_diamonds::numeric),0) available,
     coalesce(sum(reserved_diamonds::numeric),0) reserved
   from public.diamond_wallets
 ), obligations as (
   select
     coalesce((select sum(amount::numeric) from public.prediction_allocations where claimed_at is null),0) prediction,
     coalesce((select sum(diamonds::numeric) from public.referral_reward_ledger where event_type='REFERRAL_COMMISSION' and claimed_at is null),0) referral
 ), reservation_ledger as (
   select user_id, sum(reserved_delta::numeric) amount from (
     select user_id,reserved_delta from public.withdrawal_wallet_ledger
     union all select user_id,reserved_delta from public.prediction_wallet_ledger
     union all select user_id,reserved_delta from public.diamond_flip_ledger
     union all select user_id,reserved_delta from public.community_transfers
   ) l group by user_id
 ), reservation_check as (
   select not exists (
     select 1 from public.diamond_wallets w full join reservation_ledger l using(user_id)
     where coalesce(w.reserved_diamonds,0)::numeric <> coalesce(l.amount,0)
   ) ok
 ), pool as (
   select p.equity::numeric equity,p.claimable::numeric claimable,p.withdrawals::numeric withdrawals,
     game_private.diamond_flip_reconciled_deep() and game_private.diamond_flip_reconciled() ok
   from public.diamond_flip_pool p where p.id=1
 ), stake as (
   select coalesce(sum(equity::numeric+protected+pending),0) locked,game_private.stake_reconciled() ok
   from game_private.stake_pools
 ), amounts as (
   select (m.data->>'totalDiamondsMinted')::numeric minted,
     (m.data->>'totalDiamondsBurned')::numeric burned,
     w.available,
     w.reserved + o.prediction + o.referral + p.equity + p.claimable + p.withdrawals + s.locked
       + coalesce((select sum(escrow_delta) from game_private.diamond_spin_ledger),0) locked,
     coalesce(p.ok,false) and s.ok and r.ok accounts_ok
   from minted_burned m cross join wallets w cross join obligations o
   cross join reservation_check r cross join stake s left join pool p on true
 ), checked as (
   select *, minted-burned total,
     accounts_ok and minted>=0 and burned>=0 and available>=0 and locked>=0
       and minted-burned=available+locked reconciled
   from amounts
 )
 select jsonb_build_object(
   'status',case when reconciled then 'verified' else 'unreconciled' end,
   'dataTimestamp',statement_timestamp(),
   'lifetimeMinted',case when reconciled then minted::text end,
   'totalSupply',case when reconciled then total::text end,
   'circulatingSupply',case when reconciled then available::text end,
   'totalBurned',case when reconciled then burned::text end,
   'stakedLocked',case when reconciled then locked::text end
 ) from checked;
$$;

-- Read-only audit. The caller can narrow the scan to the affected account.
create function public.diamond_spin_financial_audit(p_user uuid default null)
returns jsonb language sql stable security definer
set search_path=pg_catalog,public,game_private set statement_timeout='30s' as $$
  with scoped as (
    select * from game_private.diamond_spin_results where p_user is null or user_id=p_user
  ), old_totals as (
    select user_id,sum(gross::numeric-fee::numeric*10) fee_balance,
      sum(gross::numeric*9-player_credit::numeric*10) player_balance
    from scoped where accounting_version=1 and kind<>'paid' group by user_id
  ), legacy as (
    select coalesce(o.user_id,c.user_id) user_id,coalesce(c.remainder,0) opening_fee,
      coalesce(o.fee_balance,0)=coalesce(c.remainder,0)
        and coalesce(o.player_balance,0)=-coalesce(c.remainder,0) ok
    from old_totals o full join (
      select * from game_private.diamond_spin_fee_carry where p_user is null or user_id=p_user
    ) c using(user_id)
  ), chain as (
    select s.id,s.user_id,
      lag(s.player_tenths_after,1,-coalesce(l.opening_fee,0)::smallint) over chronological= s.player_tenths_before
      and lag(s.fee_carry_after,1,coalesce(l.opening_fee,0)::smallint) over chronological= s.fee_carry_before ok
    from scoped s left join legacy l using(user_id)
    where s.fraction_sequence is not null
    window chronological as (partition by s.user_id order by s.fraction_sequence)
  ), inspected as (
    select s.id,s.user_id,s.kind,s.gross,s.wager,s.player_credit,s.fee,s.pnl,
      l.wallet_delta,l.burned,l.escrow_delta,
      array_remove(array[
        case when l.spin_id is null or l.wallet_delta<>s.player_credit-(case when s.kind='paid' then s.wager else 0 end)
          or l.burned<>s.fee or (s.accounting_version=2 and (l.wallet_before is null or l.wallet_burn_before is null))
          then 'wallet_or_burn_receipt' end,
        case when l.escrow_delta<>coalesce(
            (s.player_tenths_after+s.fee_carry_after-s.player_tenths_before-s.fee_carry_before)/10,0)
          or c.ok is false then 'fraction_or_escrow_continuity' end,
        case when s.kind<>'paid' and (e.id is null or e.user_id<>s.user_id or e.kind<>s.kind
          or e.denomination<>s.wager or e.redeemed_at is null) then 'entitlement_ownership_or_redemption' end,
        case when f.id is null or f.settled_at is null or f.general_pnl<>l.general_pnl
          or f.independent_pnl<>l.independent_pnl or f.general_pnl::numeric+f.independent_pnl<>s.pnl
          or f.general_risk::numeric+f.independent_risk<>ratio.risk
          or abs(f.general_pnl*ratio.denominator-s.pnl::numeric*f.general_contribution)*2>ratio.denominator
          or abs(f.general_risk*ratio.denominator-ratio.risk*f.general_contribution)*2>ratio.denominator
          or (f.general_risk::numeric+f.independent_risk)*2>ratio.denominator
          or sp.equity_delta is distinct from f.independent_pnl
          or sg.equity_delta is distinct from (case when f.general_pnl<>0 or f.general_risk<>0 then f.general_pnl end)
          then 'funding_or_pool_journal' end
      ],null) issues
    from scoped s
    left join game_private.diamond_spin_ledger l on l.spin_id=s.id
    left join game_private.diamond_spin_entitlements e on e.id=s.entitlement_id
    left join game_private.stake_fundings f on f.game_id='diamond_spin' and f.id=s.id
    cross join lateral (select f.general_contribution::numeric+f.independent_contribution denominator,
      (case when s.kind='paid' then 3*s.wager+s.wager/10 else 4*s.wager end)::numeric risk) ratio
    left join game_private.stake_ledger sp on sp.game_id='diamond_spin' and sp.operation_id=s.id
      and sp.event='pnl' and sp.pool_id='diamond_spin'
    left join game_private.stake_ledger sg on sg.game_id='diamond_spin' and sg.operation_id=s.id
      and sg.event='pnl' and sg.pool_id='general'
    left join chain c on c.id=s.id
  ), anomalies as (
    select id,user_id,issues from inspected where cardinality(issues)>0
    union all select null,user_id,array['legacy_carry_mismatch'] from legacy where not ok
    union all
    select e.id,e.user_id,array['orphan_entitlement_redemption']
    from game_private.diamond_spin_entitlements e
    where e.redeemed_at is not null and (p_user is null or e.user_id=p_user)
      and not exists(select 1 from game_private.diamond_spin_results r where r.entitlement_id=e.id)
    union all
    select f.id,null,array['orphan_funding']
    from game_private.stake_fundings f
    where p_user is null and f.game_id='diamond_spin'
      and not exists(select 1 from scoped s where s.id=f.id)
  ), owners as (
    select user_id from legacy union select user_id from scoped where kind<>'paid'
  ), positions as (
    select coalesce(sum(greatest(f.player_tenths,0)),0) player_due,
      coalesce(sum(greatest(-f.player_tenths,0)),0) legacy_advance,
      coalesce(sum(f.fee_tenths),0) fee_due
    from owners o cross join lateral game_private.diamond_spin_fraction_position(o.user_id) f
  ), totals as (
    select count(*) settled,
      coalesce(sum(gross::numeric) filter(where kind<>'paid'),0) complimentary_gross,
      coalesce(sum(player_credit::numeric) filter(where kind<>'paid'),0) complimentary_credit,
      coalesce(sum(burned::numeric) filter(where kind<>'paid'),0) complimentary_burned,
      coalesce(sum(burned::numeric),0) burned,
      coalesce(sum(pnl::numeric),0) pnl,
      coalesce(sum(escrow_delta::numeric),0) escrow
    from inspected
  )
  select jsonb_build_object(
    'ok',not exists(select 1 from anomalies)
      and complimentary_gross=complimentary_burned*10+fee_due
      and complimentary_gross*9=complimentary_credit*10+player_due-legacy_advance
      and escrow*10=player_due+fee_due-legacy_advance
      and (p_user is not null or (
        game_private.stake_reconciled() and
        (public.get_public_diamond_totals()->>'diamondSpinDiamondsBurned')::numeric=burned
      )),
    'settlements',settled,'complimentaryGross',complimentary_gross::text,
    'exactComplimentaryFeeTenths',complimentary_gross::text,
    'exactComplimentaryNetTenths',(complimentary_gross*9)::text,
    'complimentaryWalletCredits',complimentary_credit::text,
    'complimentaryBurned',complimentary_burned::text,'completedSpinBurns',burned::text,
    'entitlementTenths',player_due::text,'deferredFeeTenths',fee_due::text,
    'legacyAdvanceTenths',legacy_advance::text,'escrowDiamonds',escrow::text,'poolPnl',pnl::text,
    'anomalyCount',(select count(*) from anomalies),
    'anomalies',(select coalesce(jsonb_agg(to_jsonb(a)),'[]'::jsonb) from
      (select * from anomalies order by id,user_id limit 100) a),
    'supplyStatus',case when p_user is null then public.get_public_roadmap_supply()->>'status' end
  ) from totals cross join positions
$$;

revoke all on function public.diamond_spin_financial_audit(uuid) from public,anon,authenticated,service_role;
grant execute on function public.diamond_spin_financial_audit(uuid) to service_role;

-- Abort rather than infer an opening balance from inconsistent history.
do $$
begin
  if not (public.diamond_spin_financial_audit()->>'ok')::boolean then
    raise exception 'Existing Diamond Spin history requires reconciliation before exact accounting cutover';
  end if;
end
$$;

notify pgrst, 'reload schema';
commit;
