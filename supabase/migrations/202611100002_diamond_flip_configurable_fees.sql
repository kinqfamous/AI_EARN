-- Additive local fee update. No remote database has been modified.
-- Rates are integer basis points; all actual fees round DOWN per transaction.
alter table public.diamond_flip_config drop constraint diamond_flip_config_fee_bps_check;
alter table public.diamond_flip_config add constraint diamond_flip_trader_fee_range check(fee_bps between 0 and 9900);
alter table public.diamond_flip_config add column claim_fee_bps integer not null default 1000 check(claim_fee_bps between 0 and 10000);
alter table public.diamond_flip_config add column claim_fee_version uuid not null default gen_random_uuid();
alter table public.diamond_flip_flips add column fee_bps integer not null default 1000 check(fee_bps between 0 and 9900);
alter table public.diamond_flip_positions add column claimed_net bigint not null default 0 check(claimed_net>=0);
alter table public.diamond_flip_positions add column claim_fees_burned bigint not null default 0 check(claim_fees_burned>=0);
update public.diamond_flip_positions set claimed_net=claimed;

-- Replace only the fixed-10% amount constraint and settlement-only burn restriction.
do $$ declare r record; begin
 for r in select conname from pg_constraint where conrelid='public.diamond_flip_flips'::regclass and contype='c' and pg_get_constraintdef(oid) like '%net_wager%' and pg_get_constraintdef(oid) like '%fee%' loop
 execute format('alter table public.diamond_flip_flips drop constraint %I',r.conname);
 end loop;
 for r in select conname from pg_constraint where conrelid='public.diamond_flip_ledger'::regclass and contype='c' and pg_get_constraintdef(oid) like '%event_type%' loop
 execute format('alter table public.diamond_flip_ledger drop constraint %I',r.conname);
 end loop;
end $$;
alter table public.diamond_flip_flips add constraint diamond_flip_fee_snapshot_amounts check(wager is null or (wager>0 and wager%10=0 and fee=floor(wager::numeric*fee_bps/10000)::bigint and net_wager=wager-fee and net_wager>0));
alter table public.diamond_flip_ledger add constraint diamond_flip_event_types check(event_type in ('deposit','wager','settlement','profit_segregated','withdrawal_reserved','withdrawal_completed','claim','mode','profit_claim'));
alter table public.diamond_flip_ledger add constraint diamond_flip_burn_sources check(burned_delta=0 or event_type in ('settlement','profit_claim'));

create function game_private.diamond_flip_fee(p_amount bigint,p_bps integer) returns bigint
language plpgsql immutable set search_path=pg_catalog as $$
begin
 if p_amount is null or p_amount<0 or p_bps is null or p_bps not between 0 and 10000 then raise exception 'Invalid fee calculation'; end if;
 return floor(p_amount::numeric*p_bps/10000)::bigint;
end $$;
create function game_private.diamond_flip_fee_snapshot_guard() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
 if old.status in ('accepted','completed') and (new.wager,new.fee,new.fee_bps,new.net_wager) is distinct from (old.wager,old.fee,old.fee_bps,old.net_wager) then raise exception 'Accepted fee snapshot is immutable'; end if;
 return new;
end $$;
create trigger diamond_flip_fee_snapshot_immutable before update on public.diamond_flip_flips for each row execute function game_private.diamond_flip_fee_snapshot_guard();

create table public.diamond_flip_claims (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references public.diamond_flip_positions(user_id),
 gross bigint not null check(gross>0), fee_bps integer not null check(fee_bps between 0 and 10000),
 fee bigint not null check(fee>=0), net bigint not null check(net>=0), fee_version uuid not null,
 created_at timestamptz not null default clock_timestamp(), expires_at timestamptz not null,
 completed_at timestamptz,
 check(fee=floor(gross::numeric*fee_bps/10000)::bigint and gross=net+fee),
 check(expires_at>created_at), check(completed_at is null or completed_at>=created_at)
);
create index diamond_flip_claims_user on public.diamond_flip_claims(user_id,created_at desc,id desc);
-- One pending quote per user prevents unbounded preview creation; expired/stale quotes are replaced.
create unique index diamond_flip_one_claim_quote on public.diamond_flip_claims(user_id) where completed_at is null;
alter table public.diamond_flip_claims enable row level security;
revoke all on public.diamond_flip_claims from public,anon,authenticated,service_role;
grant select on public.diamond_flip_claims to service_role;

create function game_private.diamond_flip_claim_result(c public.diamond_flip_claims) returns jsonb
language sql immutable set search_path=pg_catalog as $$
 select jsonb_build_object('id',c.id,'gross',c.gross::text,'feeBps',c.fee_bps,'fee',c.fee::text,'net',c.net::text,'expiresAt',c.expires_at,'completedAt',c.completed_at)
$$;
create function public.diamond_flip_claim_preview(p_user uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; q public.diamond_flip_positions%rowtype; v public.diamond_flip_claims%rowtype; f bigint; t timestamptz;
begin
 perform 1 from public.diamond_flip_pool where id=1 for update;
 if not game_private.diamond_flip_reconciled() then raise exception 'Pool reconciliation failed'; end if;
 select * into strict c from public.diamond_flip_config where id=1;
 select * into q from public.diamond_flip_positions where user_id=p_user for update;
 if not found or q.claimable<=0 then raise exception 'No claimable profits'; end if;
 select * into v from public.diamond_flip_claims where user_id=p_user and completed_at is null for update;
 if found and v.gross=q.claimable and v.fee_version=c.claim_fee_version and v.expires_at>clock_timestamp() then return game_private.diamond_flip_claim_result(v); end if;
 -- Unaccepted previews hold no money and are safe to replace; completed records are immutable.
 delete from public.diamond_flip_claims where user_id=p_user and completed_at is null;
 t:=clock_timestamp(); f:=game_private.diamond_flip_fee(q.claimable,c.claim_fee_bps);
 insert into public.diamond_flip_claims(user_id,gross,fee_bps,fee,net,fee_version,created_at,expires_at)
 values(p_user,q.claimable,c.claim_fee_bps,f,q.claimable-f,c.claim_fee_version,t,t+interval '5 minutes') returning * into v;
 return game_private.diamond_flip_claim_result(v);
end $$;
create function public.diamond_flip_claim(p_user uuid,p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; q public.diamond_flip_positions%rowtype; v public.diamond_flip_claims%rowtype;
begin
 perform 1 from public.diamond_flip_pool where id=1 for update;
 select * into v from public.diamond_flip_claims where id=p_id and user_id=p_user for update;
 if not found then raise exception 'Claim preview expired. Please review a fresh confirmation.'; end if;
 -- Completed retries must return the stored result, regardless of later settings/balances.
 if v.completed_at is not null then return game_private.diamond_flip_claim_result(v); end if;
 if not game_private.diamond_flip_reconciled() then raise exception 'Pool reconciliation failed'; end if;
 select * into strict c from public.diamond_flip_config where id=1;
 select * into strict q from public.diamond_flip_positions where user_id=p_user for update;
 if v.expires_at<=clock_timestamp() or v.fee_version<>c.claim_fee_version or v.fee_bps<>c.claim_fee_bps or v.gross<>q.claimable then raise exception 'Claim preview changed. Please review a fresh confirmation.'; end if;
 update public.diamond_wallets set available_diamonds=available_diamonds+v.net,burned_diamonds=burned_diamonds+v.fee,updated_at=now() where user_id=p_user;
 if not found then raise exception 'Claim wallet missing'; end if;
 update public.diamond_flip_positions set claimable=claimable-v.gross,claimed=claimed+v.gross,claimed_net=claimed_net+v.net,claim_fees_burned=claim_fees_burned+v.fee where user_id=p_user;
 update public.diamond_flip_pool set claimable=claimable-v.gross where id=1;
 insert into public.diamond_flip_ledger(user_id,operation_key,event_type,available_delta,claimable_delta,burned_delta,details)
 values(p_user,'claim:'||v.id,'profit_claim',v.net,-v.gross,v.fee,jsonb_build_object('claim_id',v.id,'gross',v.gross::text,'fee_bps',v.fee_bps,'fee',v.fee::text,'net',v.net::text));
 update public.diamond_flip_claims set completed_at=clock_timestamp() where id=v.id returning * into v;
 return game_private.diamond_flip_claim_result(v);
end $$;
create function game_private.diamond_flip_claim_guard() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
 if old.completed_at is not null then raise exception 'Completed claim is immutable'; end if;
 if tg_op='UPDATE' and (new.id,new.user_id,new.gross,new.fee_bps,new.fee,new.net,new.fee_version,new.created_at,new.expires_at) is distinct from (old.id,old.user_id,old.gross,old.fee_bps,old.fee,old.net,old.fee_version,old.created_at,old.expires_at) then raise exception 'Claim quote is immutable'; end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;
create trigger diamond_flip_claim_immutable before update or delete on public.diamond_flip_claims for each row execute function game_private.diamond_flip_claim_guard();

-- This monotonic integer search uses the actual rounded fee, rather than the old 90% inversion.
create or replace function game_private.diamond_flip_max_wager(p_balance bigint) returns bigint
language plpgsql stable set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; p public.diamond_flip_pool%rowtype; lo bigint:=0; hi bigint; mid bigint; w bigint; n bigint; budget numeric;
begin
 select * into strict c from public.diamond_flip_config where id=1;
 select * into strict p from public.diamond_flip_pool where id=1;
 if p_balance is null or p_balance<=0 or p.equity<c.min_pool then return 0; end if;
 budget:=least(floor(p.equity::numeric*c.single_risk_bps/10000),floor(p.equity::numeric*c.combined_risk_bps/10000)-p.exposure,p.equity-p.exposure);
 if budget<=0 then return 0; end if;
 hi:=least(c.max_wager,p_balance)/c.wager_increment;
 while lo<hi loop
 mid:=(lo+hi+1)/2; w:=mid*c.wager_increment; n:=w-game_private.diamond_flip_fee(w,c.fee_bps);
 if n>0 and n<=budget and p.equity::numeric+n<=9223372036854775807 and p_balance::numeric-w+2*n<=9223372036854775807 then lo:=mid; else hi:=mid-1; end if;
 end loop;
 w:=lo*c.wager_increment;
 return case when w<c.min_wager then 0 else w end;
end $$;

-- Replace the service RPC with a backwards-compatible optional confirmation snapshot.
drop function public.diamond_flip_accept(uuid,uuid,bigint,text,text,boolean,boolean);
create or replace function public.diamond_flip_accept(p_user uuid,p_id uuid,p_wager bigint,p_choice text,p_client_seed text,p_allow boolean,p_testing boolean default false,p_expected_fee_bps integer default null) returns uuid
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare f public.diamond_flip_flips%rowtype; c public.diamond_flip_config%rowtype; b bigint; v_max bigint; v_fee bigint;
begin
 perform 1 from public.diamond_flip_pool where id=1 for update;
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
 select available_diamonds into b from public.diamond_wallets where user_id=p_user for update;
 if b is null or b<p_wager then raise exception 'Insufficient available diamonds'; end if;
 v_max:=game_private.diamond_flip_max_wager(b);
 if p_wager>v_max then raise exception 'Your wager exceeds the available pool risk limit. Please reduce your stake.' using detail='Maximum available wager: '||v_max||' diamonds.'; end if;
 update public.diamond_wallets set available_diamonds=available_diamonds-p_wager,reserved_diamonds=reserved_diamonds+p_wager,updated_at=now() where user_id=p_user;
 update public.diamond_flip_pool set exposure=exposure+(p_wager-v_fee) where id=1;
 update public.diamond_flip_flips set status='accepted',wager=p_wager,fee=v_fee,fee_bps=c.fee_bps,net_wager=p_wager-v_fee,choice=p_choice,client_seed=p_client_seed,terms_version=c.terms_version,accepted_at=clock_timestamp() where id=f.id;
 insert into public.diamond_flip_ledger(user_id,operation_key,event_type,available_delta,reserved_delta,details) values(p_user,'wager:'||f.id,'wager',-p_wager,p_wager,jsonb_build_object('flip_id',f.id,'fee_bps',c.fee_bps,'fee',v_fee::text));
 return f.id;
end $$;
create or replace function public.diamond_flip_finalize(p_id uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public,extensions,game_private as $$
declare f public.diamond_flip_flips%rowtype; p public.diamond_flip_pool%rowtype; v_seed bytea; v_outcome text; v_payout bigint; q record; v_profit bigint; v_new_equity bigint; v_removed numeric; v_fraction numeric;
begin
 select * into strict p from public.diamond_flip_pool where id=1 for update;
 select * into strict f from public.diamond_flip_flips where id=p_id for update;
 if f.status='completed' then return; end if;
 if f.status<>'accepted' then raise exception 'Flip not accepted'; end if;
 select seed into strict v_seed from game_private.diamond_flip_seeds where flip_id=f.id;
 if encode(extensions.digest(v_seed,'sha256'),'hex')<>f.commitment then raise exception 'Fairness commitment mismatch'; end if;
 v_outcome:=case when (get_byte(extensions.hmac(convert_to('diamond-flip:v1:'||f.id||':'||f.client_seed,'UTF8'),v_seed,'sha256'),0)&1)=0 then 'heads' else 'tails' end;
 v_payout:=case when f.choice=v_outcome then 2*f.net_wager else 0 end;
 update public.diamond_wallets set reserved_diamonds=reserved_diamonds-f.wager,available_diamonds=available_diamonds+v_payout,burned_diamonds=burned_diamonds+f.fee,updated_at=now() where user_id=f.user_id and reserved_diamonds>=f.wager;
 if not found then raise exception 'Wager backing missing'; end if;
 v_new_equity:=p.equity+case when v_payout>0 then -f.net_wager else f.net_wager end;
 update public.diamond_flip_pool set equity=v_new_equity,exposure=exposure-f.net_wager,shares=case when v_new_equity=0 then 0 else shares end where id=1;
 if v_new_equity=0 then update public.diamond_flip_positions set shares=0 where shares>0; end if;
 insert into public.diamond_flip_ledger(user_id,operation_key,event_type,available_delta,reserved_delta,equity_delta,burned_delta,details)
 values(f.user_id,'settlement:'||f.id,'settlement',v_payout,-f.wager,v_new_equity-p.equity,f.fee,jsonb_build_object('flip_id',f.id,'outcome',v_outcome,'net_wager',f.net_wager,'fee_bps',f.fee_bps,'fee',f.fee::text,'depleted',v_new_equity=0));
 -- Each whole-diamond manual profit allocation is bounded by its actual fractional gain.
 -- Dust stays invested. All redemptions use one fixed post-gain NAV, then update totals.
 if v_payout=0 then
 for q in select * from public.diamond_flip_positions where not auto_reinvest and shares>0 order by user_id for update loop
 v_profit:=floor(f.net_wager::numeric*q.shares/p.shares)::bigint;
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
 update public.diamond_flip_flips set status='completed',outcome=v_outcome,payout=v_payout,seed_reveal=encode(v_seed,'hex'),completed_at=clock_timestamp(),last_error=null where id=f.id;
end $$;

create or replace function public.diamond_flip_liquidity(p_user uuid,p_key uuid,p_action text,p_amount bigint default 0,p_auto boolean default true,p_allow boolean default false,p_testing boolean default false) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare p public.diamond_flip_pool%rowtype; q public.diamond_flip_positions%rowtype; l public.diamond_flip_ledger%rowtype; v_shares numeric; b bigint; w public.diamond_flip_withdrawals%rowtype; t timestamptz; v_amount bigint; d jsonb;
begin
 if p_user is null or p_key is null or p_action is null or p_action not in ('deposit','withdraw','claim','mode') or p_auto is null or p_amount is null then raise exception 'Invalid liquidity request'; end if;
 select * into strict p from public.diamond_flip_pool where id=1 for update;
 if not game_private.diamond_flip_reconciled() then raise exception 'Pool reconciliation failed'; end if;
 d:=jsonb_build_object('action',p_action,'amount',p_amount::text,'auto',p_auto);
 select * into l from public.diamond_flip_ledger where user_id=p_user and operation_key='liquidity:'||p_key;
 if found then
 if l.details->'request' is distinct from d then raise exception 'Idempotency key conflict'; end if;
 return l.details;
 end if;
 if p_action='deposit' then
 perform game_private.diamond_flip_entry_guard(p_user,p_allow,p_testing);
 if p_amount<(select min_deposit from public.diamond_flip_config where id=1) or p_amount>1000000000000 then raise exception 'Invalid deposit'; end if;
 insert into public.diamond_flip_positions(user_id,auto_reinvest) values(p_user,p_auto) on conflict do nothing;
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
 elsif p_action='claim' then
 raise exception 'Claim preview required';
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
 -- Coherent snapshot against all pool and wallet mutations performed by this game.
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
 'pool',jsonb_build_object('equity',p.equity::text,'shares',p.shares::text,'exposure',p.exposure::text,'claimable',p.claimable::text,'withdrawals',p.withdrawals::text,'available',(p.equity-p.exposure)::text,'reconciled',v_ok,'providers',(select count(*) from public.diamond_flip_positions where shares>0)),
 'position',jsonb_build_object('ownershipPercent',coalesce(round(q.shares*100/nullif(p.shares,0),4),0)::text,'value',v_value::text,'shares',coalesce(q.shares,0)::text,'autoReinvest',coalesce(q.auto_reinvest,true),'claimable',coalesce(q.claimable,0)::text,'deposited',coalesce(q.deposited,0)::text,'withdrawn',coalesce(q.withdrawn,0)::text,'claimed',coalesce(q.claimed,0)::text,'claimedNet',coalesce(q.claimed_net,0)::text,'claimFeesBurned',coalesce(q.claim_fees_burned,0)::text,'profitLoss',(v_value+coalesce(q.claimable,0)+coalesce(q.claimed_net,0)+coalesce(q.withdrawn,0)-coalesce(q.deposited,0))::text),
 'withdrawals',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'amount',w.amount::text,'status',case when w.last_error is not null then 'recoverable' when w.status='cooldown' and w.eligible_at<=clock_timestamp() then 'ready' else w.status end,'requested_at',w.requested_at,'eligible_at',w.eligible_at,'completed_at',w.completed_at,'last_error',w.last_error) order by w.requested_at desc) from (select * from public.diamond_flip_withdrawals where user_id=p_user order by requested_at desc limit 50 offset p_page*50) w),'[]'),
 'flips',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'status',f.status,'choice',f.choice,'outcome',f.outcome,'wager',f.wager::text,'fee',f.fee::text,'feeBps',f.fee_bps,'payout',f.payout::text,'commitment',f.commitment,'seed_reveal',f.seed_reveal,'client_seed',f.client_seed,'created_at',f.created_at,'last_error',f.last_error) order by f.created_at desc) from (select * from public.diamond_flip_flips where user_id=p_user and status in ('accepted','completed') order by created_at desc,id desc limit 50 offset p_page*50) f),'[]'),
 'pendingFlips',coalesce((select jsonb_agg(id) from (select id from public.diamond_flip_flips where user_id=p_user and status='accepted' order by accepted_at desc limit 50) pending),'[]'),
 'history',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'event',l.event_type,'available',l.available_delta::text,'pool',l.equity_delta::text,'burn',l.burned_delta::text,'details',l.details,'created_at',l.created_at) order by l.created_at desc) from (select * from public.diamond_flip_ledger where user_id=p_user order by created_at desc,id desc limit 50 offset p_page*50) l),'[]')
 );
end $$;
create or replace function public.diamond_flip_admin(p_actor uuid,p_values jsonb default null,p_reason text default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; n public.diamond_flip_config%rowtype; p public.diamond_flip_pool%rowtype;
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 select * into strict p from public.diamond_flip_pool where id=1 for update;
 select * into strict c from public.diamond_flip_config where id=1 for update;
 if p_values is not null then
 if length(btrim(coalesce(p_reason,'')))<8 or jsonb_typeof(p_values)<>'object' or exists(select 1 from jsonb_object_keys(p_values) k where k not in ('state','visible','armed','launch_at','readiness_approved','audience','min_wager','max_wager','wager_increment','min_deposit','min_pool','single_risk_bps','combined_risk_bps','fee_bps','claim_fee_bps')) then raise exception 'Invalid configuration or audit reason'; end if;
 if exists(select 1 from jsonb_each(p_values) v where v.key in ('fee_bps','claim_fee_bps') and (jsonb_typeof(v.value)<>'number' or v.value::text !~ '^[0-9]+$')) then raise exception 'Fee rates must be integer basis points'; end if;
 if (p_values ? 'fee_bps' and (p_values->>'fee_bps')::numeric>9900) or (p_values ? 'claim_fee_bps' and (p_values->>'claim_fee_bps')::numeric>10000) then raise exception 'Fee rate out of range'; end if;
 select * into n from jsonb_populate_record(c,p_values);
 if n.fee_bps not between 0 and 9900 or n.claim_fee_bps not between 0 and 10000 then raise exception 'Fee rate out of range'; end if;
 if p.exposure>floor(p.equity::numeric*n.combined_risk_bps/10000) or exists(select 1 from public.diamond_flip_flips where status='accepted' and net_wager>floor(p.equity::numeric*n.single_risk_bps/10000)) then raise exception 'Settings must preserve accepted exposure backing'; end if;
 update public.diamond_flip_config set fee_bps=n.fee_bps,claim_fee_bps=n.claim_fee_bps,claim_fee_version=case when n.claim_fee_bps<>c.claim_fee_bps then gen_random_uuid() else c.claim_fee_version end,state=n.state,visible=n.visible,armed=n.armed,launch_at=n.launch_at,readiness_approved=n.readiness_approved,audience=n.audience,min_wager=n.min_wager,max_wager=n.max_wager,wager_increment=n.wager_increment,min_deposit=n.min_deposit,min_pool=n.min_pool,single_risk_bps=n.single_risk_bps,combined_risk_bps=n.combined_risk_bps,
 availability_version=case when (n.launch_at,n.armed,n.visible,n.state) is distinct from (c.launch_at,c.armed,c.visible,c.state) then gen_random_uuid() else c.availability_version end,updated_at=clock_timestamp() where id=1 returning * into n;
 update public.earn_activities set enabled=n.visible and n.state<>'hidden' where id='diamond_flip';
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,old_values,new_values) values(p_actor,'super_admin','diamond_flip_config','diamond_flip','1',p_reason,to_jsonb(c),to_jsonb(n));
 c:=n;
 end if;
 return jsonb_build_object('config',to_jsonb(c),'pool',jsonb_build_object('equity',p.equity::text,'exposure',p.exposure::text,'claimable',p.claimable::text,'withdrawals',p.withdrawals::text,'shares',p.shares::text),
 'state',game_private.diamond_flip_state(false),'reconciled',game_private.diamond_flip_reconciled(),
 'burned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger),
 'traderBurned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger where event_type='settlement'),
 'claimBurned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger where event_type='profit_claim'),
 'netPoolResult',(select coalesce(sum(equity_delta),0)::text from public.diamond_flip_ledger where event_type='settlement'),
 'providers',(select count(*) from public.diamond_flip_positions where shares>0),
 'pendingFlips',(select count(*) from public.diamond_flip_flips where status='accepted'),
 'failedFlips',(select count(*) from public.diamond_flip_flips where last_error is not null),
 'withdrawalTotals',(select jsonb_build_object('cooldowns',count(*) filter(where status='cooldown' and eligible_at>clock_timestamp()),'eligible',count(*) filter(where status='cooldown' and eligible_at<=clock_timestamp()),'recoverable',count(*) filter(where last_error is not null),'completed',count(*) filter(where status='completed')) from public.diamond_flip_withdrawals),
 'withdrawals',coalesce((select jsonb_agg(to_jsonb(w)) from (select id,user_id,amount::text,status,requested_at,eligible_at,completed_at,attempts,last_error from public.diamond_flip_withdrawals order by requested_at desc limit 100) w),'[]'),
 'audit',coalesce((select jsonb_agg(to_jsonb(a)) from (select action_type,reason,created_at from public.admin_audit_logs where action_type like 'diamond_flip_%' order by created_at desc limit 50) a),'[]'));
end $$;

insert into public.diamond_flip_terms(version,body) values('2026-11-10-fees-v2',
 'Choose Heads or Tails. The current admin-configured trader fee is charged once on your original wager and permanently burned at settlement. Fees round down to whole diamonds per transaction. Wagers remain in configured increments divisible by 10. Your net wager is your original wager minus its fee. A win pays twice the net wager and costs the pool the net wager; a loss adds the net wager to the pool. At the default 10%, a wager of 10 burns 1 and can pay 18. Each accepted flip retains its original fee snapshot. You may lose your full wager. Liquidity shares bear proportional gains and losses, with zero theoretical expected game profit and no guaranteed principal, APY or profit. Adding and removing liquidity, compounding and mode changes are free. Manual-mode realized whole-diamond profits are segregated; no claim fee is charged at segregation. Claiming realized profits incurs the current configurable claim fee (default 10%), rounded down, with the exact gross, burn and net wallet credit shown before confirmation. A changed fee or claimable balance requires a new confirmation. Compounded profits are not subject to claim fees unless actually segregated and claimed. Pool risk limits can restrict wagers. Safely reserved liquidity withdrawals require a minimum 24-hour server-timed cooldown; accepted flip obligations can delay reservation. Subscriber restrictions and pauses block new participation but do not forfeit existing claims or withdrawals. Technical errors are safely retried without duplicate payment.');
update public.diamond_flip_config set terms_version='2026-11-10-fees-v2';

create or replace function public.get_public_diamond_totals()
returns jsonb language sql stable security definer set search_path='' as $$
 with totals as (
 select coalesce((select sum(e.eligible_diamonds) from public.eligible_chat_earning_events e),0)
 +coalesce((select sum(r.diamonds) from public.referral_reward_ledger r where r.event_type='REFERRAL_COMMISSION'),0)
 +coalesce((select sum(a.diamond_delta) from public.admin_reward_adjustments a where a.adjustment_type='support_compensation' and a.diamond_delta>0),0) as minted,
 coalesce((select sum(l.burned_delta) from public.withdrawal_wallet_ledger l join public.withdrawals w on w.id=l.withdrawal_id where l.event_type='withdrawal_burn' and w.status='completed' and w.completed_at is not null and w.verified_payout_signature is not null),0) as withdrawal_burned,
 coalesce((select sum(amount) from public.prediction_fee_burns),0) as prediction_burned,
 coalesce((select sum(burned_delta) from public.diamond_flip_ledger),0) as flip_burned
 ) select jsonb_build_object('totalDiamondsMinted',minted::text,'totalDiamondsBurned',(withdrawal_burned+prediction_burned+flip_burned)::text,'withdrawalDiamondsBurned',withdrawal_burned::text,'predictionDiamondsBurned',prediction_burned::text,'diamondFlipDiamondsBurned',flip_burned::text,'diamondFlipTraderDiamondsBurned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger where event_type='settlement'),'diamondFlipClaimDiamondsBurned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger where event_type='profit_claim')) from totals;
$$;

revoke all on function public.get_public_diamond_totals() from public,anon,authenticated;
grant execute on function public.get_public_diamond_totals() to service_role;


do $$ declare f record; begin
 for f in select p.oid::regprocedure as signature,n.nspname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','game_private') and p.proname like 'diamond_flip_%' loop
 execute format('revoke all on function %s from public,anon,authenticated,service_role',f.signature);
 if f.nspname='public' then execute format('grant execute on function %s to service_role',f.signature); end if;
 end loop;
end $$;
