begin;

-- Serialize the cutover against every current financial entry point.  All these
-- routines lock the general pool row, so the lock is also a barrier for calls
-- already in flight.
lock table game_private.stake_pools, game_private.stake_positions,
  game_private.stake_unstakes, game_private.stake_fundings, game_private.stake_ledger,
  game_private.stake_games, public.diamond_flip_pool, public.diamond_flip_positions,
  public.diamond_flip_withdrawals, public.diamond_flip_flips, public.diamond_flip_ledger
  in access exclusive mode;

create table game_private.stake_consolidation_runs (
  id smallint primary key check (id=1),
  completed_at timestamptz not null default clock_timestamp(),
  source_equity numeric not null,
  source_protected bigint not null,
  source_pending bigint not null,
  source_exposure bigint not null,
  ownership_value numeric not null,
  rounding_residual numeric not null,
  flip_ledger_equity bigint not null,
  flip_ledger_claimable bigint not null,
  flip_ledger_withdrawals bigint not null
);
create table game_private.stake_consolidation_accounts (
  run_id smallint not null references game_private.stake_consolidation_runs(id),
  user_id uuid not null references auth.users(id),
  source_pool text not null,
  source_shares numeric not null,
  source_equity bigint not null,
  source_total_shares numeric not null,
  source_value numeric not null,
  source_protected bigint not null,
  source_pending bigint not null,
  source_principal numeric not null,
  source_realized numeric not null,
  source_auto_reinvest boolean not null,
  source_fee_remainder bigint not null,
  primary key(run_id,user_id,source_pool)
);
alter table game_private.stake_consolidation_runs enable row level security;
alter table game_private.stake_consolidation_accounts enable row level security;
revoke all on game_private.stake_consolidation_runs,game_private.stake_consolidation_accounts
  from public,anon,authenticated,service_role;

alter table game_private.stake_positions alter column fee_remainder type bigint using fee_remainder::bigint*1000;
alter table game_private.stake_positions drop constraint stake_positions_fee_remainder_check;
alter table game_private.stake_positions add constraint stake_positions_fee_remainder_check
  check (fee_remainder between 0 and 999999999999999999);
alter table game_private.stake_ledger drop constraint stake_ledger_event_check;
alter table game_private.stake_ledger add constraint stake_ledger_event_check
  check (event in ('deposit','reserve_unstake','finalize_unstake','claim','pnl','protect','consolidate'));
-- This CHECK spans exposure and equity, so PostgreSQL's generated name varies
-- from the assumed stake_pools_exposure_check. Find the original constraint by
-- its columns and definition; fail closed if the source schema is ambiguous.
do $$
declare candidates text[];
begin
  select array_agg(conname order by conname) into candidates
  from pg_constraint
  where conrelid='game_private.stake_pools'::regclass and contype='c'
    and pg_get_constraintdef(oid) ilike '%exposure%'
    and pg_get_constraintdef(oid) ilike '%equity%'
    and pg_get_constraintdef(oid) not ilike '%id = ''general''%';
  if cardinality(candidates) is distinct from 1 then
    raise exception 'Expected one original Stake exposure/equity constraint, found %',coalesce(candidates,'{}');
  end if;
  execute format('alter table game_private.stake_pools drop constraint %I',candidates[1]);
end
$$;
alter table game_private.stake_pools add constraint stake_pools_exposure_check
  check (exposure>=0 and (id='general' or exposure<=equity/2));
do $$
declare candidates text[];
begin
  select array_agg(conname order by conname) into candidates
  from pg_constraint
  where conrelid='game_private.stake_fundings'::regclass and contype='c'
    and pg_get_constraintdef(oid) ilike '%general_pnl%'
    and pg_get_constraintdef(oid) ilike '%general_risk%';
  if cardinality(candidates) is distinct from 1 then
    raise exception 'Expected one original General PNL/risk constraint, found %',coalesce(candidates,'{}');
  end if;
  execute format('alter table game_private.stake_fundings drop constraint %I',candidates[1]);
end
$$;
alter table game_private.stake_fundings add constraint stake_fundings_general_pnl_check
  check (general_pnl is null or general_pnl >= -(general_risk::numeric+independent_risk));
do $$
declare candidates text[];
begin
  select array_agg(conname order by conname) into candidates
  from pg_constraint
  where conrelid='game_private.stake_fundings'::regclass and contype='c'
    and pg_get_constraintdef(oid) ilike '%independent_pnl%'
    and pg_get_constraintdef(oid) ilike '%independent_risk%';
  if cardinality(candidates) is distinct from 1 then
    raise exception 'Expected one original independent PNL/risk constraint, found %',coalesce(candidates,'{}');
  end if;
  execute format('alter table game_private.stake_fundings drop constraint %I',candidates[1]);
end
$$;
alter table game_private.stake_fundings add constraint stake_fundings_independent_pnl_check
  check (independent_pnl is null or independent_pnl=0 or independent_pnl >= -independent_risk);
alter table public.diamond_flip_withdrawals drop constraint diamond_flip_withdrawals_status_check;
alter table public.diamond_flip_withdrawals add constraint diamond_flip_withdrawals_status_check
  check (status in ('cooldown','completed','migrated'));

do $$
declare
  total_equity numeric;
  total_protected bigint;
  total_pending bigint;
  total_exposure bigint;
  owner_value numeric;
  flip_ledger_equity bigint;
  flip_ledger_claimable bigint;
  flip_ledger_withdrawals bigint;
  flip_pool public.diamond_flip_pool%rowtype;
begin
  if exists(select 1 from game_private.stake_consolidation_runs where id=1) then return; end if;
  if game_private.stake_reconciled() is distinct from true
     or game_private.diamond_flip_reconciled_deep() is distinct from true then
    raise exception 'Source Stake or Diamond Flip accounting does not reconcile; consolidation aborted';
  end if;
  select * into strict flip_pool from public.diamond_flip_pool where id=1;
  select coalesce(sum(equity),0),coalesce(sum(protected),0),coalesce(sum(pending),0),
    coalesce(sum(exposure),0)
    into total_equity,total_protected,total_pending,total_exposure from game_private.stake_pools;
  total_equity:=total_equity+flip_pool.equity;
  total_protected:=total_protected+flip_pool.claimable;
  total_pending:=total_pending+flip_pool.withdrawals;
  total_exposure:=total_exposure+coalesce((select sum(f.net_wager) from public.diamond_flip_flips f
    where f.status='accepted' and not exists(select 1 from game_private.stake_fundings x
      where x.game_id='diamond_flip' and x.id=f.id)),0);
  select coalesce(sum(equity_delta),0),coalesce(sum(claimable_delta),0),coalesce(sum(withdrawal_delta),0)
    into flip_ledger_equity,flip_ledger_claimable,flip_ledger_withdrawals from public.diamond_flip_ledger;

  -- The run row is the parent of every per-user snapshot. Calculate its
  -- ownership total directly from the reconciled source rows so the parent is
  -- both financially truthful and present before any child rows are inserted.
  select coalesce(sum(source_value),0) into owner_value from (
    select case when s.shares=0 then 0 else p.shares*s.equity/s.shares end source_value
    from game_private.stake_positions p join game_private.stake_pools s on s.id=p.pool_id
    where p.shares<>0 or p.protected<>0 or p.principal<>0 or p.realized<>0 or p.fee_remainder<>0
    union all
    select case when flip_pool.shares=0 then 0 else p.shares*flip_pool.equity/flip_pool.shares end
    from public.diamond_flip_positions p
    where p.shares<>0 or p.claimable<>0 or p.deposited<>0 or p.withdrawn<>0
      or p.claimed_net<>0 or p.fee_remainder<>0
  ) source_positions;
  if owner_value>total_equity then raise exception 'Converted ownership exceeds source equity'; end if;
  insert into game_private.stake_consolidation_runs(id,source_equity,source_protected,source_pending,
    source_exposure,ownership_value,rounding_residual,flip_ledger_equity,flip_ledger_claimable,flip_ledger_withdrawals)
  values(1,total_equity,total_protected,total_pending,total_exposure,owner_value,
    total_equity-owner_value,flip_ledger_equity,flip_ledger_claimable,flip_ledger_withdrawals);

  insert into game_private.stake_consolidation_accounts
  select 1,p.user_id,p.pool_id,p.shares,s.equity,s.shares,
    case when s.shares=0 then 0 else p.shares*s.equity/s.shares end,
    p.protected,0,p.principal,p.realized,p.auto_reinvest,p.fee_remainder
  from game_private.stake_positions p join game_private.stake_pools s on s.id=p.pool_id
  where p.shares<>0 or p.protected<>0 or p.principal<>0 or p.realized<>0 or p.fee_remainder<>0;
  insert into game_private.stake_consolidation_accounts
  select 1,p.user_id,'diamond_flip',p.shares,flip_pool.equity,flip_pool.shares,
    case when flip_pool.shares=0 then 0 else p.shares*flip_pool.equity/flip_pool.shares end,
    p.claimable,0,0,
    p.claimed_net+p.withdrawn-p.deposited,p.auto_reinvest,p.fee_remainder
  from public.diamond_flip_positions p
  where p.shares<>0 or p.claimable<>0 or p.deposited<>0 or p.withdrawn<>0 or p.claimed_net<>0 or p.fee_remainder<>0;
  insert into game_private.stake_consolidation_accounts
  select 1,u.user_id,u.pool_id,0,s.equity,s.shares,0,0,0,0,0,true,0
  from game_private.stake_unstakes u join game_private.stake_pools s on s.id=u.pool_id
  where u.completed_at is null and not exists(select 1 from game_private.stake_consolidation_accounts a
    where a.user_id=u.user_id and a.source_pool=u.pool_id);
  update game_private.stake_consolidation_accounts a set source_pending=x.amount
  from (select user_id,pool_id,coalesce(sum(amount),0) amount from game_private.stake_unstakes
    where completed_at is null group by user_id,pool_id) x
  where a.source_pool=x.pool_id and a.user_id=x.user_id;
  insert into game_private.stake_consolidation_accounts
  select 1,w.user_id,'diamond_flip',0,flip_pool.equity,flip_pool.shares,0,0,w.amount,
    0,0,false,0 from public.diamond_flip_withdrawals w
  where w.status='cooldown' and not exists(select 1 from game_private.stake_consolidation_accounts a
    where a.user_id=w.user_id and a.source_pool='diamond_flip');
  update game_private.stake_consolidation_accounts a set source_pending=x.amount
  from (select user_id,sum(amount) amount from public.diamond_flip_withdrawals
    where status='cooldown' group by user_id) x where a.source_pool='diamond_flip' and a.user_id=x.user_id;

  if (select ownership_value from game_private.stake_consolidation_runs where id=1)
       is distinct from (select coalesce(sum(source_value),0) from game_private.stake_consolidation_accounts where run_id=1)
     or (select source_protected from game_private.stake_consolidation_runs where id=1)
       is distinct from (select coalesce(sum(source_protected),0) from game_private.stake_consolidation_accounts where run_id=1)
     or (select source_pending from game_private.stake_consolidation_runs where id=1)
       is distinct from (select coalesce(sum(source_pending),0) from game_private.stake_consolidation_accounts where run_id=1) then
    raise exception 'Consolidation source snapshots do not match reconciled ownership or liabilities';
  end if;

  -- All open historical funding remains immutable.  Old pre-Stake Flip wagers
  -- receive an explicit risk reservation so their eventual settlement is backed.
  insert into game_private.stake_fundings(game_id,id,general_contribution,independent_contribution,
    general_risk,independent_risk)
  select 'diamond_flip',f.id,greatest(total_equity,1),0,f.net_wager,0
  from public.diamond_flip_flips f
  where f.status='accepted' and not exists(select 1 from game_private.stake_fundings x
    where x.game_id='diamond_flip' and x.id=f.id);

  -- Convert every source position at its exact fractional NAV.  A conflicting
  -- reinvest setting resolves to OFF so the user's preference cannot expose
  -- previously protected gains to future game risk.
  insert into game_private.stake_positions(pool_id,user_id,shares,principal,realized,protected,fee_remainder,auto_reinvest,preference_revision)
  select 'general',user_id,sum(source_value),sum(source_principal),sum(source_realized),sum(source_protected),
    sum(source_fee_remainder)::bigint,bool_and(source_auto_reinvest),
    greatest(1,max(coalesce(preference_revision,1)))
  from game_private.stake_consolidation_accounts a
  left join lateral (select max(p.preference_revision) preference_revision from game_private.stake_positions p
    where p.user_id=a.user_id) r on true
  group by user_id
  on conflict(pool_id,user_id) do update set shares=excluded.shares,principal=excluded.principal,
    realized=excluded.realized,protected=excluded.protected,fee_remainder=excluded.fee_remainder,
    auto_reinvest=excluded.auto_reinvest,preference_revision=excluded.preference_revision;
  -- Legacy Flip fee remainder already uses basis points; General/Spin values
  -- were scaled to the same 1/10000 Diamond unit above.
  update game_private.stake_positions p set fee_remainder=x.remainder
  from (select user_id,sum(source_fee_remainder)::bigint remainder
    from game_private.stake_consolidation_accounts group by user_id) x where p.pool_id='general' and p.user_id=x.user_id;

  insert into game_private.stake_unstakes(id,pool_id,user_id,amount,requested_at,eligible_at)
  select w.id,'general',w.user_id,w.amount,w.requested_at,w.eligible_at
  from public.diamond_flip_withdrawals w where w.status='cooldown';
  update public.diamond_flip_withdrawals set status='migrated' where status='cooldown';
  update game_private.stake_unstakes set pool_id='general' where pool_id<>'general';

  -- Journaled transfers retain all source history and make each retired pool's
  -- live ledger balance zero.  Protected and cooldown balances are not risk equity.
  insert into game_private.stake_ledger(pool_id,operation_id,event,equity_delta,protected_delta,pending_delta,game_delta)
  select p.id,gen_random_uuid(),'consolidate',-p.equity,-p.protected,-p.pending,
    p.equity::numeric+p.protected+p.pending from game_private.stake_pools p where p.id<>'general'
      and (p.equity<>0 or p.protected<>0 or p.pending<>0);
  insert into game_private.stake_ledger(pool_id,operation_id,event,equity_delta,protected_delta,pending_delta,game_delta)
  select 'general',gen_random_uuid(),'consolidate',total_equity-g.equity,
    total_protected-g.protected,total_pending-g.pending,
    -(total_equity-g.equity+total_protected-g.protected+total_pending-g.pending)
  from game_private.stake_pools g where g.id='general';

  update game_private.stake_pools set equity=0,shares=0,exposure=0,protected=0,pending=0 where id<>'general';
  update game_private.stake_pools set title='Stake',equity=total_equity,
    shares=coalesce((select sum(shares) from game_private.stake_positions where pool_id='general'),0),
    exposure=total_exposure,protected=total_protected,pending=total_pending where id='general';
  update game_private.stake_positions set shares=0,protected=0,principal=0,realized=0,fee_remainder=0
    where pool_id<>'general';
  update game_private.stake_positions set shares=0,protected=0,principal=0,realized=0,fee_remainder=0
    where pool_id='general' and user_id not in (select user_id from game_private.stake_consolidation_accounts);
  update public.diamond_flip_positions set shares=0,claimable=0,fee_remainder=0 where true;
  update public.diamond_flip_pool set equity=0,shares=0,exposure=0,claimable=0,withdrawals=0 where id=1;
  update game_private.stake_games set pool_id=null,general_enabled=true where id in ('diamond_flip','diamond_spin');
end
$$;

create or replace function game_private.stake_general_allocation(p_game text)
returns bigint language sql stable set search_path=pg_catalog,game_private as $$
  select coalesce((select equity from game_private.stake_pools where id='general'),0)
$$;

-- Keep old committed operation keys replayable, but reject any new write to a
-- retired pool. Normalize the claim-fee carry to 1/10000 Diamond units.
do $$
declare definition text;
begin
  definition:=pg_get_functiondef('public.stake_manage(uuid,uuid,text,text,boolean,bigint,boolean,bigint,uuid)'::regprocedure);
  definition:=replace(definition,
    'fee := div(p_amount::numeric + position.fee_remainder,10)::bigint;',
    'fee := div(p_amount::numeric * 1000 + position.fee_remainder,10000)::bigint;');
  definition:=replace(definition,
    'fee_remainder := mod(p_amount::numeric + position.fee_remainder,10)::integer;',
    'fee_remainder := mod(p_amount::numeric * 1000 + position.fee_remainder,10000)::integer;');
  definition:=replace(definition,
    'return existing.result;'||chr(10)||'  end if;'||chr(10)||chr(10)||'  if p_action = ''deposit'' then',
    'return existing.result;'||chr(10)||'  end if;'||chr(10)||
    '  if p_pool <> ''general'' then raise exception ''Only the universal Stake pool accepts new operations''; end if;'||chr(10)||chr(10)||
    '  if p_action = ''deposit'' then');
  if position('Only the universal Stake pool accepts new operations' in definition)=0
     or position('fee := div(p_amount::numeric * 1000 + position.fee_remainder,10000)::bigint;' in definition)=0
     or position('fee_remainder := mod(p_amount::numeric * 1000 + position.fee_remainder,10000)::integer;' in definition)=0 then
    raise exception 'Could not safely upgrade Stake operation guard and fee carry';
  end if;
  execute definition;
end
$$;

create or replace function game_private.stake_reserve(
  p_game text,p_id uuid,p_risk bigint,p_independent bigint,p_independent_exposure bigint
) returns game_private.stake_fundings language plpgsql set search_path=pg_catalog,game_private as $$
declare p game_private.stake_pools%rowtype; f game_private.stake_fundings%rowtype;
begin
  if p_game is null or not exists(select 1 from game_private.stake_games where id=p_game)
    or p_id is null or p_risk is null or p_risk<=0 then
    raise exception 'Invalid game risk reservation'; end if;
  select * into strict p from game_private.stake_pools where id='general' for update;
  select * into f from game_private.stake_fundings where game_id=p_game and id=p_id for update;
  if found then
    if f.settled_at is not null or f.general_risk::numeric+f.independent_risk<>p_risk then
      raise exception 'Funding reservation conflict'; end if;
    return f;
  end if;
  if (p.exposure::numeric+p_risk)*2>p.equity then raise exception 'Not Enough Liquidity'; end if;
  insert into game_private.stake_fundings(game_id,id,general_contribution,independent_contribution,general_risk,independent_risk)
  values(p_game,p_id,p.equity,0,p_risk,0) returning * into f;
  update game_private.stake_pools set exposure=exposure+p_risk where id='general';
  return f;
end
$$;

create or replace function game_private.stake_settle(p_game text,p_id uuid,p_pnl bigint)
returns game_private.stake_fundings language plpgsql set search_path=pg_catalog,game_private as $$
declare f game_private.stake_fundings%rowtype; total_risk bigint;
begin
  perform 1 from game_private.stake_pools where id='general' for update;
  select * into strict f from game_private.stake_fundings where game_id=p_game and id=p_id for update;
  total_risk:=f.general_risk+f.independent_risk;
  if f.settled_at is not null then
    if f.general_pnl::numeric+f.independent_pnl<>p_pnl then raise exception 'Funding settlement conflict'; end if;
    return f;
  end if;
  if p_pnl < -total_risk then raise exception 'Game loss exceeds reserved risk'; end if;
  update game_private.stake_fundings set settled_at=clock_timestamp(),general_pnl=p_pnl,independent_pnl=0
    where game_id=p_game and id=p_id returning * into f;
  perform game_private.stake_apply_pool_pnl('general',p_game,p_id,total_risk,p_pnl);
  return f;
end
$$;

create or replace function game_private.stake_reconciled()
returns boolean language sql stable set search_path=pg_catalog,game_private as $$
  select p.shares=coalesce((select sum(shares) from game_private.stake_positions where pool_id='general'),0)
    and p.protected=coalesce((select sum(protected) from game_private.stake_positions where pool_id='general'),0)
    and p.pending=coalesce((select sum(amount) from game_private.stake_unstakes where pool_id='general' and completed_at is null),0)
    and p.exposure=coalesce((select sum(general_risk+independent_risk) from game_private.stake_fundings where settled_at is null),0)
    and p.equity=coalesce((select sum(equity_delta) from game_private.stake_ledger where pool_id='general'),0)
    and p.protected=coalesce((select sum(protected_delta) from game_private.stake_ledger where pool_id='general'),0)
    and p.pending=coalesce((select sum(pending_delta) from game_private.stake_ledger where pool_id='general'),0)
    and not exists(select 1 from game_private.stake_pools where id<>'general' and
      (equity<>0 or shares<>0 or exposure<>0 or protected<>0 or pending<>0))
  from game_private.stake_pools p where p.id='general'
$$;

create or replace function game_private.diamond_flip_reconciled_deep()
returns boolean language sql stable set search_path=pg_catalog,public,game_private as $$
  select p.shares=0 and p.equity=0 and p.claimable=0 and p.withdrawals=0 and p.exposure=0
    and not exists(select 1 from public.diamond_flip_positions where shares<>0 or claimable<>0)
    and not exists(select 1 from public.diamond_flip_withdrawals where status='cooldown')
    and (select count(*) from public.diamond_flip_flips f where f.status='accepted')=
      (select count(*) from game_private.stake_fundings f join public.diamond_flip_flips x on x.id=f.id
        where f.game_id='diamond_flip' and f.settled_at is null and x.status='accepted')
    and p.equity=coalesce((select sum(equity_delta) from public.diamond_flip_ledger),0)
      -coalesce((select flip_ledger_equity from game_private.stake_consolidation_runs where id=1),0)
    and p.claimable=coalesce((select sum(claimable_delta) from public.diamond_flip_ledger),0)
      -coalesce((select flip_ledger_claimable from game_private.stake_consolidation_runs where id=1),0)
    and p.withdrawals=coalesce((select sum(withdrawal_delta) from public.diamond_flip_ledger),0)
      -coalesce((select flip_ledger_withdrawals from game_private.stake_consolidation_runs where id=1),0)
  from public.diamond_flip_pool p where p.id=1
$$;
create or replace function game_private.diamond_flip_reconciled()
returns boolean language sql stable set search_path=pg_catalog,public,game_private as $$
  select game_private.diamond_flip_reconciled_deep()
$$;

-- Retire obsolete Flip liquidity RPCs. The game and its settlement history remain.
create or replace function public.diamond_flip_liquidity(p_user uuid,p_key uuid,p_action text,p_amount bigint default 0,
  p_auto boolean default true,p_allow boolean default false,p_testing boolean default false) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
begin raise exception 'Diamond Flip liquidity is now managed in Stake'; end $$;

create or replace function public.diamond_flip_set_preference(p_user uuid,p_key uuid,p_auto boolean,p_expected_revision bigint)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
begin
  return public.stake_manage(p_user,p_key,'general','mode',false,0,p_auto,p_expected_revision,null);
end $$;

alter function public.diamond_flip_snapshot(uuid,boolean,integer) rename to diamond_flip_snapshot_pre_consolidation;
revoke all on function public.diamond_flip_snapshot_pre_consolidation(uuid,boolean,integer) from public,anon,authenticated,service_role;
create function public.diamond_flip_snapshot(p_user uuid,p_testing boolean default false,p_page integer default 0)
returns jsonb language sql stable security definer set search_path=pg_catalog,public,game_private as $$
  select old.data || jsonb_build_object(
    'globalStats',(old.data->'globalStats')||jsonb_build_object('availableLiquidity',p.equity::text),
    'pool',jsonb_build_object('equity',p.equity::text,'shares',p.shares::text,'exposure',p.exposure::text,
      'claimable',p.protected::text,'withdrawals',p.pending::text,'available',greatest(0,p.equity-p.exposure)::text,
      'reconciled',game_private.stake_reconciled() and game_private.diamond_flip_reconciled(),
      'providers',(select count(*) from game_private.stake_positions where pool_id='general' and shares>0)),
    'position',jsonb_build_object('preferenceRevision',coalesce(q.preference_revision,1)::text,
      'feeRemainder',coalesce(q.fee_remainder,0),'value',coalesce(div(q.shares*p.equity,nullif(p.shares,0)),0)::text,
      'shares',coalesce(q.shares,0)::text,'autoReinvest',coalesce(q.auto_reinvest,true),
      'claimable',coalesce(q.protected,0)::text,'deposited',coalesce(q.principal,0)::text,
      'withdrawn','0','claimed','0','claimedNet','0','claimFeesBurned','0',
      'profitLoss',coalesce(trim_scale(trunc(q.realized+q.shares*p.equity/nullif(p.shares,0)-q.principal,6))::text,'0'))
  ) from (select public.diamond_flip_snapshot_pre_consolidation(p_user,p_testing,p_page) data) old
    cross join game_private.stake_pools p left join game_private.stake_positions q
      on q.pool_id=p.id and q.user_id=p_user where p.id='general'
$$;

alter function public.diamond_spin_snapshot(uuid,uuid) rename to diamond_spin_snapshot_pre_consolidation;
revoke all on function public.diamond_spin_snapshot_pre_consolidation(uuid,uuid) from public,anon,authenticated,service_role;
create function public.diamond_spin_snapshot(p_user uuid,p_request uuid default null)
returns jsonb language sql stable security definer set search_path=pg_catalog,public,game_private as $$
  select public.diamond_spin_snapshot_pre_consolidation(p_user,p_request)||
    jsonb_build_object('liquidity',(select equity::text from game_private.stake_pools where id='general'))
$$;

alter function public.diamond_spin_admin(uuid,uuid,text,jsonb) rename to diamond_spin_admin_pre_consolidation;
revoke all on function public.diamond_spin_admin_pre_consolidation(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.diamond_spin_admin(p_actor uuid,p_key uuid default null,p_action text default null,p_values jsonb default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare result jsonb; p game_private.stake_pools%rowtype;
begin
  if p_action='funding' then raise exception 'Per-game pool allocation controls are retired'; end if;
  if p_action is not null then
    return public.diamond_spin_admin_pre_consolidation(p_actor,p_key,p_action,p_values);
  end if;
  result:=public.diamond_spin_admin_pre_consolidation(p_actor,null,null,null);
  select * into strict p from game_private.stake_pools where id='general';
  return result||jsonb_build_object(
    'reconciled',game_private.stake_reconciled() and game_private.diamond_flip_reconciled(),
    'legacy',null,
    'pools',jsonb_build_array(jsonb_build_object('id','general','title','Stake','equity',p.equity::text,
      'exposure',p.exposure::text,'capacity',greatest(0,p.equity/2-p.exposure)::text,
      'protected',p.protected::text,'pending',p.pending::text,
      'pnl',(select coalesce(sum(equity_delta),0)::text from game_private.stake_ledger where event='pnl'))),
    'games',(select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'liquidity',p.equity::text,
      'exposure',coalesce(x.risk,0)::text,'capacity',greatest(0,p.equity/2-p.exposure)::text,
      'pnl',coalesce(x.pnl,0)::text) order by g.id),'[]'::jsonb)
      from game_private.stake_games g cross join lateral (select
        (select coalesce(sum(general_risk+independent_risk),0) from game_private.stake_fundings f
          where f.game_id=g.id and f.settled_at is null) risk,
        ((select coalesce(sum(general_pnl+independent_pnl),0) from game_private.stake_fundings f
          where f.game_id=g.id and f.settled_at is not null)
          + case when g.id='diamond_flip' then (select coalesce(sum(l.equity_delta),0)
            from public.diamond_flip_ledger l where l.event_type='settlement'
              and not exists(select 1 from game_private.stake_fundings f where f.game_id='diamond_flip'
                and f.id=(l.details->>'flip_id')::uuid)) else 0 end) pnl) x)
  );
end $$;

-- New per-game capacity is a display over one shared pool; no game can reserve
-- its own separate 50 percent allowance.
create or replace function game_private.diamond_flip_max_wager(p_balance bigint) returns bigint
language plpgsql stable set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; p game_private.stake_pools%rowtype;
  lo bigint:=0;hi bigint;mid bigint;w bigint;n bigint;cap numeric;
begin
  select * into strict c from public.diamond_flip_config where id=1;
  select * into strict p from game_private.stake_pools where id='general';
  cap:=least(div(p.equity::numeric*c.single_risk_bps,10000),
    div(p.equity::numeric*least(c.combined_risk_bps,5000),10000)-p.exposure);
  if p_balance<=0 or p.equity<c.min_pool or cap<=0 then return 0; end if;
  hi:=least(c.max_wager,p_balance)/c.wager_increment;
  while lo<hi loop
    mid:=(lo+hi+1)/2; w:=mid*c.wager_increment; n:=w-game_private.diamond_flip_fee(w,c.fee_bps);
    if n>0 and n<=cap and (p.exposure::numeric+n)*2<=p.equity
       and p.equity::numeric+n<=9223372036854775807
       and p_balance::numeric-w+2*n::numeric<=9223372036854775807 then lo:=mid; else hi:=mid-1; end if;
  end loop;
  w:=lo*c.wager_increment; return case when w<c.min_wager then 0 else w end;
end
$$;

-- Migration 003's accept RPC is already deployed on existing environments.
-- Retain its established flow while restoring wallet overflow guards at the
-- consolidation cutover, so this fix also reaches databases that applied 003.
do $$
declare definition text;
begin
  definition:=pg_get_functiondef('public.diamond_flip_accept(uuid,uuid,bigint,text,text,boolean,boolean,integer)'::regprocedure);
  definition:=replace(definition,
    'b bigint; v_max bigint; v_fee bigint; p public.diamond_flip_pool%rowtype;',
    'b bigint; v_max bigint; v_fee bigint; v_reserved bigint; v_burned bigint; p public.diamond_flip_pool%rowtype;');
  definition:=replace(definition,
    'select available_diamonds into b from public.diamond_wallets where user_id=p_user for update;',
    'select available_diamonds,reserved_diamonds,burned_diamonds into b,v_reserved,v_burned from public.diamond_wallets where user_id=p_user for update;');
  definition:=replace(definition,
    'if p_wager>v_max then raise exception ''Your wager exceeds the available pool risk limit. Please reduce your stake.'' using detail=''Maximum available wager: ''||v_max||'' diamonds.''; end if;',
    'if p_wager>v_max then raise exception ''Your wager exceeds the available pool risk limit. Please reduce your stake.'' using detail=''Maximum available wager: ''||v_max||'' diamonds.''; end if;'||chr(10)||
    ' if v_reserved::numeric+p_wager>9223372036854775807 or v_burned::numeric+v_fee>9223372036854775807 then raise exception ''Wallet accounting limit exceeded''; end if;');
  if position('v_reserved bigint' in definition)=0
     or position('available_diamonds,reserved_diamonds,burned_diamonds into b,v_reserved,v_burned' in definition)=0
     or position('v_reserved::numeric+p_wager>9223372036854775807' in definition)=0 then
    raise exception 'Could not safely restore Diamond Flip wallet overflow guards';
  end if;
  execute definition;
end
$$;

-- Flip settle now applies the full PNL through Stake, while preserving the
-- accepted outcome, player fee, wallet receipt and game history.
create or replace function public.diamond_flip_finalize(p_id uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public,extensions,game_private as $$
declare f public.diamond_flip_flips%rowtype;v_seed bytea;v_outcome text;v_payout bigint;funding game_private.stake_fundings%rowtype; pnl bigint;
begin
  perform 1 from game_private.stake_pools where id='general' for update;
  select * into strict f from public.diamond_flip_flips where id=p_id for update;
  if f.status='completed' then return; end if;
  if f.status<>'accepted' then raise exception 'Flip not accepted'; end if;
  select seed into strict v_seed from game_private.diamond_flip_seeds where flip_id=f.id;
  if encode(extensions.digest(v_seed,'sha256'),'hex')<>f.commitment then raise exception 'Fairness commitment mismatch'; end if;
  v_outcome:=case when (get_byte(extensions.hmac(convert_to('diamond-flip:v1:'||f.id||':'||f.client_seed,'UTF8'),v_seed,'sha256'),0)&1)=0 then 'heads' else 'tails' end;
  v_payout:=case when f.choice=v_outcome then 2*f.net_wager else 0 end;
  update public.diamond_wallets set reserved_diamonds=reserved_diamonds-f.wager,
    available_diamonds=available_diamonds+v_payout,burned_diamonds=burned_diamonds+f.fee,updated_at=now()
    where user_id=f.user_id and reserved_diamonds>=f.wager;
  if not found then raise exception 'Wager backing missing'; end if;
  pnl:=f.net_wager-v_payout;
  funding:=game_private.stake_settle('diamond_flip',f.id,pnl);
  insert into public.diamond_flip_ledger(user_id,operation_key,event_type,available_delta,reserved_delta,
    burned_delta,general_delta,details)
  values(f.user_id,'settlement:'||f.id,'settlement',v_payout,-f.wager,f.fee,pnl,
    jsonb_build_object('flip_id',f.id,'outcome',v_outcome,'net_wager',f.net_wager,'fee_bps',f.fee_bps,
      'fee',f.fee::text,'unified_stake',true));
  update public.diamond_flip_flips set last_attempt_at=clock_timestamp(),status='completed',outcome=v_outcome,
    payout=v_payout,seed_reveal=encode(v_seed,'hex'),completed_at=clock_timestamp(),last_error=null where id=f.id;
end $$;

create or replace function public.stake_finalize_flip(p_user uuid,p_id uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare w game_private.stake_unstakes%rowtype;
begin
  select * into strict w from game_private.stake_unstakes where id=p_id and user_id=p_user for update;
  if w.pool_id<>'general' or w.completed_at is not null then
    if w.completed_at is not null then return; else raise exception 'Unstake request unavailable'; end if;
  end if;
  if w.eligible_at>clock_timestamp() then raise exception '24-hour unstake cooldown active'; end if;
  perform public.stake_manage(p_user,gen_random_uuid(),'general','finalize',false,0,true,null,p_id);
end $$;

-- The public snapshot exposes only the canonical pool. Retired rows remain in
-- storage for audit but never appear as staking choices.
alter function public.stake_snapshot(uuid) rename to stake_snapshot_pre_consolidation;
revoke all on function public.stake_snapshot_pre_consolidation(uuid) from public,anon,authenticated,service_role;
create function public.stake_snapshot(p_user uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog,public,game_private as $$
select jsonb_build_object(
  'balance',coalesce((select available_diamonds::text from public.diamond_wallets where user_id=p_user),'0'),
  'pools',jsonb_build_array(jsonb_build_object('id','general','title','Stake','liquidity',p.equity::text,
    'exposure',p.exposure::text,'availableRisk',greatest(0,p.equity/2-p.exposure)::text,
    'value',coalesce(div(q.shares*p.equity,nullif(p.shares,0)),0)::text,
    'principal',coalesce(trim_scale(trunc(q.principal,6))::text,'0'),
    'realized',coalesce(trim_scale(trunc(q.realized,6))::text,'0'),
    'unrealized',coalesce(trim_scale(trunc(q.shares*p.equity/nullif(p.shares,0)-q.principal,6))::text,'0'),
    'protected',coalesce(q.protected,0)::text,'feeRemainder',coalesce(q.fee_remainder,0),
    'autoReinvest',coalesce(q.auto_reinvest,true),'revision',coalesce(q.preference_revision,1)::text)),
  'unstakes',coalesce((select jsonb_agg(jsonb_build_object('id',id,'pool_id','general','amount',amount::text,
    'requested_at',requested_at,'eligible_at',eligible_at,'completed_at',completed_at) order by requested_at desc)
    from (select * from game_private.stake_unstakes where user_id=p_user order by completed_at nulls first,requested_at desc limit 50) u),'[]'::jsonb),
  'history',coalesce((select jsonb_agg(to_jsonb(t) order by t.created_at desc,t.id desc) from (
    select id::text id,pool_id,event,equity_delta::text,wallet_delta::text,protected_delta::text,burned::text,created_at
      from game_private.stake_ledger where user_id=p_user
    union all
    select id::text,'general',case when event_type='settlement' then 'pnl' else 'diamond_flip_'||event_type end,
      case when event_type='settlement' then general_delta else equity_delta end::text,available_delta::text,
      claimable_delta::text,burned_delta::text,created_at from public.diamond_flip_ledger where user_id=p_user
    order by created_at desc limit 50)t),'[]'::jsonb),
  'poolHistory',coalesce((select jsonb_agg(to_jsonb(t) order by id desc) from (select id,pool_id,game_id,equity_delta::text,created_at
    from game_private.stake_ledger where event='pnl' order by id desc limit 50)t),'[]'::jsonb),
  'totals',jsonb_build_object('realized',coalesce(trim_scale(trunc(q.realized,6))::text,'0'),
    'unrealized',coalesce(trim_scale(trunc(q.shares*p.equity/nullif(p.shares,0)-q.principal,6))::text,'0'),
    'pending',coalesce((select sum(amount)::text from game_private.stake_unstakes where user_id=p_user and completed_at is null),'0')),
  'games',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'poolId',null,'general',true)),'[]') from game_private.stake_games),
  'serverTime',statement_timestamp())
from game_private.stake_pools p left join game_private.stake_positions q on q.pool_id=p.id and q.user_id=p_user
where p.id='general'
$$;

revoke all on function game_private.stake_general_allocation(text),game_private.stake_reserve(text,uuid,bigint,bigint,bigint),
  game_private.stake_settle(text,uuid,bigint),game_private.stake_reconciled(),
  game_private.diamond_flip_reconciled(),game_private.diamond_flip_reconciled_deep(),
  game_private.diamond_flip_max_wager(bigint),public.diamond_flip_finalize(uuid),public.stake_finalize_flip(uuid,uuid),
  public.diamond_flip_liquidity(uuid,uuid,text,bigint,boolean,boolean,boolean),
  public.diamond_flip_set_preference(uuid,uuid,boolean,bigint),public.diamond_flip_snapshot(uuid,boolean,integer),
  public.diamond_spin_snapshot(uuid,uuid),public.diamond_spin_admin(uuid,uuid,text,jsonb),public.stake_snapshot(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.stake_finalize_flip(uuid,uuid),public.stake_snapshot(uuid),
  public.diamond_flip_snapshot(uuid,boolean,integer),public.diamond_spin_snapshot(uuid,uuid),
  public.diamond_flip_set_preference(uuid,uuid,boolean,bigint),public.diamond_spin_admin(uuid,uuid,text,jsonb) to service_role;
grant execute on function game_private.diamond_flip_max_wager(bigint) to service_role;

do $$
begin
  if game_private.stake_reconciled() is distinct from true then
    raise exception 'Unified Stake post-migration reconciliation failed';
  end if;
end
$$;
notify pgrst,'reload schema';
commit;
