begin;

-- Diamond Flip retains its original pool, positions, withdrawals, and ledger.
create table game_private.stake_pools (
  id text primary key,
  title text not null,
  equity bigint not null default 0 check (equity >= 0),
  shares numeric not null default 0 check (shares >= 0),
  exposure bigint not null default 0 check (exposure >= 0 and exposure <= equity / 2),
  protected bigint not null default 0 check (protected >= 0),
  pending bigint not null default 0 check (pending >= 0),
  check ((shares = 0) = (equity = 0))
);
insert into game_private.stake_pools (id, title)
values ('general', 'General Stake'), ('diamond_spin', 'Diamond Spin Stake');

create table game_private.stake_games (
  id text primary key,
  pool_id text unique references game_private.stake_pools(id),
  general_weight integer not null check (general_weight between 1 and 10000),
  general_enabled boolean not null default false,
  check (pool_id <> 'general')
);
insert into game_private.stake_games values
  ('diamond_flip', null, 1, false), ('diamond_spin', 'diamond_spin', 1, false);

create table game_private.stake_positions (
  pool_id text not null references game_private.stake_pools(id),
  user_id uuid not null references auth.users(id),
  shares numeric not null default 0 check (shares >= 0),
  principal numeric not null default 0 check (principal >= 0),
  realized numeric not null default 0,
  protected bigint not null default 0 check (protected >= 0),
  fee_remainder smallint not null default 0 check (fee_remainder between 0 and 9),
  auto_reinvest boolean not null default true,
  preference_revision bigint not null default 1 check (preference_revision > 0),
  primary key (pool_id, user_id)
);
create index stake_positions_manual on game_private.stake_positions(pool_id, user_id)
  where not auto_reinvest and shares > 0;
create index stake_positions_user on game_private.stake_positions(user_id, pool_id);

create table game_private.stake_unstakes (
  id uuid primary key,
  pool_id text not null,
  user_id uuid not null,
  amount bigint not null check (amount > 0),
  requested_at timestamptz not null,
  eligible_at timestamptz not null check (eligible_at = requested_at + interval '24 hours'),
  completed_at timestamptz check (completed_at >= eligible_at),
  foreign key (pool_id, user_id) references game_private.stake_positions(pool_id, user_id)
);
create index stake_unstakes_user on game_private.stake_unstakes(user_id, requested_at desc);

-- Each allocation and its eventual PNL use the same immutable contribution snapshot.
create table game_private.stake_fundings (
  game_id text not null references game_private.stake_games(id),
  id uuid not null,
  general_contribution bigint not null check (general_contribution >= 0),
  independent_contribution bigint not null check (independent_contribution >= 0),
  general_risk bigint not null check (general_risk >= 0),
  independent_risk bigint not null check (independent_risk >= 0),
  created_at timestamptz not null default clock_timestamp(),
  settled_at timestamptz,
  general_pnl bigint check (general_pnl >= -general_risk),
  independent_pnl bigint check (independent_pnl >= -independent_risk),
  primary key (game_id, id),
  check (general_contribution::numeric + independent_contribution > 0),
  check ((settled_at is null) = (general_pnl is null)),
  check ((settled_at is null) = (independent_pnl is null))
);
create index stake_fundings_open on game_private.stake_fundings(game_id) where settled_at is null;

create table game_private.stake_operations (
  user_id uuid not null references auth.users(id),
  id uuid not null,
  request jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);

create table game_private.stake_ledger (
  id bigint generated always as identity primary key,
  pool_id text not null references game_private.stake_pools(id),
  user_id uuid references auth.users(id),
  operation_id uuid not null,
  event text not null check (event in ('deposit','reserve_unstake','finalize_unstake','claim','pnl','protect')),
  wallet_delta bigint not null default 0,
  equity_delta bigint not null default 0,
  protected_delta bigint not null default 0,
  pending_delta bigint not null default 0,
  burned bigint not null default 0 check (burned >= 0),
  game_delta bigint not null default 0,
  game_id text,
  created_at timestamptz not null default clock_timestamp(),
  check (wallet_delta::numeric + equity_delta + protected_delta + pending_delta + burned + game_delta = 0),
  check ((event in ('pnl','protect')) = (game_id is not null)),
  foreign key (game_id, operation_id) references game_private.stake_fundings(game_id, id)
);
create unique index stake_ledger_operation on game_private.stake_ledger(user_id, operation_id)
  where game_id is null;
create unique index stake_pnl_operation on game_private.stake_ledger(game_id, operation_id, pool_id)
  where event = 'pnl';
create unique index stake_protected_operation on game_private.stake_ledger(game_id, operation_id, pool_id, user_id)
  where event = 'protect';
create index stake_ledger_history on game_private.stake_ledger(pool_id, id desc);
create index stake_ledger_user on game_private.stake_ledger(user_id, id desc);

-- Keep twice each open General commitment assigned to its originating game.
-- Allocate the remaining capital by weight. Rounding dust stays unallocated.
create function game_private.stake_general_allocation(p_game text)
returns bigint language sql stable set search_path = pg_catalog, game_private as $$
  select coalesce((
    select (
      coalesce((select sum(general_risk) * 2 from game_private.stake_fundings
        where game_id = g.id and settled_at is null), 0)
      + case when g.general_enabled then div((p.equity::numeric - p.exposure::numeric * 2) * g.general_weight,
          (select sum(general_weight) from game_private.stake_games where general_enabled)) else 0 end
    )::bigint
    from game_private.stake_pools p cross join game_private.stake_games g
    where p.id = 'general' and g.id = p_game
  ), 0)
$$;

create function game_private.stake_funding_split(p_amount bigint, p_general bigint, p_independent bigint)
returns bigint language sql immutable strict set search_path = pg_catalog as $$
  -- Round the Game Share only once. The Independent Share is the remaining amount.
  select (sign(p_amount::numeric) * div(abs(p_amount::numeric) * p_general * 2 + p_general::numeric + p_independent,
    (p_general::numeric + p_independent) * 2))::bigint
$$;

create function game_private.stake_reserve(
  p_game text, p_id uuid, p_risk bigint, p_independent bigint, p_independent_exposure bigint
) returns game_private.stake_fundings language plpgsql
set search_path = pg_catalog, game_private as $$
declare
  general_pool game_private.stake_pools%rowtype;
  independent_pool game_private.stake_pools%rowtype;
  g game_private.stake_games%rowtype;
  funding game_private.stake_fundings%rowtype;
  general_contribution bigint;
  general_risk bigint;
  independent_risk bigint;
  game_general_exposure numeric;
begin
  if p_id is null or p_risk is null or p_risk <= 0 then raise exception 'Invalid risk'; end if;
  select * into strict general_pool from game_private.stake_pools where id = 'general' for update;
  select * into strict g from game_private.stake_games where id = p_game;
  if g.pool_id is not null then
    select * into strict independent_pool from game_private.stake_pools where id = g.pool_id for update;
    p_independent := independent_pool.equity;
    p_independent_exposure := independent_pool.exposure;
  end if;
  general_contribution := game_private.stake_general_allocation(p_game);
  select coalesce(sum(f.general_risk), 0) into game_general_exposure
    from game_private.stake_fundings f where game_id = p_game and settled_at is null;
  if p_independent is null or p_independent_exposure is null or
    ((p_risk::numeric + game_general_exposure + p_independent_exposure) * 2 >
      general_contribution::numeric + p_independent)
  then raise exception 'Not Enough Liquidity'; end if;

  general_risk := game_private.stake_funding_split(p_risk, general_contribution, p_independent);
  independent_risk := p_risk - general_risk;
  if (general_pool.exposure::numeric + general_risk) * 2 > general_pool.equity
    or (game_general_exposure + general_risk) * 2 > general_contribution
    or (p_independent_exposure::numeric + independent_risk) * 2 > p_independent
  then raise exception 'Not Enough Liquidity'; end if;
  insert into game_private.stake_fundings (
    game_id, id, general_contribution, independent_contribution, general_risk, independent_risk
  ) values (p_game, p_id, general_contribution, p_independent, general_risk, independent_risk)
  returning * into funding;

  update game_private.stake_pools set exposure = exposure + general_risk where id = 'general';
  update game_private.stake_pools set exposure = exposure + independent_risk where id = g.pool_id;
  return funding;
end
$$;

create function game_private.stake_apply_pool_pnl(
  p_pool text, p_game text, p_id uuid, p_risk bigint, p_pnl bigint
) returns void language plpgsql set search_path = pg_catalog, game_private as $$
declare
  pool game_private.stake_pools%rowtype;
  position game_private.stake_positions%rowtype;
  post_pnl_equity bigint;
  profit bigint;
  redeemed_shares numeric;
begin
  select * into strict pool from game_private.stake_pools where id = p_pool for update;
  post_pnl_equity := pool.equity + p_pnl;
  update game_private.stake_pools set equity = post_pnl_equity, exposure = exposure - p_risk
    where id = p_pool;
  insert into game_private.stake_ledger(pool_id, operation_id, event, equity_delta, game_delta, game_id)
    values(p_pool, p_id, 'pnl', p_pnl, -p_pnl, p_game);
  if p_pnl <= 0 then return; end if;

  for position in select * from game_private.stake_positions
    where pool_id = p_pool and not auto_reinvest and shares > 0 order by user_id for update
  loop
    profit := div(p_pnl::numeric * position.shares, pool.shares)::bigint;
    if profit = 0 then continue; end if;
    redeemed_shares := (div(profit::numeric * pool.shares * 1e30, post_pnl_equity)
      + case when mod(profit::numeric * pool.shares * 1e30, post_pnl_equity) = 0 then 0 else 1 end) * 1e-30;
    update game_private.stake_positions
      set shares = shares - redeemed_shares, protected = protected + profit, realized = realized + profit
      where pool_id = p_pool and user_id = position.user_id;
    update game_private.stake_pools
      set equity = equity - profit, shares = shares - redeemed_shares, protected = protected + profit
      where id = p_pool;
    insert into game_private.stake_ledger(pool_id,user_id,operation_id,event,equity_delta,protected_delta,game_id)
      values(p_pool,position.user_id,p_id,'protect',-profit,profit,p_game);
  end loop;
end
$$;

create function game_private.stake_settle(p_game text, p_id uuid, p_pnl bigint)
returns game_private.stake_fundings language plpgsql
set search_path = pg_catalog, game_private as $$
<<settlement>>
declare
  funding game_private.stake_fundings%rowtype;
  independent_pool text;
  general_pnl bigint;
begin
  perform 1 from game_private.stake_pools where id = 'general' for update;
  select * into strict funding from game_private.stake_fundings where game_id = p_game and id = p_id for update;
  if funding.settled_at is not null then
    if funding.general_pnl::numeric + funding.independent_pnl <> p_pnl then
      raise exception 'Funding settlement conflict';
    end if;
    return funding;
  end if;
  select pool_id into independent_pool from game_private.stake_games where id = p_game;
  general_pnl := game_private.stake_funding_split(p_pnl, funding.general_contribution, funding.independent_contribution);
  update game_private.stake_fundings
    set settled_at = clock_timestamp(), general_pnl = settlement.general_pnl, independent_pnl = p_pnl - settlement.general_pnl
    where game_id = p_game and id = p_id returning * into funding;
  if funding.general_risk <> 0 or funding.general_pnl <> 0 then
    perform game_private.stake_apply_pool_pnl('general', p_game, p_id, funding.general_risk, funding.general_pnl);
  end if;
  if independent_pool is not null then
    perform game_private.stake_apply_pool_pnl(independent_pool, p_game, p_id, funding.independent_risk, funding.independent_pnl);
  end if;
  return funding;
end
$$;

create function game_private.stake_entry_guard(p_user uuid)
returns void language plpgsql set search_path = pg_catalog, public as $$
begin
  if p_user is null or not exists (select 1 from auth.users where id = p_user)
    or public.admin_user_is_restricted(p_user) then raise exception 'Account restricted'; end if;
  if coalesce((select (setting_value ->> 'enabled')::boolean
    from public.admin_platform_settings where setting_key = 'maintenance'), true)
    then raise exception 'Maintenance enabled'; end if;
end
$$;

create function public.stake_manage(
  p_user uuid, p_key uuid, p_pool text, p_action text, p_allow_deposit boolean,
  p_amount bigint default 0, p_auto boolean default true, p_revision bigint default null,
  p_unstake uuid default null
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, game_private as $$
<<operation>>
declare
  pool game_private.stake_pools%rowtype;
  position game_private.stake_positions%rowtype;
  pending_unstake game_private.stake_unstakes%rowtype;
  existing game_private.stake_operations%rowtype;
  request jsonb;
  result jsonb;
  balance bigint;
  amount bigint;
  shares numeric;
  principal numeric;
  fee bigint := 0;
  fee_remainder integer;
  requested timestamptz;
begin
  if p_user is null or p_key is null or p_pool is null or p_action is null or p_amount is null
    or p_auto is null or p_action not in ('deposit','withdraw','finalize','claim','mode')
    then raise exception 'Invalid Stake request'; end if;
  perform 1 from game_private.stake_pools where id = 'general' for update;
  select * into strict pool from game_private.stake_pools where id = p_pool for update;
  request := jsonb_build_object('pool',p_pool,'action',p_action,'amount',p_amount::text,
    'auto',p_auto,'revision',p_revision,'unstake',p_unstake);
  select * into existing from game_private.stake_operations where user_id = p_user and id = p_key;
  if found then
    if existing.request <> request then raise exception 'Idempotency key conflict'; end if;
    return existing.result;
  end if;

  if p_action = 'deposit' then
    if p_allow_deposit is distinct from true then raise exception 'Stake deposits are paused'; end if;
    perform game_private.stake_entry_guard(p_user);
    if p_amount < 1 or p_amount > 1000000000000 then raise exception 'Invalid stake amount'; end if;
    insert into game_private.stake_positions (pool_id,user_id,auto_reinvest)
      values(p_pool,p_user,p_auto) on conflict do nothing;
  end if;
  select * into position from game_private.stake_positions where pool_id = p_pool and user_id = p_user for update;
  if not found then raise exception 'No Stake position'; end if;
  if pool.exposure > 0 and p_action in ('deposit','withdraw','mode') then
    raise exception 'Outstanding games must settle before this change';
  end if;

  if p_action = 'deposit' then
    select available_diamonds into balance from public.diamond_wallets where user_id = p_user for update;
    if balance is null or balance < p_amount then raise exception 'Insufficient available diamonds'; end if;
    shares := case when pool.shares = 0 then p_amount else div(p_amount::numeric * pool.shares * 1e30, pool.equity) * 1e-30 end;
    if shares <= 0 then raise exception 'Invalid stake amount'; end if;
    update public.diamond_wallets set available_diamonds = available_diamonds - p_amount, updated_at = now()
      where user_id = p_user;
    update game_private.stake_pools set equity = equity + p_amount, shares = stake_pools.shares + operation.shares
      where id = p_pool;
    update game_private.stake_positions set shares = stake_positions.shares + operation.shares,
      principal = stake_positions.principal + p_amount where pool_id = p_pool and user_id = p_user;
    insert into game_private.stake_ledger(pool_id,user_id,operation_id,event,wallet_delta,equity_delta)
      values(p_pool,p_user,p_key,'deposit',-p_amount,p_amount);
    result := jsonb_build_object('amount', p_amount::text);
  elsif p_action = 'mode' then
    if p_revision is distinct from position.preference_revision then raise exception 'Stake preference changed'; end if;
    update game_private.stake_positions set auto_reinvest = p_auto,
      preference_revision = preference_revision + case when auto_reinvest <> p_auto then 1 else 0 end
      where pool_id = p_pool and user_id = p_user;
    result := jsonb_build_object('autoReinvest', p_auto);
  elsif p_action = 'withdraw' then
    if pool.shares = 0 or position.shares = 0 or p_amount <= 0
      or p_amount > div(position.shares * pool.equity, pool.shares)
      then raise exception 'Unstake exceeds position value'; end if;
    shares := case when p_amount = div(position.shares * pool.equity, pool.shares) then position.shares
      else (div(p_amount::numeric * pool.shares * 1e30, pool.equity)
        + case when mod(p_amount::numeric * pool.shares * 1e30, pool.equity) = 0 then 0 else 1 end) * 1e-30 end;
    if shares > position.shares or (shares = pool.shares and p_amount <> pool.equity)
      then raise exception 'Unstake exceeds position value'; end if;
    principal := case when shares = position.shares then position.principal
      else div(position.principal * shares * 1e30, position.shares) * 1e-30 end;
    requested := clock_timestamp();
    insert into game_private.stake_unstakes(id,pool_id,user_id,amount,requested_at,eligible_at)
      values(p_key,p_pool,p_user,p_amount,requested,requested + interval '24 hours');
    update game_private.stake_positions set shares = stake_positions.shares - operation.shares,
      principal = stake_positions.principal - operation.principal,
      realized = realized + p_amount - operation.principal where pool_id = p_pool and user_id = p_user;
    update game_private.stake_pools set equity = equity - p_amount, pending = pending + p_amount,
      shares = stake_pools.shares - operation.shares where id = p_pool;
    insert into game_private.stake_ledger(pool_id,user_id,operation_id,event,equity_delta,pending_delta)
      values(p_pool,p_user,p_key,'reserve_unstake',-p_amount,p_amount);
    result := jsonb_build_object('id',p_key,'amount',p_amount::text,'eligibleAt',requested + interval '24 hours');
  elsif p_action = 'finalize' then
    select * into pending_unstake from game_private.stake_unstakes
      where id = p_unstake and pool_id = p_pool and user_id = p_user for update;
    if not found then raise exception 'Unstake request unavailable'; end if;
    if pending_unstake.eligible_at > clock_timestamp() then raise exception '24-hour unstake cooldown active'; end if;
    if pending_unstake.completed_at is null then
      amount := pending_unstake.amount;
      update public.diamond_wallets set available_diamonds = available_diamonds + amount, updated_at = now()
        where user_id = p_user;
      if not found then raise exception 'Diamond wallet unavailable'; end if;
      update game_private.stake_pools set pending = pending - amount where id = p_pool;
      update game_private.stake_unstakes set completed_at = clock_timestamp() where id = p_unstake;
      insert into game_private.stake_ledger(pool_id,user_id,operation_id,event,wallet_delta,pending_delta)
        values(p_pool,p_user,p_key,'finalize_unstake',amount,-amount);
    end if;
    result := jsonb_build_object('id',p_unstake,'amount',pending_unstake.amount::text,'completed',true);
  else
    -- Quote the exact gross and fee so an accrued profit cannot change the confirmation.
    if position.protected = 0 or p_amount <> position.protected
      or p_revision is distinct from position.fee_remainder::bigint then raise exception 'Stake claim changed'; end if;
    fee := div(p_amount::numeric + position.fee_remainder,10)::bigint;
    fee_remainder := mod(p_amount::numeric + position.fee_remainder,10)::integer;
    update public.diamond_wallets set available_diamonds = available_diamonds + p_amount - fee,
      burned_diamonds = burned_diamonds + fee, updated_at = now() where user_id = p_user;
    if not found then raise exception 'Diamond wallet unavailable'; end if;
    update game_private.stake_positions set protected = 0, fee_remainder = operation.fee_remainder
      where pool_id = p_pool and user_id = p_user;
    update game_private.stake_pools set protected = protected - p_amount where id = p_pool;
    insert into game_private.stake_ledger(pool_id,user_id,operation_id,event,wallet_delta,protected_delta,burned)
      values(p_pool,p_user,p_key,'claim',p_amount-fee,-p_amount,fee);
    result := jsonb_build_object('gross',p_amount::text,'fee',fee::text,'net',(p_amount-fee)::text);
  end if;
  insert into game_private.stake_operations(user_id,id,request,result) values(p_user,p_key,request,result);
  return result;
end
$$;

create function public.stake_snapshot(p_user uuid)
returns jsonb language sql stable security definer set search_path = pg_catalog, public, game_private as $$
  select jsonb_build_object(
    'balance', coalesce((select available_diamonds::text from public.diamond_wallets where user_id = p_user), '0'),
    'pools', coalesce((select jsonb_agg(jsonb_build_object(
      'id', p.id, 'title', p.title, 'liquidity', p.equity::text, 'exposure', p.exposure::text,
      'value', coalesce(div(q.shares * p.equity, nullif(p.shares,0))::text, '0'),
      'principal', coalesce(trim_scale(trunc(q.principal, 6))::text, '0'),
      'realized', coalesce(trim_scale(trunc(q.realized, 6))::text, '0'),
      'unrealized', coalesce(trim_scale(trunc(q.shares * p.equity / nullif(p.shares,0) - q.principal,6))::text, '0'),
      'protected', coalesce(q.protected::text, '0'), 'feeRemainder', coalesce(q.fee_remainder,0),
      'autoReinvest', coalesce(q.auto_reinvest,true), 'revision', q.preference_revision::text
    ) order by (p.id <> 'general'), p.title)
    from game_private.stake_pools p left join game_private.stake_positions q on q.pool_id = p.id and q.user_id = p_user), '[]'::jsonb),
    'unstakes', coalesce((select jsonb_agg(to_jsonb(row_data) order by row_data.requested_at desc)
      from (select id,pool_id,amount::text,requested_at,eligible_at,completed_at from game_private.stake_unstakes
        where user_id = p_user order by (completed_at is not null), requested_at desc limit 50) row_data), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(to_jsonb(row_data) order by row_data.id desc)
      from (select id,pool_id,event,equity_delta::text,wallet_delta::text,protected_delta::text,burned::text,created_at
        from game_private.stake_ledger where user_id = p_user order by id desc limit 50) row_data), '[]'::jsonb),
    'totals', (select jsonb_build_object(
      'realized',trim_scale(trunc(coalesce(sum(q.realized),0),6))::text,
      'unrealized',trim_scale(trunc(coalesce(sum(coalesce(q.shares*p.equity/nullif(p.shares,0),0)-q.principal),0),6))::text,
      'pending',(select coalesce(sum(amount),0)::text from game_private.stake_unstakes
        where user_id=p_user and completed_at is null))
      from game_private.stake_positions q join game_private.stake_pools p on p.id=q.pool_id
      where q.user_id=p_user),
    'poolHistory', coalesce((select jsonb_agg(to_jsonb(t) order by t.id desc) from (
      select id,pool_id,game_id,equity_delta::text,created_at from game_private.stake_ledger where event='pnl'
        order by id desc limit 50) t),'[]'::jsonb),
    'serverTime', statement_timestamp()
  )
$$;

revoke all on game_private.stake_pools, game_private.stake_games, game_private.stake_positions,
  game_private.stake_unstakes, game_private.stake_fundings, game_private.stake_operations,
  game_private.stake_ledger from public, anon, authenticated, service_role;
revoke all on function game_private.stake_general_allocation(text),
  game_private.stake_funding_split(bigint,bigint,bigint), game_private.stake_reserve(text,uuid,bigint,bigint,bigint),
  game_private.stake_apply_pool_pnl(text,text,uuid,bigint,bigint), game_private.stake_settle(text,uuid,bigint),
  game_private.stake_entry_guard(uuid), public.stake_manage(uuid,uuid,text,text,boolean,bigint,boolean,bigint,uuid),
  public.stake_snapshot(uuid) from public, anon, authenticated, service_role;
grant execute on function public.stake_manage(uuid,uuid,text,text,boolean,bigint,boolean,bigint,uuid),
  public.stake_snapshot(uuid) to service_role;
alter table game_private.stake_pools enable row level security;
alter table game_private.stake_games enable row level security;
alter table game_private.stake_positions enable row level security;
alter table game_private.stake_unstakes enable row level security;
alter table game_private.stake_fundings enable row level security;
alter table game_private.stake_operations enable row level security;
alter table game_private.stake_ledger enable row level security;

commit;
