begin;
set local lock_timeout='5s';

-- Hold writes across initialization and trigger installation. Readers can keep
-- using the original function until this transaction publishes the new one.
lock table public.admin_reward_adjustments, public.chat_reward_ledger, public.chat_reward_requests,
  public.diamond_flip_ledger, public.eligible_chat_earning_events, public.platform_wallet_operations,
  public.prediction_fee_burns, public.referral_reward_ledger, public.withdrawals, public.withdrawal_wallet_ledger,
  account_closure_private.diamond_burns, careers_private.financial_burns, game_private.diamond_spin_ledger,
  game_private.stake_ledger in share row exclusive mode;

create schema diamond_supply_private;
revoke all on schema diamond_supply_private from public,anon,authenticated,service_role;
create function diamond_supply_private.ledger_totals()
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
   coalesce((select sum(amount) from account_closure_private.diamond_burns),0) deletion_burned,
   coalesce((select sum(amount) from careers_private.financial_burns),0) careers_burned
 ) select jsonb_build_object(
  'totalDiamondsMinted',minted::text,
  'totalDiamondsBurned',(withdrawal_burned+prediction_burned+flip_burned+treasury_burned+spin_burned+stake_burned+deletion_burned+careers_burned)::text,
  'withdrawalDiamondsBurned',withdrawal_burned::text,'predictionDiamondsBurned',prediction_burned::text,
  'accountDeletionDiamondsBurned',deletion_burned::text,'careersDiamondsBurned',careers_burned::text,
  'diamondSpinDiamondsBurned',spin_burned::text,'stakeDiamondsBurned',stake_burned::text,
  'diamondFlipDiamondsBurned',flip_burned::text,'platformWalletDiamondsBurned',treasury_burned::text
 ) from totals;
$$;

do $$
begin
  if diamond_supply_private.ledger_totals() is distinct from public.get_public_diamond_totals() then
    raise exception 'DIAMOND_SUPPLY_BASELINE_MISMATCH';
  end if;
end $$;

-- The array order is minting, withdrawal, prediction, flip, platform wallet,
-- spin, stake, account deletion and Careers. Values use exact numeric math.
create table diamond_supply_private.buckets(
  bucket integer primary key check(bucket between 0 and 127),
  amounts numeric[] not null
) with (fillfactor=70);
create table diamond_supply_private.pending(
  tx bigint primary key,
  amounts numeric[] not null
);
create table diamond_supply_private.chat(
  user_id uuid not null,
  request_id uuid not null,
  eligible numeric not null default 0,
  paid numeric not null default 0,
  free numeric not null default 0,
  primary key(user_id,request_id)
);
create table diamond_supply_private.withdrawal(
  id uuid primary key,
  finalized integer not null default 0,
  burned numeric not null default 0
);
alter table diamond_supply_private.buckets enable row level security;
alter table diamond_supply_private.pending enable row level security;
alter table diamond_supply_private.chat enable row level security;
alter table diamond_supply_private.withdrawal enable row level security;

insert into diamond_supply_private.chat(user_id,request_id,eligible,paid,free)
select user_id,request_id,sum(eligible),sum(paid),sum(free)
from (
  select user_id,chat_request_id as request_id,eligible_diamonds::numeric as eligible,0::numeric as paid,0::numeric as free
    from public.eligible_chat_earning_events
  union all
  select user_id,chat_request_id,0,diamonds,0 from public.chat_reward_ledger
  union all
  select user_id,chat_request_id,0,0,reward_diamonds from public.chat_reward_requests
    where status='completed' and free_reward and reward_diamonds>0
) sources group by user_id,request_id;

insert into diamond_supply_private.withdrawal(id,finalized,burned)
select w.id,(w.status='completed' and w.completed_at is not null and w.verified_payout_signature is not null)::integer,
  coalesce(l.burned_delta,0)
from public.withdrawals w
left join public.withdrawal_wallet_ledger l on l.withdrawal_id=w.id and l.event_type='withdrawal_burn'
where l.withdrawal_id is not null or (w.status='completed' and w.completed_at is not null and w.verified_payout_signature is not null);

insert into diamond_supply_private.buckets(bucket,amounts)
select 0,array[
 (totals->>'totalDiamondsMinted')::numeric,(totals->>'withdrawalDiamondsBurned')::numeric,
 (totals->>'predictionDiamondsBurned')::numeric,(totals->>'diamondFlipDiamondsBurned')::numeric,
 (totals->>'platformWalletDiamondsBurned')::numeric,(totals->>'diamondSpinDiamondsBurned')::numeric,
 (totals->>'stakeDiamondsBurned')::numeric,(totals->>'accountDeletionDiamondsBurned')::numeric,
 (totals->>'careersDiamondsBurned')::numeric
] from diamond_supply_private.ledger_totals() as t(totals);

-- Coalesce all financial writes in one transaction-local row. The deferred
-- trigger takes one shared reporting bucket lock near commit, after ledger
-- writes and per-operation financial locks have been acquired.
create function diamond_supply_private.flush()
returns trigger language plpgsql security definer set search_path='' as $$
declare delta numeric[];
begin
  delete from diamond_supply_private.pending where tx=new.tx returning amounts into delta;
  if not found or delta=array_fill(0::numeric,array[9]) then return null; end if;
  insert into diamond_supply_private.buckets as current(bucket,amounts)
    values(1+mod(new.tx,127)::integer,delta)
    on conflict(bucket) do update set amounts=array(
      select current.amounts[i]+excluded.amounts[i] from generate_series(1,9) as indexes(i) order by i
    );
  return null;
end $$;

create constraint trigger flush_diamond_supply
  after insert on diamond_supply_private.pending
  deferrable initially deferred for each row execute function diamond_supply_private.flush();

create function diamond_supply_private.apply_delta(metric integer, delta numeric)
returns void language plpgsql security definer set search_path='' as $$
declare
  amounts numeric[]:=array_fill(0::numeric,array[9]);
begin
  if coalesce(delta,0)=0 then return; end if;
  amounts[metric]:=delta;
  insert into diamond_supply_private.pending as current(tx,amounts)
    values(pg_current_xact_id()::text::bigint,amounts)
    on conflict(tx) do update set amounts[metric]=current.amounts[metric]+delta;
end $$;

create function diamond_supply_private.simple_delta()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  previous jsonb;
  current jsonb;
  delta numeric:=0;
begin
  if tg_op<>'INSERT' then previous:=to_jsonb(old); end if;
  if tg_op<>'DELETE' then current:=to_jsonb(new); end if;
  if tg_nargs=2 or (current->>tg_argv[2]=tg_argv[3]) then
    delta:=coalesce((current->>tg_argv[1])::numeric,0);
    if tg_argv[2]='adjustment_type' and delta<0 then delta:=0; end if;
  end if;
  if tg_nargs=2 or (previous->>tg_argv[2]=tg_argv[3]) then
    if tg_argv[2]='adjustment_type' then
      delta:=delta-greatest(coalesce((previous->>tg_argv[1])::numeric,0),0);
    else delta:=delta-coalesce((previous->>tg_argv[1])::numeric,0); end if;
  end if;
  perform diamond_supply_private.apply_delta(tg_argv[0]::integer,delta);
  return null;
end $$;

create function diamond_supply_private.chat_change(p_user uuid,p_request uuid,p_source text,p_delta numeric)
returns void language plpgsql security definer set search_path='' as $$
declare
  e numeric:=case when p_source='eligible' then p_delta else 0 end;
  p numeric:=case when p_source='paid' then p_delta else 0 end;
  f numeric:=case when p_source='free' then p_delta else 0 end;
  prior numeric;
  state diamond_supply_private.chat;
begin
  if p_delta=0 then return; end if;
  insert into diamond_supply_private.chat as totals(user_id,request_id,eligible,paid,free)
    values(p_user,p_request,e,p,f)
    on conflict(user_id,request_id) do update set
      eligible=totals.eligible+excluded.eligible,paid=totals.paid+excluded.paid,free=totals.free+excluded.free
    returning * into state;
  -- Reconstruct the previous value from the row returned by the atomic upsert.
  prior:=coalesce(nullif(state.eligible-e,0),nullif(state.paid-p,0),state.free-f);
  if state.eligible=0 and state.paid=0 and state.free=0 then
    delete from diamond_supply_private.chat where user_id=p_user and request_id=p_request;
  end if;
  perform diamond_supply_private.apply_delta(1,coalesce(nullif(state.eligible,0),nullif(state.paid,0),state.free)-prior);
end $$;

create function diamond_supply_private.chat_delta()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  previous jsonb;
  current jsonb;
  before_amount numeric:=0;
  after_amount numeric:=0;
  source text:=tg_argv[0];
begin
  if tg_op<>'INSERT' then previous:=to_jsonb(old); end if;
  if tg_op<>'DELETE' then current:=to_jsonb(new); end if;
  if source<>'free' or (previous->>'status'='completed' and (previous->>'free_reward')::boolean) then
    before_amount:=coalesce((previous->>tg_argv[1])::numeric,0);
  end if;
  if source<>'free' or (current->>'status'='completed' and (current->>'free_reward')::boolean) then
    after_amount:=coalesce((current->>tg_argv[1])::numeric,0);
  end if;
  if tg_op='UPDATE' and old.user_id=new.user_id and old.chat_request_id=new.chat_request_id then
    perform diamond_supply_private.chat_change(new.user_id,new.chat_request_id,source,after_amount-before_amount);
  else
    if before_amount<>0 then perform diamond_supply_private.chat_change(old.user_id,old.chat_request_id,source,-before_amount); end if;
    if after_amount<>0 then perform diamond_supply_private.chat_change(new.user_id,new.chat_request_id,source,after_amount); end if;
  end if;
  return null;
end $$;

create function diamond_supply_private.withdrawal_change(p_id uuid,p_finalized integer,p_burned numeric)
returns void language plpgsql security definer set search_path='' as $$
declare
  prior numeric;
  state diamond_supply_private.withdrawal;
begin
  if p_finalized=0 and p_burned=0 then return; end if;
  insert into diamond_supply_private.withdrawal as totals(id,finalized,burned)
    values(p_id,p_finalized,p_burned)
    on conflict(id) do update set finalized=totals.finalized+excluded.finalized,burned=totals.burned+excluded.burned
    returning * into state;
  prior:=(state.finalized-p_finalized)*(state.burned-p_burned);
  if state.finalized=0 and state.burned=0 then
    delete from diamond_supply_private.withdrawal where id=p_id;
  end if;
  perform diamond_supply_private.apply_delta(2,state.finalized*state.burned-prior);
end $$;

create function diamond_supply_private.withdrawal_delta()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  prior_id uuid;
  current_id uuid;
  prior_closed integer:=0;
  current_closed integer:=0;
  prior_burn numeric:=0;
  current_burn numeric:=0;
begin
  if tg_table_name='withdrawals' then
    if tg_op<>'INSERT' then
      prior_id:=old.id;
      prior_closed:=(old.status='completed' and old.completed_at is not null and old.verified_payout_signature is not null)::integer;
    end if;
    if tg_op<>'DELETE' then
      current_id:=new.id;
      current_closed:=(new.status='completed' and new.completed_at is not null and new.verified_payout_signature is not null)::integer;
    end if;
  else
    if tg_op<>'INSERT' and old.event_type='withdrawal_burn' then
      prior_id:=old.withdrawal_id;prior_burn:=old.burned_delta;
    end if;
    if tg_op<>'DELETE' and new.event_type='withdrawal_burn' then
      current_id:=new.withdrawal_id;current_burn:=new.burned_delta;
    end if;
  end if;
  if prior_id=current_id then
    perform diamond_supply_private.withdrawal_change(current_id,current_closed-prior_closed,current_burn-prior_burn);
  else
    if prior_id is not null then perform diamond_supply_private.withdrawal_change(prior_id,-prior_closed,-prior_burn); end if;
    if current_id is not null then perform diamond_supply_private.withdrawal_change(current_id,current_closed,current_burn); end if;
  end if;
  return null;
end $$;

create trigger diamond_supply_eligible after insert or update of user_id,chat_request_id,eligible_diamonds or delete on public.eligible_chat_earning_events
  for each row execute function diamond_supply_private.chat_delta('eligible','eligible_diamonds');
create trigger diamond_supply_paid after insert or update of user_id,chat_request_id,diamonds or delete on public.chat_reward_ledger
  for each row execute function diamond_supply_private.chat_delta('paid','diamonds');
create trigger diamond_supply_free after insert or update of user_id,chat_request_id,status,free_reward,reward_diamonds or delete on public.chat_reward_requests
  for each row execute function diamond_supply_private.chat_delta('free','reward_diamonds');
create trigger diamond_supply_withdrawal_status after insert or update of id,status,completed_at,verified_payout_signature or delete on public.withdrawals
  for each row execute function diamond_supply_private.withdrawal_delta();
create trigger diamond_supply_withdrawal_ledger after insert or update of withdrawal_id,event_type,burned_delta or delete on public.withdrawal_wallet_ledger
  for each row execute function diamond_supply_private.withdrawal_delta();
create trigger diamond_supply_referral after insert or update of event_type,diamonds or delete on public.referral_reward_ledger
  for each row execute function diamond_supply_private.simple_delta('1','diamonds','event_type','REFERRAL_COMMISSION');
create trigger diamond_supply_admin after insert or update of adjustment_type,diamond_delta or delete on public.admin_reward_adjustments
  for each row execute function diamond_supply_private.simple_delta('1','diamond_delta','adjustment_type','support_compensation');
create trigger diamond_supply_prediction after insert or update of amount or delete on public.prediction_fee_burns
  for each row execute function diamond_supply_private.simple_delta('3','amount');
create trigger diamond_supply_flip after insert or update of burned_delta or delete on public.diamond_flip_ledger
  for each row execute function diamond_supply_private.simple_delta('4','burned_delta');
create trigger diamond_supply_platform after insert or update of action,burned_delta or delete on public.platform_wallet_operations
  for each row execute function diamond_supply_private.simple_delta('5','burned_delta','action','burn');
create trigger diamond_supply_spin after insert or update of burned or delete on game_private.diamond_spin_ledger
  for each row execute function diamond_supply_private.simple_delta('6','burned');
create trigger diamond_supply_stake after insert or update of burned or delete on game_private.stake_ledger
  for each row execute function diamond_supply_private.simple_delta('7','burned');
create trigger diamond_supply_deletion after insert or update of amount or delete on account_closure_private.diamond_burns
  for each row execute function diamond_supply_private.simple_delta('8','amount');
create trigger diamond_supply_careers after insert or update of amount or delete on careers_private.financial_burns
  for each row execute function diamond_supply_private.simple_delta('9','amount');

create or replace function public.get_public_diamond_totals()
returns jsonb language sql stable security definer set search_path='' as $$
  with sources as (
    select amounts from diamond_supply_private.buckets
    union all
    select amounts from diamond_supply_private.pending where tx=pg_current_xact_id_if_assigned()::text::bigint
  ), totals as (
    select sum(amounts[1]) minted,sum(amounts[2]) withdrawal,sum(amounts[3]) prediction,sum(amounts[4]) flip,
      sum(amounts[5]) platform,sum(amounts[6]) spin,sum(amounts[7]) stake,sum(amounts[8]) deletion,sum(amounts[9]) careers
    from sources
  )
  select jsonb_build_object(
    'totalDiamondsMinted',minted::text,
    'totalDiamondsBurned',(withdrawal+prediction+flip+platform+spin+stake+deletion+careers)::text,
    'withdrawalDiamondsBurned',withdrawal::text,'predictionDiamondsBurned',prediction::text,
    'diamondFlipDiamondsBurned',flip::text,'platformWalletDiamondsBurned',platform::text,
    'diamondSpinDiamondsBurned',spin::text,'stakeDiamondsBurned',stake::text,
    'accountDeletionDiamondsBurned',deletion::text,'careersDiamondsBurned',careers::text
  ) from totals;
$$;

create function public.reconcile_diamond_supply()
returns jsonb language sql stable security definer set search_path='' set statement_timeout='30s' as $$
  with readings as materialized (
    select public.get_public_diamond_totals() as rolled_up,diamond_supply_private.ledger_totals() as ledger
  )
  select jsonb_build_object('matches',not exists (
    select 1 from jsonb_each_text(rolled_up) as rollup(key,amount)
    full join jsonb_each_text(ledger) as historical(key,amount) using(key)
    where rollup.amount::numeric is distinct from historical.amount::numeric
  ),'rolling',rolled_up,'ledger',ledger) from readings;
$$;

-- Keep existing dependent function OIDs and public ACLs through replacement.
revoke all on all functions in schema diamond_supply_private from public,anon,authenticated,service_role;
revoke all on function public.get_public_diamond_totals(),public.reconcile_diamond_supply() from public,anon,authenticated;
grant execute on function public.get_public_diamond_totals(),public.reconcile_diamond_supply() to service_role;
notify pgrst,'reload schema';
commit;
