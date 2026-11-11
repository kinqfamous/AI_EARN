-- Version the approved short terms without overwriting historical acceptance rows.
-- The UI statistics are added to the existing authoritative snapshot RPC.
insert into public.diamond_flip_terms(version,body) values(
 '2026-11-10-v2',
$terms$Diamond Flip — Terms & Conditions

Please read before playing.

1. Gameplay: Choose Heads or Tails and wager diamonds. Each flip has a 50% chance of winning, with outcomes generated through a verifiable randomness system.

2. Wagers & Fees: A configurable trading fee (default 10%) is deducted from each wager and permanently burned at settlement. Fees are rounded down to whole diamonds. Winning pays twice the remaining wager; losing forfeits the entire original wager.

3. Example: A 10-diamond wager with a 10% fee burns 1 diamond. A win returns 18 diamonds in total; a loss returns 0. This example uses the default 10% rate; your current fee is shown in the wager quote.

4. Liquidity Pool: Users may provide diamonds to fund game payouts. Liquidity providers share pool profits and losses proportionally. Deposited funds and profits are not guaranteed.

5. Profits & Reinvestment: Providers can automatically reinvest profits or separate eligible profits for claiming. Profit claims may incur a configurable fee, shown before confirmation.

6. Liquidity Withdrawal: Adding and removing liquidity is free. Withdrawals require a minimum 24-hour waiting period and may take longer if funds are needed to cover outstanding game obligations.

7. Risk: You may lose your entire wager or liquidity contribution. There are no guaranteed earnings or returns.

8. Fair Play: Cheating, exploitation, or account manipulation is prohibited. AI EARN may restrict suspicious activity while preserving legitimate balances and claims.

9. Changes: AI EARN may update fees, limits, and game rules. Changes apply to future transactions and do not alter previously accepted wagers.

10. Acceptance: By continuing, you confirm that you are legally eligible to participate, understand the risks, and agree to these terms.

Play responsibly. Only wager diamonds you can afford to lose.$terms$
) on conflict(version) do nothing;

update public.diamond_flip_config
set terms_version='2026-11-10-v2',updated_at=clock_timestamp()
where id=1 and terms_version<>'2026-11-10-v2';

-- Enabling auto-reinvestment adds future pool exposure, so it also requires the
-- current versioned risk acceptance. Turning it off and withdrawals remain available.
create or replace function public.diamond_flip_liquidity(p_user uuid,p_key uuid,p_action text,p_amount bigint default 0,p_auto boolean default true,p_allow boolean default false,p_testing boolean default false) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare p public.diamond_flip_pool%rowtype; q public.diamond_flip_positions%rowtype; l public.diamond_flip_ledger%rowtype; v_shares numeric; b bigint; w public.diamond_flip_withdrawals%rowtype; t timestamptz; v_amount bigint; d jsonb;
begin
 if p_user is null or p_key is null or p_action is null or p_action not in ('deposit','withdraw','claim','mode') or p_auto is null or p_amount is null then raise exception 'Invalid liquidity request'; end if;
 select * into strict p from public.diamond_flip_pool where id=1 for update;
 if not game_private.diamond_flip_reconciled() then raise exception 'Pool reconciliation failed'; end if;
 d:=jsonb_build_object('action',p_action,'amount',p_amount::text,'auto',p_auto);
 select * into l from public.diamond_flip_ledger where user_id=p_user and operation_key='liquidity:'||p_key;
 if found then if l.details->'request' is distinct from d then raise exception 'Idempotency key conflict'; end if; return l.details; end if;
 if p_action='deposit' then
  perform game_private.diamond_flip_entry_guard(p_user,p_allow,p_testing);
  if p_amount<(select min_deposit from public.diamond_flip_config where id=1) or p_amount>1000000000000 then raise exception 'Invalid deposit'; end if;
  insert into public.diamond_flip_positions(user_id,auto_reinvest) values(p_user,p_auto) on conflict do nothing;
 elsif p_action='mode' and p_auto and not exists(select 1 from public.diamond_flip_terms_acceptances a join public.diamond_flip_config c on c.terms_version=a.version where a.user_id=p_user and c.id=1) then
  raise exception 'Current Diamond Flip terms required';
 end if;
 select * into strict q from public.diamond_flip_positions where user_id=p_user for update;
 if p_action<>'claim' and p.exposure>0 then raise exception 'Accepted flips must settle before liquidity or mode changes. Please retry shortly.'; end if;
 select available_diamonds into strict b from public.diamond_wallets where user_id=p_user for update;
 if p_action='deposit' then
  if b<p_amount then raise exception 'Insufficient available diamonds'; end if;
  v_shares:=case when p.shares=0 then p_amount::numeric else trunc(p_amount::numeric*p.shares/p.equity,30) end;
  if v_shares<=0 then raise exception 'Deposit too small for current share price'; end if;
  update public.diamond_wallets set available_diamonds=available_diamonds-p_amount,updated_at=now() where user_id=p_user;
  update public.diamond_flip_pool set equity=equity+p_amount,shares=shares+v_shares where id=1;
  update public.diamond_flip_positions set shares=shares+v_shares,deposited=deposited+p_amount,auto_reinvest=p_auto where user_id=p_user;
  insert into public.diamond_flip_ledger(user_id,operation_key,event_type,available_delta,equity_delta,details) values(p_user,'liquidity:'||p_key,'deposit',-p_amount,p_amount,jsonb_build_object('request',d,'shares',v_shares::text));
 elsif p_action='withdraw' then
  v_amount:=p_amount;
  if p.shares=0 or q.shares=0 or v_amount<=0 or v_amount>floor(q.shares*p.equity/p.shares) then raise exception 'Withdrawal exceeds current position value'; end if;
  v_shares:=case when v_amount=floor(q.shares*p.equity/p.shares) then q.shares else ceil(v_amount::numeric*p.shares/p.equity*1e30)/1e30 end;
  if v_shares>q.shares or p.equity-v_amount<p.exposure then raise exception 'Liquidity is backing accepted flips. Please retry shortly.'; end if;
  if v_shares=p.shares and v_amount<>p.equity then raise exception 'Last provider must withdraw the full remaining pool value'; end if;
  t:=clock_timestamp();
  insert into public.diamond_flip_withdrawals(user_id,idempotency_key,shares,amount,requested_at,eligible_at) values(p_user,p_key,v_shares,v_amount,t,t+interval '24 hours') returning * into w;
  update public.diamond_flip_positions set shares=shares-v_shares,withdrawn=withdrawn+v_amount where user_id=p_user;
  update public.diamond_flip_pool set equity=equity-v_amount,shares=shares-v_shares,withdrawals=withdrawals+v_amount where id=1;
  insert into public.diamond_flip_ledger(user_id,operation_key,event_type,equity_delta,withdrawal_delta,details) values(p_user,'liquidity:'||p_key,'withdrawal_reserved',-v_amount,v_amount,jsonb_build_object('request',d,'withdrawal_id',w.id));
  insert into public.user_notifications(id,recipient_user_id,title,message) values(w.id,p_user,'Liquidity withdrawal in cooldown','Your free liquidity withdrawal is reserved. Earliest release: '||w.eligible_at||'. Processing may occur after that time.');
 elsif p_action='claim' then raise exception 'Claim preview required';
 else
  update public.diamond_flip_positions set auto_reinvest=p_auto where user_id=p_user;
  insert into public.diamond_flip_ledger(user_id,operation_key,event_type,details) values(p_user,'liquidity:'||p_key,'mode',jsonb_build_object('request',d,'previous_auto',q.auto_reinvest));
 end if;
 return (select details from public.diamond_flip_ledger where user_id=p_user and operation_key='liquidity:'||p_key);
end $$;

create or replace function public.diamond_flip_snapshot(p_user uuid,p_testing boolean default false,p_page integer default 0) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare p public.diamond_flip_pool%rowtype; q public.diamond_flip_positions%rowtype; c public.diamond_flip_config%rowtype; b bigint; s text; v_value bigint; v_ok boolean;
begin
 if p_user is null or p_page<0 or p_page>10000 then raise exception 'Invalid history page'; end if;
 select * into strict p from public.diamond_flip_pool where id=1 for share;
 select * into strict c from public.diamond_flip_config where id=1;
 select * into q from public.diamond_flip_positions where user_id=p_user;
 select available_diamonds into b from public.diamond_wallets where user_id=p_user;
 v_ok:=game_private.diamond_flip_reconciled();
 s:=game_private.diamond_flip_state(p_testing and exists(select 1 from public.diamond_flip_testers where user_id=p_user));
 v_value:=case when p.shares>0 then floor(coalesce(q.shares,0)*p.equity/p.shares)::bigint else 0 end;
 return jsonb_build_object(
  'serverTime',clock_timestamp(),'state',case when s in ('live','testing') and not v_ok then 'paused' else s end,
  'launchAt',c.launch_at,'audience',c.audience,'availabilityVersion',c.availability_version,
  'isTester',exists(select 1 from public.diamond_flip_testers where user_id=p_user),
  'hasPaidMembership',exists(select 1 from public.user_subscriptions where user_id=p_user and status='active' and plan_id<>'free' and activated_at<=clock_timestamp() and expires_at>clock_timestamp()),
  'terms',jsonb_build_object('version',c.terms_version,'body',(select body from public.diamond_flip_terms where version=c.terms_version)),
  'termsAccepted',exists(select 1 from public.diamond_flip_terms_acceptances where user_id=p_user and version=c.terms_version),
  'minWager',c.min_wager::text,'maxWager',game_private.diamond_flip_max_wager(coalesce(b,0))::text,'wagerIncrement',c.wager_increment::text,'minDeposit',c.min_deposit::text,
  'availableDiamonds',coalesce(b,0)::text,'traderFeeBps',c.fee_bps,'claimFeeBps',c.claim_fee_bps,
  'totalBurned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger where user_id=p_user),
  'gameFeesBurned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger where user_id=p_user and event_type='settlement'),
  'globalStats',jsonb_build_object(
   'availableLiquidity',(p.equity-p.exposure)::text,
   'totalDiamondsWagered',(select coalesce(sum(wager),0)::text from public.diamond_flip_flips where status in ('accepted','completed')),
   'totalDiamondsBurned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger where event_type='settlement')
  ),
  'pool',jsonb_build_object('equity',p.equity::text,'shares',p.shares::text,'exposure',p.exposure::text,'claimable',p.claimable::text,'withdrawals',p.withdrawals::text,'available',(p.equity-p.exposure)::text,'reconciled',v_ok,'providers',(select count(*) from public.diamond_flip_positions where shares>0)),
  'position',jsonb_build_object('ownershipPercent',coalesce(round(q.shares*100/nullif(p.shares,0),4),0)::text,'value',v_value::text,'shares',coalesce(q.shares,0)::text,'autoReinvest',coalesce(q.auto_reinvest,true),'claimable',coalesce(q.claimable,0)::text,'deposited',coalesce(q.deposited,0)::text,'withdrawn',coalesce(q.withdrawn,0)::text,'claimed',coalesce(q.claimed,0)::text,'claimedNet',coalesce(q.claimed_net,0)::text,'claimFeesBurned',coalesce(q.claim_fees_burned,0)::text,'profitLoss',(v_value+coalesce(q.claimable,0)+coalesce(q.claimed_net,0)+coalesce(q.withdrawn,0)-coalesce(q.deposited,0))::text),
  'withdrawals',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'amount',w.amount::text,'status',case when w.last_error is not null then 'recoverable' when w.status='cooldown' and w.eligible_at<=clock_timestamp() then 'ready' else w.status end,'requested_at',w.requested_at,'eligible_at',w.eligible_at,'completed_at',w.completed_at,'last_error',w.last_error) order by w.requested_at desc) from (select * from public.diamond_flip_withdrawals where user_id=p_user order by requested_at desc limit 50 offset p_page*50) w),'[]'),
  'flips',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'status',f.status,'choice',f.choice,'outcome',f.outcome,'wager',f.wager::text,'fee',f.fee::text,'feeBps',f.fee_bps,'payout',f.payout::text,'commitment',f.commitment,'seed_reveal',f.seed_reveal,'client_seed',f.client_seed,'created_at',f.created_at,'last_error',f.last_error) order by f.created_at desc) from (select * from public.diamond_flip_flips where user_id=p_user and status in ('accepted','completed') order by created_at desc,id desc limit 50 offset p_page*50) f),'[]'),
  'pendingFlips',coalesce((select jsonb_agg(id) from (select id from public.diamond_flip_flips where user_id=p_user and status='accepted' order by accepted_at desc limit 50) pending),'[]'),
  'history',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'event',l.event_type,'available',l.available_delta::text,'pool',l.equity_delta::text,'burn',l.burned_delta::text,'details',l.details,'created_at',l.created_at) order by l.created_at desc) from (select * from public.diamond_flip_ledger where user_id=p_user order by created_at desc,id desc limit 50 offset p_page*50) l),'[]')
 );
end $$;
