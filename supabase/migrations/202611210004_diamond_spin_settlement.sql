begin;

create table game_private.diamond_spin_settings (
  id boolean primary key default true check (id),
  state text not null default 'paused' check (state in ('active','coming_soon','paused')),
  launch_at timestamptz,
  model_version integer not null references game_private.diamond_spin_reel_models(version),
  revision bigint not null default 1,
  check ((state = 'coming_soon') = (launch_at is not null))
);
insert into game_private.diamond_spin_settings(model_version) values (1);

create table game_private.diamond_spin_terms (
  user_id uuid primary key references auth.users(id),
  accepted_at timestamptz not null default clock_timestamp()
);

create table game_private.diamond_spin_results (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null,
  user_id uuid not null references auth.users(id),
  entitlement_id uuid,
  wager bigint not null check (wager > 0 and wager % 10 = 0),
  kind text not null check (kind in ('paid','free','respin')),
  model_version integer not null references game_private.diamond_spin_reel_models(version),
  grid smallint[] not null,
  matches smallint[] generated always as (game_private.diamond_spin_matches(grid)) stored,
  category text generated always as (game_private.diamond_spin_category(game_private.diamond_spin_matches(grid))) stored,
  gross bigint not null check (gross >= 0),
  player_credit bigint not null check (player_credit >= 0),
  fee bigint not null check (fee >= 0),
  pnl bigint not null,
  fee_carry_before smallint not null default 0 check (fee_carry_before between 0 and 9),
  fee_carry_after smallint not null default 0 check (fee_carry_after between 0 and 9),
  created_at timestamptz not null default clock_timestamp(),
  unique (user_id,request_id),
  unique (entitlement_id),
  check ((kind = 'paid') = (entitlement_id is null)),
  check (gross = case matches[1] when 3 then wager * 3 / 2 when 4 then wager * 2 when 5 then wager * 4 else 0 end),
  check (pnl = case when kind = 'paid' then wager - fee - gross else -gross end),
  check (kind <> 'paid' or (fee = wager / 10 and player_credit = gross and fee_carry_before = 0 and fee_carry_after = 0)),
  check (kind = 'paid' or (player_credit = gross - fee and gross::numeric + fee_carry_before = fee::numeric * 10 + fee_carry_after))
);
create index diamond_spin_results_user on game_private.diamond_spin_results(user_id,created_at desc,id desc);

create table game_private.diamond_spin_entitlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  kind text not null check (kind in ('free','respin')),
  denomination bigint not null check (denomination between 10 and 1000000000000 and denomination % 10 = 0),
  source text not null check (source in ('moon','boost','admin','promotion')),
  source_id uuid not null,
  ordinal integer not null check (ordinal > 0),
  created_at timestamptz not null default clock_timestamp(),
  redeemed_at timestamptz,
  unique (user_id,source,source_id,ordinal),
  check ((source = 'boost') = (kind = 'respin'))
);
create index diamond_spin_entitlements_open on game_private.diamond_spin_entitlements(user_id, created_at, id)
  where redeemed_at is null;
alter table game_private.diamond_spin_results add foreign key (entitlement_id) references game_private.diamond_spin_entitlements(id);

create table game_private.diamond_spin_fee_carry (
  user_id uuid primary key references auth.users(id),
  remainder smallint not null check (remainder between 0 and 9)
);

-- This ledger holds game-to-pool clearing entries. Stake's ledger records the matching pool credits.
create table game_private.diamond_spin_ledger (
  spin_id uuid primary key references game_private.diamond_spin_results(id),
  wallet_delta bigint not null,
  burned bigint not null check (burned >= 0),
  general_pnl bigint not null,
  independent_pnl bigint not null,
  check (wallet_delta::numeric + burned + general_pnl + independent_pnl = 0)
);

create table game_private.diamond_spin_crown_rewards (
  spin_id uuid primary key references game_private.diamond_spin_results(id),
  user_id uuid not null references auth.users(id),
  utc_day date not null,
  chats smallint not null default 5 check (chats = 5)
);
create index diamond_spin_crown_rewards_user on game_private.diamond_spin_crown_rewards(user_id,utc_day);

create table game_private.diamond_spin_gold_rewards (
  spin_id uuid primary key references game_private.diamond_spin_results(id),
  user_id uuid not null references auth.users(id),
  subscription_id uuid,
  previous_subscription jsonb,
  granted_at timestamptz,
  expires_at timestamptz,
  check ((granted_at is null) = (subscription_id is null)),
  check ((granted_at is null) = (expires_at is null)),
  check (expires_at is null or expires_at = granted_at + interval '720 hours')
);
create index diamond_spin_gold_rewards_user on game_private.diamond_spin_gold_rewards(user_id,spin_id);

create function game_private.diamond_spin_active()
returns boolean language sql stable set search_path = pg_catalog, game_private as $$
  select state = 'active' or (state = 'coming_soon' and launch_at <= statement_timestamp())
  from game_private.diamond_spin_settings where id
$$;

create function game_private.diamond_spin_grant_gold(p_user uuid, p_id uuid)
returns jsonb language plpgsql set search_path = pg_catalog, public, game_private
set timezone = 'UTC' as $$
<<gold_grant>>
declare
  reward game_private.diamond_spin_gold_rewards%rowtype;
  starter public.user_subscriptions%rowtype;
  started timestamptz;
  subscription_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into reward from game_private.diamond_spin_gold_rewards where spin_id = p_id and user_id = p_user for update;
  if not found then raise exception 'Gold reward unavailable'; end if;
  if reward.granted_at is not null then
    return jsonb_build_object('state','active','expiresAt',reward.expires_at);
  end if;
  started := clock_timestamp();
  select * into starter from public.user_subscriptions
    where user_id = p_user and plan_id = 'starter' and status = 'active'
      and activated_at <= started and expires_at > started for update;
  if found then
    update public.user_subscriptions set activated_at = started, expires_at = started + interval '720 hours',
      earned_diamonds = 0, updated_at = started where id = starter.id;
    subscription_id := starter.id;
  elsif (select count(*) from public.user_subscriptions where user_id = p_user and plan_id <> 'free'
      and status = 'active' and activated_at <= started and expires_at > started) < 3 then
    insert into public.user_subscriptions (user_id, plan_id, status, activated_at, expires_at)
      values (p_user, 'starter', 'active', started, started + interval '720 hours') returning id into subscription_id;
  else
    return jsonb_build_object('state','pending');
  end if;
  update game_private.diamond_spin_gold_rewards set subscription_id = gold_grant.subscription_id,
    previous_subscription = case when starter.id is not null then to_jsonb(starter) end,
    granted_at = started, expires_at = started + interval '720 hours' where spin_id = p_id;
  return jsonb_build_object('state','active','expiresAt',started + interval '720 hours');
end
$$;

create function public.diamond_spin_redeem_gold(p_user uuid,p_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, game_private as $$
begin
  perform game_private.stake_entry_guard(p_user);
  perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user::text,0));
  return game_private.diamond_spin_grant_gold(p_user,p_id);
end
$$;

create function game_private.diamond_spin_result(p_result game_private.diamond_spin_results)
returns jsonb language sql stable set search_path = pg_catalog, game_private as $$
  select jsonb_build_object('id',p_result.id,'requestId',p_result.request_id,'kind',p_result.kind,
    'wager',p_result.wager::text,'grid',p_result.grid,'matches',p_result.matches,'category',p_result.category,
    'gross',p_result.gross::text,'credit',p_result.player_credit::text,'fee',p_result.fee::text,
    'createdAt',p_result.created_at,'gold',(select jsonb_build_object(
      'state',case when granted_at is null then 'pending' else 'active' end,'expiresAt',expires_at)
      from game_private.diamond_spin_gold_rewards where spin_id = p_result.id))
$$;

create function public.diamond_spin_accept_terms(p_user uuid)
returns void language plpgsql security definer set search_path = pg_catalog, public, game_private as $$
begin
  perform game_private.stake_entry_guard(p_user);
  insert into game_private.diamond_spin_terms (user_id) values (p_user) on conflict do nothing;
end
$$;

create function public.diamond_spin_play(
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
      (p_entitlement is null and existing.wager is distinct from p_wager) then raise exception 'Idempotency key conflict'; end if;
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
    select remainder into carry_before from game_private.diamond_spin_fee_carry where user_id = p_user;
    carry_before := coalesce(carry_before,0);
  end if;

  -- Complementary spin entitlements are gated and separately admitted when redeemed.
  -- This reservation covers the entire possible loss of this transaction.
  funding := game_private.stake_reserve('diamond_spin',spin_id,risk,null,null);
  perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user::text,0));
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select available_diamonds into balance from public.diamond_wallets where user_id = p_user for update;
  if balance is null then raise exception 'Diamond wallet unavailable'; end if;
  if kind = 'paid' and balance < wager then raise exception 'Insufficient available diamonds'; end if;
  if balance::numeric + 4 * wager - (case when kind='paid' then wager else 0 end) > 9223372036854775807
    or (select burned_diamonds::numeric + wager from public.diamond_wallets where user_id=p_user) > 9223372036854775807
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

  if kind = 'paid' then
    fee := wager / 10;
    credited := gross;
    pnl := wager - fee - gross;
    update public.diamond_wallets set available_diamonds = available_diamonds - wager + credited,
      burned_diamonds = burned_diamonds + fee, updated_at = created where user_id = p_user;
  else
    fee := (gross + carry_before) / 10;
    carry_after := (gross + carry_before) % 10;
    credited := gross - fee;
    pnl := -gross;
    update public.diamond_wallets set available_diamonds = available_diamonds + credited,
      burned_diamonds = burned_diamonds + fee, updated_at = created where user_id = p_user;
    update game_private.diamond_spin_entitlements set redeemed_at = created where id = p_entitlement;
    if carry_after <> carry_before then
      insert into game_private.diamond_spin_fee_carry(user_id,remainder) values (p_user,carry_after)
        on conflict (user_id) do update set remainder = excluded.remainder;
    end if;
  end if;

  insert into game_private.diamond_spin_results (
    id,request_id,user_id,entitlement_id,wager,kind,model_version,grid,gross,player_credit,fee,pnl,
    fee_carry_before,fee_carry_after,created_at
  ) values (
    spin_id,p_request,p_user,p_entitlement,wager,kind,settings.model_version,grid,gross,credited,fee,pnl,
    carry_before,carry_after,created
  ) returning * into result;
  funding := game_private.stake_settle('diamond_spin',spin_id,pnl);
  insert into game_private.diamond_spin_ledger values
    (spin_id,credited - case when kind = 'paid' then wager else 0 end,fee,funding.general_pnl,funding.independent_pnl);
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

create function public.diamond_spin_snapshot(p_user uuid,p_request uuid default null)
returns jsonb language sql stable security definer set search_path = pg_catalog, public, game_private as $$
  select jsonb_build_object(
    'state',case when game_private.diamond_spin_active() then 'active' else s.state end,
    'launchAt',s.launch_at, 'termsAccepted',exists(select 1 from game_private.diamond_spin_terms where user_id = p_user),
    'balance',coalesce((select available_diamonds::text from public.diamond_wallets where user_id = p_user),'0'),
    'liquidity',(p.equity::numeric + game_private.stake_general_allocation('diamond_spin'))::text,
    'wagered',(select coalesce(sum(wager),0)::text from game_private.diamond_spin_results where kind = 'paid'),
    'burned',(select coalesce(sum(burned),0)::text from game_private.diamond_spin_ledger),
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
    where s.id and p.id = 'diamond_spin'
$$;

revoke all on game_private.diamond_spin_settings, game_private.diamond_spin_terms, game_private.diamond_spin_results,
  game_private.diamond_spin_entitlements, game_private.diamond_spin_fee_carry, game_private.diamond_spin_ledger,
  game_private.diamond_spin_crown_rewards, game_private.diamond_spin_gold_rewards
  from public, anon, authenticated, service_role;
revoke all on function game_private.diamond_spin_active(), game_private.diamond_spin_grant_gold(uuid,uuid),
  game_private.diamond_spin_result(game_private.diamond_spin_results),
  public.diamond_spin_accept_terms(uuid), public.diamond_spin_play(uuid,uuid,bigint,uuid,boolean),
  public.diamond_spin_snapshot(uuid,uuid), public.diamond_spin_redeem_gold(uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.diamond_spin_accept_terms(uuid), public.diamond_spin_play(uuid,uuid,bigint,uuid,boolean),
  public.diamond_spin_snapshot(uuid,uuid), public.diamond_spin_redeem_gold(uuid,uuid) to service_role;
alter table game_private.diamond_spin_settings enable row level security;
alter table game_private.diamond_spin_terms enable row level security;
alter table game_private.diamond_spin_results enable row level security;
alter table game_private.diamond_spin_entitlements enable row level security;
alter table game_private.diamond_spin_fee_carry enable row level security;
alter table game_private.diamond_spin_ledger enable row level security;
alter table game_private.diamond_spin_crown_rewards enable row level security;
alter table game_private.diamond_spin_gold_rewards enable row level security;

commit;
