begin;

-- Nullable exposure preserves the funding of already accepted legacy wagers.
alter table public.diamond_flip_flips add column independent_exposure bigint
  check (independent_exposure between 0 and net_wager);
alter table public.diamond_flip_ledger add column general_delta bigint not null default 0
  check (general_delta = 0 or event_type = 'settlement');
do $$
declare constraint_name text;
begin
  select conname into strict constraint_name from pg_constraint
    where conrelid = 'public.diamond_flip_ledger'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) like '%available_delta%reserved_delta%equity_delta%';
  execute format('alter table public.diamond_flip_ledger drop constraint %I', constraint_name);
end
$$;
alter table public.diamond_flip_ledger add constraint diamond_flip_stake_conservation check (
  available_delta::numeric + reserved_delta + equity_delta + claimable_delta + withdrawal_delta
    + burned_delta + general_delta = 0
);

create or replace function game_private.diamond_flip_totals_trigger() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
begin
 if tg_table_name='diamond_flip_ledger' then
 update game_private.diamond_flip_totals set ledger_equity=ledger_equity+new.equity_delta,ledger_claimable=ledger_claimable+new.claimable_delta,
 ledger_withdrawals=ledger_withdrawals+new.withdrawal_delta,burned=burned+new.burned_delta,
 trader_burned=trader_burned+case when new.event_type='settlement' then new.burned_delta else 0 end,
 claim_burned=claim_burned+case when new.event_type='profit_claim' then new.burned_delta else 0 end where id=1;
 elsif tg_table_name='diamond_flip_positions' then
 update game_private.diamond_flip_totals set position_shares=position_shares+coalesce(new.shares,0)-coalesce(old.shares,0),
 position_claimable=position_claimable+coalesce(new.claimable,0)-coalesce(old.claimable,0),
 providers=providers+(case when new.shares>0 then 1 else 0 end)-(case when old.shares>0 then 1 else 0 end) where id=1;
 elsif tg_table_name='diamond_flip_flips' then
 update game_private.diamond_flip_totals set accepted_exposure=accepted_exposure+(case when new.status='accepted' then coalesce(new.independent_exposure,new.net_wager) else 0 end)-(case when old.status='accepted' then coalesce(old.independent_exposure,old.net_wager) else 0 end),
 wagered=wagered+(case when new.status in ('accepted','completed') then new.wager else 0 end)-(case when old.status in ('accepted','completed') then old.wager else 0 end) where id=1;
 else
 update game_private.diamond_flip_totals set pending_withdrawals=pending_withdrawals+(case when new.status='cooldown' then new.amount else 0 end)-(case when old.status='cooldown' then old.amount else 0 end) where id=1;
 end if;
 if not found then raise exception 'Accounting totals missing';end if;
 return coalesce(new,old);
end $$;

create or replace function game_private.diamond_flip_reconciled_deep() returns boolean
language sql stable set search_path=pg_catalog,public as $$
 select p.shares=coalesce((select sum(shares) from public.diamond_flip_positions),0)
 and p.claimable=coalesce((select sum(claimable) from public.diamond_flip_positions),0)
 and p.withdrawals=coalesce((select sum(amount) from public.diamond_flip_withdrawals where status='cooldown'),0)
 and p.exposure=coalesce((select sum(coalesce(independent_exposure,net_wager)) from public.diamond_flip_flips where status='accepted'),0)
 and p.equity=coalesce((select sum(equity_delta) from public.diamond_flip_ledger),0)
 and p.claimable=coalesce((select sum(claimable_delta) from public.diamond_flip_ledger),0)
 and p.withdrawals=coalesce((select sum(withdrawal_delta) from public.diamond_flip_ledger),0)
 from public.diamond_flip_pool p where id=1
$$;

create or replace function public.diamond_flip_reconciliation(p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,game_private as $$begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required';end if;
 return jsonb_build_object('deepPoolReconciled',game_private.diamond_flip_reconciled_deep(),
 'aggregateMatches', (select to_jsonb(t)-'id'=jsonb_build_object(
 'ledger_equity',(select coalesce(sum(equity_delta),0) from public.diamond_flip_ledger),
 'ledger_claimable',(select coalesce(sum(claimable_delta),0) from public.diamond_flip_ledger),
 'ledger_withdrawals',(select coalesce(sum(withdrawal_delta),0) from public.diamond_flip_ledger),
 'burned',(select coalesce(sum(burned_delta),0) from public.diamond_flip_ledger),
 'trader_burned',(select coalesce(sum(burned_delta),0) from public.diamond_flip_ledger where event_type='settlement'),
 'claim_burned',(select coalesce(sum(burned_delta),0) from public.diamond_flip_ledger where event_type='profit_claim'),
 'wagered',(select coalesce(sum(wager),0) from public.diamond_flip_flips where status in ('accepted','completed')),
 'position_shares',(select coalesce(sum(shares),0) from public.diamond_flip_positions),
 'position_claimable',(select coalesce(sum(claimable),0) from public.diamond_flip_positions),
 'pending_withdrawals',(select coalesce(sum(amount),0) from public.diamond_flip_withdrawals where status='cooldown'),
 'accepted_exposure',(select coalesce(sum(coalesce(independent_exposure,net_wager)),0) from public.diamond_flip_flips where status='accepted'),
 'providers',(select count(*) from public.diamond_flip_positions where shares>0)) from game_private.diamond_flip_totals t where id=1),
 'walletAvailable',(select coalesce(sum(available_diamonds::numeric),0)::text from public.diamond_wallets),
 'walletReserved',(select coalesce(sum(reserved_diamonds::numeric),0)::text from public.diamond_wallets),
 'gameWalletDelta',(select coalesce(sum(available_delta::numeric+reserved_delta),0)::text from public.diamond_flip_ledger),
 'gameLedgerConserved',(select coalesce(sum(available_delta::numeric+reserved_delta+equity_delta+claimable_delta+withdrawal_delta+burned_delta+general_delta),0)=0 from public.diamond_flip_ledger));
end$$;

create or replace function game_private.diamond_flip_max_wager(p_balance bigint) returns bigint
language plpgsql stable set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; p public.diamond_flip_pool%rowtype; lo bigint:=0; hi bigint; mid bigint; w bigint; n bigint; budget numeric; g bigint; g_open numeric; g_room numeric; general_part bigint; combined numeric;
begin
 select * into strict c from public.diamond_flip_config where id=1;
 select * into strict p from public.diamond_flip_pool where id=1;
 g:=game_private.stake_general_allocation('diamond_flip');
 combined:=p.equity::numeric+g;
 if p_balance is null or p_balance<=0 or combined<c.min_pool or combined=0 then return 0; end if;
 select coalesce(sum(general_risk),0) into g_open from game_private.stake_fundings where game_id='diamond_flip' and settled_at is null;
 select equity/2-exposure into strict g_room from game_private.stake_pools where id='general';
 budget:=least(div(combined*c.single_risk_bps,10000),
  div(combined*least(c.combined_risk_bps,5000),10000)-p.exposure-g_open);
 if budget<=0 then return 0; end if;
 hi:=least(c.max_wager,p_balance)/c.wager_increment;
 while lo<hi loop
 mid:=(lo+hi+1)/2; w:=mid*c.wager_increment; n:=w-game_private.diamond_flip_fee(w,c.fee_bps);
 general_part:=game_private.stake_funding_split(n,g,p.equity);
 if n>0 and n<=budget and general_part<=g_room and general_part+g_open<=g/2
   and n-general_part+p.exposure<=p.equity/2 and p.equity::numeric+n-general_part<=9223372036854775807
   and p_balance::numeric-w+2*n<=9223372036854775807 then lo:=mid; else hi:=mid-1; end if;
 end loop;
 w:=lo*c.wager_increment;
 return case when w<c.min_wager then 0 else w end;
end $$;

create or replace function public.diamond_flip_accept(p_user uuid,p_id uuid,p_wager bigint,p_choice text,p_client_seed text,p_allow boolean,p_testing boolean default false,p_expected_fee_bps integer default null) returns uuid
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare f public.diamond_flip_flips%rowtype; c public.diamond_flip_config%rowtype; b bigint; v_max bigint; v_fee bigint; v_reserved bigint; v_burned bigint; p public.diamond_flip_pool%rowtype; funding game_private.stake_fundings%rowtype;
begin
 select * into strict p from public.diamond_flip_pool where id=1 for update;
 perform 1 from game_private.stake_pools where id='general' for update;
 select * into strict f from public.diamond_flip_flips where id=p_id and user_id=p_user for update;
 if f.status in ('accepted','completed') then
 if (f.wager,f.choice,f.client_seed) is distinct from (p_wager,p_choice,p_client_seed) then raise exception 'Idempotency key conflict'; end if;
 return f.id;
 end if;
 perform game_private.diamond_flip_entry_guard(p_user,p_allow,p_testing);
 select * into strict c from public.diamond_flip_config where id=1;
 if p_expected_fee_bps is not null and p_expected_fee_bps<>c.fee_bps then raise exception 'Trader fee changed. Please review a fresh confirmation.'; end if;
 if f.status<>'prepared' or f.created_at<clock_timestamp()-interval '15 minutes' then raise exception 'Commitment expired'; end if;
 if p_choice is null or p_choice not in ('heads','tails') or p_client_seed is null or p_client_seed !~ '^[0-9a-f]{64}$' or p_wager is null or p_wager<c.min_wager or p_wager>c.max_wager or p_wager%c.wager_increment<>0 then raise exception 'Invalid wager'; end if;
 v_fee:=game_private.diamond_flip_fee(p_wager,c.fee_bps);
 if p_wager-v_fee<=0 then raise exception 'Invalid wager'; end if;
 if exists(select 1 from public.diamond_flip_flips where user_id=p_user and accepted_at>clock_timestamp()-interval '2 seconds') then raise exception 'Please wait before your next flip'; end if;
 select available_diamonds,reserved_diamonds,burned_diamonds into b,v_reserved,v_burned
   from public.diamond_wallets where user_id=p_user for update;
 if b is null or b<p_wager then raise exception 'Insufficient available diamonds'; end if;
 v_max:=game_private.diamond_flip_max_wager(b);
 if p_wager>v_max then raise exception 'Your wager exceeds the available pool risk limit. Please reduce your stake.' using detail='Maximum available wager: '||v_max||' diamonds.'; end if;
 if v_reserved::numeric+p_wager>9223372036854775807
    or v_burned::numeric+v_fee>9223372036854775807 then
   raise exception 'Wallet accounting limit exceeded';
 end if;
 funding:=game_private.stake_reserve('diamond_flip',f.id,p_wager-v_fee,p.equity,p.exposure);
 update public.diamond_wallets set available_diamonds=available_diamonds-p_wager,reserved_diamonds=reserved_diamonds+p_wager,updated_at=now() where user_id=p_user;
 update public.diamond_flip_pool set exposure=exposure+funding.independent_risk where id=1;
 update public.diamond_flip_flips set status='accepted',wager=p_wager,fee=v_fee,fee_bps=c.fee_bps,net_wager=p_wager-v_fee,independent_exposure=funding.independent_risk,choice=p_choice,client_seed=p_client_seed,terms_version=c.terms_version,accepted_at=clock_timestamp() where id=f.id;
 insert into public.diamond_flip_ledger(user_id,operation_key,event_type,available_delta,reserved_delta,details) values(p_user,'wager:'||f.id,'wager',-p_wager,p_wager,jsonb_build_object('flip_id',f.id,'fee_bps',c.fee_bps,'fee',v_fee::text));
 return f.id;
end $$;

create or replace function public.diamond_flip_finalize(p_id uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public,extensions,game_private as $$
declare f public.diamond_flip_flips%rowtype; p public.diamond_flip_pool%rowtype; v_seed bytea; v_outcome text; v_payout bigint; q record; v_profit bigint; v_new_equity bigint; v_removed numeric; funding game_private.stake_fundings%rowtype; independent_pnl bigint; general_pnl bigint:=0;
begin
 select * into strict p from public.diamond_flip_pool where id=1 for update;
 select * into strict f from public.diamond_flip_flips where id=p_id for update;
 if f.status='completed' then return; end if;
 if f.status<>'accepted' then raise exception 'Flip not accepted'; end if;
 select seed into strict v_seed from game_private.diamond_flip_seeds where flip_id=f.id;
 if encode(extensions.digest(v_seed,'sha256'),'hex')<>f.commitment then raise exception 'Fairness commitment mismatch'; end if;
 v_outcome:=case when (get_byte(extensions.hmac(convert_to('diamond-flip:v1:'||f.id||':'||f.client_seed,'UTF8'),v_seed,'sha256'),0)&1)=0 then 'heads' else 'tails' end;
 v_payout:=case when f.choice=v_outcome then 2*f.net_wager else 0 end;
 if f.independent_exposure is not null then
   perform 1 from game_private.stake_pools where id='general' for update;
 end if;
 update public.diamond_wallets set reserved_diamonds=reserved_diamonds-f.wager,available_diamonds=available_diamonds+v_payout,burned_diamonds=burned_diamonds+f.fee,updated_at=now() where user_id=f.user_id and reserved_diamonds>=f.wager;
 if not found then raise exception 'Wager backing missing'; end if;
 independent_pnl:=f.net_wager-v_payout;
 if f.independent_exposure is not null then
   funding:=game_private.stake_settle('diamond_flip',f.id,independent_pnl);
   independent_pnl:=funding.independent_pnl;
   general_pnl:=funding.general_pnl;
 end if;
 v_new_equity:=p.equity+independent_pnl;
 update public.diamond_flip_pool set equity=v_new_equity,exposure=exposure-coalesce(f.independent_exposure,f.net_wager),shares=case when v_new_equity=0 then 0 else shares end where id=1;
 if v_new_equity=0 then update public.diamond_flip_positions set shares=0 where shares>0; end if;
 insert into public.diamond_flip_ledger(user_id,operation_key,event_type,available_delta,reserved_delta,equity_delta,burned_delta,general_delta,details)
 values(f.user_id,'settlement:'||f.id,'settlement',v_payout,-f.wager,v_new_equity-p.equity,f.fee,general_pnl,jsonb_build_object('flip_id',f.id,'outcome',v_outcome,'net_wager',f.net_wager,'fee_bps',f.fee_bps,'fee',f.fee::text,'depleted',v_new_equity=0));
 -- Each whole-diamond manual profit allocation is bounded by its actual fractional gain.
 -- Dust stays invested. All redemptions use one fixed post-gain NAV, then update totals.
 if independent_pnl>0 then
 for q in select * from public.diamond_flip_positions where not auto_reinvest and shares>0 order by user_id for update loop
 v_profit:=div(independent_pnl::numeric*q.shares,p.shares)::bigint;
 if v_profit>0 then
 v_removed:=ceil(v_profit::numeric*p.shares/v_new_equity*1e30)/1e30;
 if v_removed>q.shares then raise exception 'Invalid profit redemption'; end if;
 update public.diamond_flip_positions set shares=shares-v_removed,claimable=claimable+v_profit where user_id=q.user_id;
 update public.diamond_flip_pool set equity=equity-v_profit,shares=shares-v_removed,claimable=claimable+v_profit where id=1;
 insert into public.diamond_flip_ledger(user_id,operation_key,event_type,equity_delta,claimable_delta,details)
 values(q.user_id,'profit:'||f.id,'profit_segregated',-v_profit,v_profit,jsonb_build_object('flip_id',f.id,'shares',v_removed::text));
 end if;
 end loop;
 end if;
 update public.diamond_flip_flips set last_attempt_at=clock_timestamp(),status='completed',outcome=v_outcome,payout=v_payout,seed_reveal=encode(v_seed,'hex'),completed_at=clock_timestamp(),last_error=null where id=f.id;
end $$;

create or replace function public.diamond_flip_snapshot(p_user uuid,p_testing boolean default false,p_page integer default 0) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,game_private as $$
declare p public.diamond_flip_pool%rowtype; q public.diamond_flip_positions%rowtype; c public.diamond_flip_config%rowtype; b bigint; s text; v_value bigint; v_ok boolean;
begin
 if p_user is null or p_page<0 or p_page>10000 then raise exception 'Invalid history page'; end if;
 select * into strict p from public.diamond_flip_pool where id=1;
 select * into strict c from public.diamond_flip_config where id=1;
 select * into q from public.diamond_flip_positions where user_id=p_user;
 select available_diamonds into b from public.diamond_wallets where user_id=p_user;
 v_ok:=game_private.diamond_flip_reconciled();
 s:=game_private.diamond_flip_state(p_testing and exists(select 1 from public.diamond_flip_testers where user_id=p_user));
 v_value:=case when p.shares>0 then floor(coalesce(q.shares,0)*p.equity/p.shares)::bigint else 0 end;
 return jsonb_build_object(
  'serverTime',statement_timestamp(),'state',case when s in ('live','testing') and not v_ok then 'paused' else s end,
  'launchAt',c.launch_at,'audience',c.audience,'availabilityVersion',c.availability_version,
  'isTester',exists(select 1 from public.diamond_flip_testers where user_id=p_user),
  'hasPaidMembership',exists(select 1 from public.user_subscriptions where user_id=p_user and status='active' and plan_id<>'free' and activated_at<=statement_timestamp() and expires_at>statement_timestamp()),
  'terms',jsonb_build_object('version',c.terms_version,'body',(select body from public.diamond_flip_terms where version=c.terms_version)),
  'termsAccepted',exists(select 1 from public.diamond_flip_terms_acceptances where user_id=p_user and version=c.terms_version),
  'minWager',c.min_wager::text,'maxWager',game_private.diamond_flip_max_wager(coalesce(b,0))::text,'wagerIncrement',c.wager_increment::text,'minDeposit',c.min_deposit::text,
  'availableDiamonds',coalesce(b,0)::text,'traderFeeBps',c.fee_bps,'claimFeeBps',c.claim_fee_bps,
  'totalBurned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger where user_id=p_user),
  'gameFeesBurned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger where user_id=p_user and event_type='settlement'),
  'globalStats',jsonb_build_object(
   'availableLiquidity',(p.equity::numeric+game_private.stake_general_allocation('diamond_flip'))::text,
   'legacyAvailableLiquidity',(p.equity-p.exposure)::text,
   'totalDiamondsWagered',(select wagered::text from game_private.diamond_flip_totals where id=1),
   'totalDiamondsBurned',(select burned::text from game_private.diamond_flip_totals where id=1)
  ),
  'pool',jsonb_build_object('equity',p.equity::text,'shares',p.shares::text,'exposure',p.exposure::text,'claimable',p.claimable::text,'withdrawals',p.withdrawals::text,'available',(p.equity-p.exposure)::text,'reconciled',v_ok,'providers',(select providers from game_private.diamond_flip_totals where id=1)),
  'position',jsonb_build_object('preferenceRevision',coalesce(q.preference_revision,1)::text,'feeRemainder',q.fee_remainder,'ownershipPercent',coalesce(round(q.shares*100/nullif(p.shares,0),4),0)::text,'value',v_value::text,'shares',coalesce(q.shares,0)::text,'autoReinvest',coalesce(q.auto_reinvest,true),'claimable',coalesce(q.claimable,0)::text,'deposited',coalesce(q.deposited,0)::text,'withdrawn',coalesce(q.withdrawn,0)::text,'claimed',coalesce(q.claimed,0)::text,'claimedNet',coalesce(q.claimed_net,0)::text,'claimFeesBurned',coalesce(q.claim_fees_burned,0)::text,'profitLoss',(v_value+coalesce(q.claimable,0)+coalesce(q.claimed_net,0)+coalesce(q.withdrawn,0)-coalesce(q.deposited,0))::text),
  'withdrawals',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'amount',w.amount::text,'status',case when w.last_error is not null then 'recoverable' when w.status='cooldown' and w.eligible_at<=statement_timestamp() then 'ready' else w.status end,'requested_at',w.requested_at,'eligible_at',w.eligible_at,'completed_at',w.completed_at,'last_error',w.last_error) order by w.requested_at desc) from (select * from public.diamond_flip_withdrawals where user_id=p_user order by requested_at desc limit 50 offset p_page*50) w),'[]'),
  'flips',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'status',f.status,'choice',f.choice,'outcome',f.outcome,'wager',f.wager::text,'fee',f.fee::text,'feeBps',f.fee_bps,'payout',f.payout::text,'commitment',f.commitment,'seed_reveal',f.seed_reveal,'client_seed',f.client_seed,'created_at',f.created_at,'last_error',f.last_error,'protocol',f.protocol_version,'receipt',f.accepted_receipt,'net_wager',f.net_wager::text) order by f.created_at desc) from (select * from public.diamond_flip_flips where user_id=p_user and status in ('accepted','completed') order by created_at desc,id desc limit 50 offset p_page*50) f),'[]'),
  'pendingFlips',coalesce((select jsonb_agg(id) from (select id from public.diamond_flip_flips where user_id=p_user and status='accepted' order by accepted_at desc limit 50) pending),'[]'),
  'history',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'event',l.event_type,'available',l.available_delta::text,'pool',l.equity_delta::text,'burn',l.burned_delta::text,'details',l.details,'created_at',l.created_at) order by l.created_at desc) from (select * from public.diamond_flip_ledger where user_id=p_user order by created_at desc,id desc limit 50 offset p_page*50) l),'[]')
 );
end $$;

do $$
begin
  if game_private.diamond_flip_reconciled() is distinct from true or
    game_private.diamond_flip_reconciled_deep() is distinct from true then
    raise exception 'Existing Diamond Flip pool does not reconcile';
  end if;
end
$$;

alter function public.stake_snapshot(uuid) rename to stake_snapshot_new_pools;
revoke all on function public.stake_snapshot_new_pools(uuid) from public,anon,authenticated,service_role;

create function public.stake_snapshot(p_user uuid)
returns jsonb language sql stable security definer set search_path = pg_catalog, public, game_private as $$
  select public.stake_snapshot_new_pools(p_user) || jsonb_build_object(
    'legacy',jsonb_build_object('liquidity',p.equity::text,'value',v.value,'protected',coalesce(q.claimable,0)::text,
      'pending', (select coalesce(sum(amount),0)::text from public.diamond_flip_withdrawals
        where user_id=p_user and status='cooldown'),
      'historicalNet', (v.value::numeric + coalesce(q.claimable,0) + coalesce(q.claimed_net,0)
        + coalesce(q.withdrawn,0) - coalesce(q.deposited,0))::text),
    'games',(select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'poolId',g.pool_id,'general',g.general_enabled)
      order by g.id),'[]') from game_private.stake_games g)
  ) from public.diamond_flip_pool p left join public.diamond_flip_positions q on q.user_id=p_user
    cross join lateral (select coalesce(div(q.shares*p.equity,nullif(p.shares,0)),0)::text value) v
    where p.id=1
$$;

create function public.stake_finalize_flip(p_user uuid,p_id uuid)
returns void language plpgsql security definer set search_path = pg_catalog, public, game_private as $$
begin
  if not exists(select 1 from public.diamond_flip_withdrawals where id=p_id and user_id=p_user)
    then raise exception 'Unstake request unavailable'; end if;
  perform game_private.diamond_flip_release(p_id);
end
$$;
revoke all on function public.stake_snapshot(uuid), public.stake_finalize_flip(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.stake_snapshot(uuid), public.stake_finalize_flip(uuid,uuid) to service_role;

commit;
