-- Diamond Flip: existing whole-diamond wallet; service-only atomic accounting.
-- Defaults are hidden and unarmed. Never apply to production without review.
create table public.diamond_flip_config (
 id smallint primary key check(id=1), state text not null default 'hidden' check(state in ('hidden','testing','coming_soon','live','paused')),
 visible boolean not null default false, armed boolean not null default false, launch_at timestamptz,
 readiness_approved boolean not null default false, audience text not null default 'subscribers' check(audience in ('everyone','subscribers')),
 min_wager bigint not null default 10, max_wager bigint not null default 10000, wager_increment bigint not null default 10,
 min_deposit bigint not null default 1 check(min_deposit>0), min_pool bigint not null default 1 check(min_pool>0),
 single_risk_bps integer not null default 5000 check(single_risk_bps between 1 and 10000),
 combined_risk_bps integer not null default 5000 check(combined_risk_bps between 1 and 10000),
 fee_bps integer not null default 1000 check(fee_bps=1000), terms_version text not null default '2026-11-10',
 availability_version uuid not null default gen_random_uuid(), updated_at timestamptz not null default now(),
 check(wager_increment>=10 and wager_increment%10=0 and min_wager>=wager_increment and min_wager%wager_increment=0 and max_wager>=min_wager and max_wager%wager_increment=0 and max_wager<=1000000000000)
);
insert into public.diamond_flip_config(id) values(1);
create table public.diamond_flip_pool (
 id smallint primary key check(id=1), equity bigint not null default 0 check(equity>=0),
 shares numeric not null default 0 check(shares>=0), exposure bigint not null default 0 check(exposure>=0 and exposure<=equity),
 claimable bigint not null default 0 check(claimable>=0), withdrawals bigint not null default 0 check(withdrawals>=0),
 check((shares=0)=(equity=0))
);
insert into public.diamond_flip_pool(id) values(1);
create table public.diamond_flip_positions (
 user_id uuid primary key references auth.users(id) on delete restrict,
 shares numeric not null default 0 check(shares>=0), auto_reinvest boolean not null default true,
 claimable bigint not null default 0 check(claimable>=0), deposited bigint not null default 0 check(deposited>=0),
 withdrawn bigint not null default 0 check(withdrawn>=0), claimed bigint not null default 0 check(claimed>=0)
);
create table public.diamond_flip_terms (
 version text primary key, body text not null, created_at timestamptz not null default now()
);
insert into public.diamond_flip_terms(version,body) values('2026-11-10',
 'Choose Heads or Tails. A single 10% fee on your original wager is burned on every settled flip. The remaining 90% is matched by the pool on a win: a 10-diamond wager pays 18, burns 1, and costs the pool 9. A loss forfeits the full wager and adds 9 to the pool. Wagers use exact whole-diamond increments. You can lose your entire wager. Liquidity shares bear proportional gains and losses with no guaranteed returns or fixed APY; the fair coin gives the pool zero theoretical expected game profit. Staking, withdrawals, mode changes and claims are free. Auto-reinvest keeps gains exposed; manual-mode realized whole-diamond profits are segregated for claims. Fractional attribution remains invested. Pool risk limits can restrict wagers. Withdrawals require safely available liquidity and a minimum 24-hour server-timed cooldown; unresolved obligations can delay reservation. Subscriber-only settings restrict new play and deposits, not existing ownership, withdrawals or claims. Pauses block new participation while accepted wagers and reserved withdrawals remain recoverable. Technical errors are retried without duplicate payment.');
create table public.diamond_flip_terms_acceptances (
 user_id uuid not null references auth.users(id), version text not null references public.diamond_flip_terms(version),
 accepted_at timestamptz not null default clock_timestamp(), primary key(user_id,version)
);
create table public.diamond_flip_testers (user_id uuid primary key references auth.users(id));
create table public.diamond_flip_flips (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id),
 status text not null default 'prepared' check(status in ('prepared','expired','accepted','completed')),
 commitment text not null check(commitment ~ '^[0-9a-f]{64}$'), client_seed text, seed_reveal text,
 choice text check(choice in ('heads','tails')), outcome text check(outcome in ('heads','tails')),
 wager bigint, fee bigint, net_wager bigint, payout bigint, terms_version text references public.diamond_flip_terms(version),
 created_at timestamptz not null default clock_timestamp(), accepted_at timestamptz, completed_at timestamptz,
 attempts integer not null default 0, last_error text,
 check(wager is null or (wager>0 and wager%10=0 and fee=wager/10 and net_wager=wager-fee)),
 check(status not in ('accepted','completed') or (wager is not null and choice is not null and client_seed ~ '^[0-9a-f]{64}$' and accepted_at is not null)),
 check(status<>'completed' or (seed_reveal is not null and outcome is not null and payout=case when choice=outcome then 2*net_wager else 0 end and completed_at is not null))
);
create unique index diamond_flip_one_prepared on public.diamond_flip_flips(user_id) where status='prepared';
create index diamond_flip_user_flips on public.diamond_flip_flips(user_id,created_at desc,id desc);
create index diamond_flip_pending on public.diamond_flip_flips(created_at) where status='accepted';
create table game_private.diamond_flip_seeds (flip_id uuid primary key references public.diamond_flip_flips(id), seed bytea not null check(octet_length(seed)=32));
create table public.diamond_flip_withdrawals (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references public.diamond_flip_positions(user_id), idempotency_key uuid not null,
 shares numeric not null check(shares>0), amount bigint not null check(amount>0),
 status text not null default 'cooldown' check(status in ('cooldown','completed')),
 requested_at timestamptz not null default clock_timestamp(), eligible_at timestamptz not null,
 completed_at timestamptz, attempts integer not null default 0, last_error text,
 unique(user_id,idempotency_key), check(eligible_at=requested_at+interval '24 hours'),
 check((status='completed')=(completed_at is not null)), check(completed_at is null or completed_at>=eligible_at)
);
create index diamond_flip_withdrawals_due on public.diamond_flip_withdrawals(eligible_at,id) where status='cooldown';
create index diamond_flip_withdrawals_user on public.diamond_flip_withdrawals(user_id,requested_at desc);
create table public.diamond_flip_ledger (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id),
 operation_key text not null, event_type text not null check(event_type in ('deposit','wager','settlement','profit_segregated','withdrawal_reserved','withdrawal_completed','claim','mode')),
 available_delta bigint not null default 0, reserved_delta bigint not null default 0,
 equity_delta bigint not null default 0, claimable_delta bigint not null default 0, withdrawal_delta bigint not null default 0,
 burned_delta bigint not null default 0 check(burned_delta>=0), details jsonb not null default '{}', created_at timestamptz not null default clock_timestamp(),
 unique(user_id,operation_key),
 check(available_delta::numeric+reserved_delta+equity_delta+claimable_delta+withdrawal_delta+burned_delta=0),
 check(burned_delta=0 or event_type='settlement')
);
create index diamond_flip_ledger_user on public.diamond_flip_ledger(user_id,created_at desc);
insert into public.earn_activities(id,activity_type,display_name,description,enabled,route)
 values('diamond_flip','game','Diamond Flip','Choose Heads or Tails and play against the diamond liquidity pool.',false,'/earn-more/diamond-flip');

create function game_private.diamond_flip_reconciled() returns boolean
language sql stable set search_path=pg_catalog,public as $$
 select p.shares=coalesce((select sum(shares) from public.diamond_flip_positions),0)
 and p.claimable=coalesce((select sum(claimable) from public.diamond_flip_positions),0)
 and p.withdrawals=coalesce((select sum(amount) from public.diamond_flip_withdrawals where status='cooldown'),0)
 and p.exposure=coalesce((select sum(net_wager) from public.diamond_flip_flips where status='accepted'),0)
 and p.equity=coalesce((select sum(equity_delta) from public.diamond_flip_ledger),0)
 and p.claimable=coalesce((select sum(claimable_delta) from public.diamond_flip_ledger),0)
 and p.withdrawals=coalesce((select sum(withdrawal_delta) from public.diamond_flip_ledger),0)
 from public.diamond_flip_pool p where id=1
$$;

-- Fail closed: new play/deposits require deployment flag AND database gate.
create function game_private.diamond_flip_state(p_testing boolean default false) returns text
language sql stable security definer set search_path=pg_catalog,public as $$
 select case when c.state='paused' then 'paused' when c.state='hidden' or not c.visible then 'hidden'
 when c.state='testing' then case when p_testing and c.readiness_approved and game_private.diamond_flip_reconciled() then 'testing' else 'hidden' end
 when c.armed and c.launch_at<=statement_timestamp() and c.readiness_approved and game_private.diamond_flip_reconciled()
 and exists(select 1 from public.diamond_flip_terms where version=c.terms_version) then 'live' else 'coming_soon' end
 from public.diamond_flip_config c where id=1
$$;
create function game_private.diamond_flip_entry_guard(p_user uuid,p_allow boolean,p_testing boolean) returns void
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; s text;
begin
 select * into strict c from public.diamond_flip_config where id=1;
 s:=game_private.diamond_flip_state(p_testing);
 if not game_private.diamond_flip_reconciled() then raise exception 'Pool reconciliation failed'; end if;
 if not p_allow or s not in ('live','testing') then raise exception 'Diamond Flip is not accepting new participation'; end if;
 if s='testing' and not exists(select 1 from public.diamond_flip_testers where user_id=p_user) then raise exception 'Authorized staging tester required'; end if;
 if public.admin_user_is_restricted(p_user) then raise exception 'Account restricted'; end if;
 if coalesce((select (setting_value->>'enabled')::boolean from public.admin_platform_settings where setting_key='maintenance'),true) then raise exception 'Maintenance enabled'; end if;
 if c.audience='subscribers' and not exists(select 1 from public.user_subscriptions where user_id=p_user and status='active' and plan_id<>'free' and activated_at<=clock_timestamp() and expires_at>clock_timestamp()) then raise exception 'Active paid membership required'; end if;
 if not exists(select 1 from public.diamond_flip_terms_acceptances where user_id=p_user and version=c.terms_version) then raise exception 'Current Diamond Flip terms required'; end if;
end $$;
create function public.diamond_flip_accept_terms(p_user uuid,p_version text) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if p_user is null or not exists(select 1 from public.diamond_flip_config where id=1 and terms_version=p_version) then raise exception 'Current Diamond Flip terms required'; end if;
 insert into public.diamond_flip_terms_acceptances(user_id,version) values(p_user,p_version) on conflict do nothing;
end $$;

create function game_private.diamond_flip_max_wager(p_balance bigint) returns bigint
language sql stable set search_path=pg_catalog,public as $$
 select case when p.equity<c.min_pool then 0 else greatest(0,
 floor(least(c.max_wager::numeric,p_balance::numeric,floor((9223372036854775807::numeric-p_balance)*10/8),floor((9223372036854775807::numeric-p.equity)*10/9),
 floor(least(floor(p.equity::numeric*c.single_risk_bps/10000),floor(p.equity::numeric*c.combined_risk_bps/10000)-p.exposure,p.equity-p.exposure)*10/9)) / c.wager_increment)*c.wager_increment)::bigint end
 from public.diamond_flip_pool p cross join public.diamond_flip_config c where p.id=1 and c.id=1
$$;
create function public.diamond_flip_prepare(p_user uuid,p_allow boolean,p_testing boolean default false) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,extensions,game_private as $$
declare f public.diamond_flip_flips%rowtype; v_seed bytea;
begin
 perform 1 from public.diamond_flip_pool where id=1 for update;
 perform game_private.diamond_flip_entry_guard(p_user,p_allow,p_testing);
 update public.diamond_flip_flips set status='expired' where user_id=p_user and status='prepared' and created_at<clock_timestamp()-interval '15 minutes';
 select * into f from public.diamond_flip_flips where user_id=p_user and status='prepared';
 if not found then
 v_seed:=extensions.gen_random_bytes(32);
 insert into public.diamond_flip_flips(user_id,commitment) values(p_user,encode(extensions.digest(v_seed,'sha256'),'hex')) returning * into f;
 insert into game_private.diamond_flip_seeds values(f.id,v_seed);
 end if;
 return jsonb_build_object('id',f.id,'commitment',f.commitment,'created_at',f.created_at);
end $$;
create function public.diamond_flip_accept(p_user uuid,p_id uuid,p_wager bigint,p_choice text,p_client_seed text,p_allow boolean,p_testing boolean default false) returns uuid
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare f public.diamond_flip_flips%rowtype; c public.diamond_flip_config%rowtype; b bigint; v_max bigint;
begin
 perform 1 from public.diamond_flip_pool where id=1 for update;
 select * into strict f from public.diamond_flip_flips where id=p_id and user_id=p_user for update;
 if f.status in ('accepted','completed') then
 if (f.wager,f.choice,f.client_seed) is distinct from (p_wager,p_choice,p_client_seed) then raise exception 'Idempotency key conflict'; end if;
 return f.id;
 end if;
 perform game_private.diamond_flip_entry_guard(p_user,p_allow,p_testing);
 select * into strict c from public.diamond_flip_config where id=1;
 if f.status<>'prepared' or f.created_at<clock_timestamp()-interval '15 minutes' then raise exception 'Commitment expired'; end if;
 if p_choice is null or p_choice not in ('heads','tails') or p_client_seed is null or p_client_seed !~ '^[0-9a-f]{64}$' or p_wager is null or p_wager<c.min_wager or p_wager>c.max_wager or p_wager%c.wager_increment<>0 then raise exception 'Invalid wager'; end if;
 if exists(select 1 from public.diamond_flip_flips where user_id=p_user and accepted_at>clock_timestamp()-interval '2 seconds') then raise exception 'Please wait before your next flip'; end if;
 select available_diamonds into b from public.diamond_wallets where user_id=p_user for update;
 if b is null or b<p_wager then raise exception 'Insufficient available diamonds'; end if;
 v_max:=game_private.diamond_flip_max_wager(b);
 if p_wager>v_max then raise exception 'Your wager exceeds the available pool risk limit. Please reduce your stake.' using detail='Maximum available wager: '||v_max||' diamonds.'; end if;
 update public.diamond_wallets set available_diamonds=available_diamonds-p_wager,reserved_diamonds=reserved_diamonds+p_wager,updated_at=now() where user_id=p_user;
 update public.diamond_flip_pool set exposure=exposure+(p_wager-p_wager/10) where id=1;
 update public.diamond_flip_flips set status='accepted',wager=p_wager,fee=p_wager/10,net_wager=p_wager-p_wager/10,choice=p_choice,client_seed=p_client_seed,terms_version=c.terms_version,accepted_at=clock_timestamp() where id=f.id;
 insert into public.diamond_flip_ledger(user_id,operation_key,event_type,available_delta,reserved_delta,details) values(p_user,'wager:'||f.id,'wager',-p_wager,p_wager,jsonb_build_object('flip_id',f.id));
 return f.id;
end $$;

create function public.diamond_flip_abandon(p_user uuid,p_id uuid) returns text
language plpgsql security definer set search_path=pg_catalog,public as $$
declare f public.diamond_flip_flips%rowtype;
begin
 perform 1 from public.diamond_flip_pool where id=1 for update;
 select * into strict f from public.diamond_flip_flips where id=p_id and user_id=p_user for update;
 if f.status='prepared' then update public.diamond_flip_flips set status='expired' where id=f.id; return 'expired'; end if;
 return f.status;
end $$;

create function public.diamond_flip_finalize(p_id uuid) returns void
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
 values(f.user_id,'settlement:'||f.id,'settlement',v_payout,-f.wager,v_new_equity-p.equity,f.fee,jsonb_build_object('flip_id',f.id,'outcome',v_outcome,'net_wager',f.net_wager,'depleted',v_new_equity=0));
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

create function public.diamond_flip_liquidity(p_user uuid,p_key uuid,p_action text,p_amount bigint default 0,p_auto boolean default true,p_allow boolean default false,p_testing boolean default false) returns jsonb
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
 v_amount:=q.claimable;
 if v_amount<=0 then raise exception 'No claimable profits'; end if;
 update public.diamond_flip_positions set claimable=0,claimed=claimed+v_amount where user_id=p_user;
 update public.diamond_flip_pool set claimable=claimable-v_amount where id=1;
 update public.diamond_wallets set available_diamonds=available_diamonds+v_amount,updated_at=now() where user_id=p_user;
 insert into public.diamond_flip_ledger(user_id,operation_key,event_type,available_delta,claimable_delta,details) values(p_user,'liquidity:'||p_key,'claim',v_amount,-v_amount,jsonb_build_object('request',d,'amount',v_amount::text));
 else
 update public.diamond_flip_positions set auto_reinvest=p_auto where user_id=p_user;
 insert into public.diamond_flip_ledger(user_id,operation_key,event_type,details) values(p_user,'liquidity:'||p_key,'mode',jsonb_build_object('request',d,'previous_auto',q.auto_reinvest));
 end if;
 return (select details from public.diamond_flip_ledger where user_id=p_user and operation_key='liquidity:'||p_key);
end $$;

create function game_private.diamond_flip_release(p_id uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare w public.diamond_flip_withdrawals%rowtype; p public.diamond_flip_pool%rowtype;
begin
 select * into strict p from public.diamond_flip_pool where id=1 for update;
 select * into strict w from public.diamond_flip_withdrawals where id=p_id for update;
 if w.status='completed' then return; end if;
 if w.eligible_at>clock_timestamp() then raise exception '24-hour withdrawal cooldown active'; end if;
 if not game_private.diamond_flip_reconciled() or p.withdrawals<w.amount or p.equity<p.exposure then raise exception 'Withdrawal backing reconciliation failed'; end if;
 update public.diamond_wallets set available_diamonds=available_diamonds+w.amount,updated_at=now() where user_id=w.user_id;
 if not found then raise exception 'Withdrawal wallet missing'; end if;
 update public.diamond_flip_pool set withdrawals=withdrawals-w.amount where id=1;
 update public.diamond_flip_withdrawals set status='completed',completed_at=clock_timestamp(),last_error=null where id=w.id;
 insert into public.diamond_flip_ledger(user_id,operation_key,event_type,available_delta,withdrawal_delta,details) values(w.user_id,'release:'||w.id,'withdrawal_completed',w.amount,-w.amount,jsonb_build_object('withdrawal_id',w.id));
 insert into public.user_notifications(recipient_user_id,title,message) values(w.user_id,'Liquidity withdrawal completed',w.amount||' diamonds have been credited to your available wallet. Withdrawal fee: 0 diamonds.');
end $$;
create function public.diamond_flip_tick() returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare r record; v_processed integer:=0; v_failed integer:=0;
begin
 -- Serialize processors before taking request locks: always pool -> operation -> wallet.
 perform 1 from public.diamond_flip_pool where id=1 for update;
 for r in select id from public.diamond_flip_flips where status='accepted' order by accepted_at,id limit 100 loop
 begin perform public.diamond_flip_finalize(r.id); v_processed:=v_processed+1;
 exception when others then
 update public.diamond_flip_flips set attempts=attempts+1,last_error='Settlement requires retry ('||sqlstate||')' where id=r.id;
 v_failed:=v_failed+1;
 end;
 end loop;
 for r in select id from public.diamond_flip_withdrawals where status='cooldown' and eligible_at<=clock_timestamp() order by eligible_at,id limit 100 loop
 begin perform game_private.diamond_flip_release(r.id); v_processed:=v_processed+1;
 exception when others then
 if (select attempts=0 from public.diamond_flip_withdrawals where id=r.id) then
 insert into public.user_notifications(recipient_user_id,title,message) select user_id,'Liquidity withdrawal awaiting retry','Your cooldown has ended, but processing encountered an error. Your diamonds remain reserved and will be retried automatically.' from public.diamond_flip_withdrawals where id=r.id;
 end if;
 update public.diamond_flip_withdrawals set attempts=attempts+1,last_error='Withdrawal requires retry ('||sqlstate||')' where id=r.id;
 v_failed:=v_failed+1;
 end;
 end loop;
 return jsonb_build_object('processed',v_processed,'failed',v_failed);
end $$;

create function public.diamond_flip_snapshot(p_user uuid,p_testing boolean default false,p_page integer default 0) returns jsonb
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
 'availableDiamonds',coalesce(b,0)::text,
 'pool',jsonb_build_object('equity',p.equity::text,'shares',p.shares::text,'exposure',p.exposure::text,'claimable',p.claimable::text,'withdrawals',p.withdrawals::text,'available',(p.equity-p.exposure)::text,'reconciled',v_ok,'providers',(select count(*) from public.diamond_flip_positions where shares>0)),
 'position',jsonb_build_object('ownershipPercent',coalesce(round(q.shares*100/nullif(p.shares,0),4),0)::text,'value',v_value::text,'shares',coalesce(q.shares,0)::text,'autoReinvest',coalesce(q.auto_reinvest,true),'claimable',coalesce(q.claimable,0)::text,'deposited',coalesce(q.deposited,0)::text,'withdrawn',coalesce(q.withdrawn,0)::text,'claimed',coalesce(q.claimed,0)::text,'profitLoss',(v_value+coalesce(q.claimable,0)+coalesce(q.claimed,0)+coalesce(q.withdrawn,0)-coalesce(q.deposited,0))::text),
 'withdrawals',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'amount',w.amount::text,'status',case when w.last_error is not null then 'recoverable' when w.status='cooldown' and w.eligible_at<=clock_timestamp() then 'ready' else w.status end,'requested_at',w.requested_at,'eligible_at',w.eligible_at,'completed_at',w.completed_at,'last_error',w.last_error) order by w.requested_at desc) from (select * from public.diamond_flip_withdrawals where user_id=p_user order by requested_at desc limit 50 offset p_page*50) w),'[]'),
 'flips',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'status',f.status,'choice',f.choice,'outcome',f.outcome,'wager',f.wager::text,'fee',f.fee::text,'payout',f.payout::text,'commitment',f.commitment,'seed_reveal',f.seed_reveal,'client_seed',f.client_seed,'created_at',f.created_at,'last_error',f.last_error) order by f.created_at desc) from (select * from public.diamond_flip_flips where user_id=p_user and status in ('accepted','completed') order by created_at desc,id desc limit 50 offset p_page*50) f),'[]'),
 'pendingFlips',coalesce((select jsonb_agg(id) from (select id from public.diamond_flip_flips where user_id=p_user and status='accepted' order by accepted_at desc limit 50) pending),'[]'),
 'history',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'event',l.event_type,'available',l.available_delta::text,'pool',l.equity_delta::text,'burn',l.burned_delta::text,'created_at',l.created_at) order by l.created_at desc) from (select * from public.diamond_flip_ledger where user_id=p_user order by created_at desc,id desc limit 50 offset p_page*50) l),'[]')
 );
end $$;
create function public.diamond_flip_admin(p_actor uuid,p_values jsonb default null,p_reason text default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; n public.diamond_flip_config%rowtype; p public.diamond_flip_pool%rowtype;
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 select * into strict p from public.diamond_flip_pool where id=1 for update;
 select * into strict c from public.diamond_flip_config where id=1 for update;
 if p_values is not null then
 if length(btrim(coalesce(p_reason,'')))<8 or jsonb_typeof(p_values)<>'object' or exists(select 1 from jsonb_object_keys(p_values) k where k not in ('state','visible','armed','launch_at','readiness_approved','audience','min_wager','max_wager','wager_increment','min_deposit','min_pool','single_risk_bps','combined_risk_bps')) then raise exception 'Invalid configuration or audit reason'; end if;
 select * into n from jsonb_populate_record(c,p_values);
 if p.exposure>floor(p.equity::numeric*n.combined_risk_bps/10000) or exists(select 1 from public.diamond_flip_flips where status='accepted' and net_wager>floor(p.equity::numeric*n.single_risk_bps/10000)) then raise exception 'Settings must preserve accepted exposure backing'; end if;
 update public.diamond_flip_config set state=n.state,visible=n.visible,armed=n.armed,launch_at=n.launch_at,readiness_approved=n.readiness_approved,audience=n.audience,min_wager=n.min_wager,max_wager=n.max_wager,wager_increment=n.wager_increment,min_deposit=n.min_deposit,min_pool=n.min_pool,single_risk_bps=n.single_risk_bps,combined_risk_bps=n.combined_risk_bps,
 availability_version=case when (n.launch_at,n.armed,n.visible,n.state) is distinct from (c.launch_at,c.armed,c.visible,c.state) then gen_random_uuid() else c.availability_version end,updated_at=clock_timestamp() where id=1 returning * into n;
 update public.earn_activities set enabled=n.visible and n.state<>'hidden' where id='diamond_flip';
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,old_values,new_values) values(p_actor,'super_admin','diamond_flip_config','diamond_flip','1',p_reason,to_jsonb(c),to_jsonb(n));
 c:=n;
 end if;
 return jsonb_build_object('config',to_jsonb(c),'pool',jsonb_build_object('equity',p.equity::text,'exposure',p.exposure::text,'claimable',p.claimable::text,'withdrawals',p.withdrawals::text,'shares',p.shares::text),
 'state',game_private.diamond_flip_state(false),'reconciled',game_private.diamond_flip_reconciled(),
 'burned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger),
 'netPoolResult',(select coalesce(sum(equity_delta),0)::text from public.diamond_flip_ledger where event_type='settlement'),
 'providers',(select count(*) from public.diamond_flip_positions where shares>0),
 'pendingFlips',(select count(*) from public.diamond_flip_flips where status='accepted'),
 'failedFlips',(select count(*) from public.diamond_flip_flips where last_error is not null),
 'withdrawalTotals',(select jsonb_build_object('cooldowns',count(*) filter(where status='cooldown' and eligible_at>clock_timestamp()),'eligible',count(*) filter(where status='cooldown' and eligible_at<=clock_timestamp()),'recoverable',count(*) filter(where last_error is not null),'completed',count(*) filter(where status='completed')) from public.diamond_flip_withdrawals),
 'withdrawals',coalesce((select jsonb_agg(to_jsonb(w)) from (select id,user_id,amount::text,status,requested_at,eligible_at,completed_at,attempts,last_error from public.diamond_flip_withdrawals order by requested_at desc limit 100) w),'[]'),
 'audit',coalesce((select jsonb_agg(to_jsonb(a)) from (select action_type,reason,created_at from public.admin_audit_logs where action_type like 'diamond_flip_%' order by created_at desc limit 50) a),'[]'));
end $$;
create function public.diamond_flip_availability(p_user uuid,p_view uuid default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; s text; v_eligible boolean; v_unread boolean;
begin
 select * into strict c from public.diamond_flip_config where id=1;
 s:=game_private.diamond_flip_state(false);
 v_eligible:=s='live' and (c.audience='everyone' or exists(select 1 from public.user_subscriptions where user_id=p_user and status='active' and plan_id<>'free' and activated_at<=clock_timestamp() and expires_at>clock_timestamp()));
 if p_view=c.availability_version and v_eligible then
 insert into public.earn_more_activity_views(user_id,activity_id,item_id,content_version) values(p_user,'diamond_flip',c.availability_version::text,'1') on conflict do nothing;
 end if;
 v_unread:=v_eligible and not exists(select 1 from public.earn_more_activity_views where user_id=p_user and activity_id='diamond_flip' and item_id=c.availability_version::text and content_version='1');
 return jsonb_build_object('state',s,'launchAt',c.launch_at,'version',c.availability_version,'unread',v_unread,'visible',c.visible and s<>'hidden');
end $$;

-- Histories cannot be changed by application roles; seeds are never exposed.
do $$ declare t text; begin
 foreach t in array array['diamond_flip_config','diamond_flip_pool','diamond_flip_positions','diamond_flip_terms','diamond_flip_terms_acceptances','diamond_flip_testers','diamond_flip_flips','diamond_flip_withdrawals','diamond_flip_ledger'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
 execute format('grant select on public.%I to service_role',t);
 end loop;
end $$;
revoke all on game_private.diamond_flip_seeds from public,anon,authenticated,service_role;
create trigger diamond_flip_ledger_immutable before update or delete on public.diamond_flip_ledger for each row execute function public.prediction_immutable();
create trigger diamond_flip_terms_immutable before update or delete on public.diamond_flip_terms for each row execute function public.prediction_immutable();
create trigger diamond_flip_acceptance_immutable before update or delete on public.diamond_flip_terms_acceptances for each row execute function public.prediction_immutable();
-- Revoke PostgreSQL's default PUBLIC execute on every new function, including helpers.
do $$ declare f record; begin
 for f in select p.oid::regprocedure as signature,n.nspname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','game_private') and p.proname like 'diamond_flip_%' loop
 execute format('revoke all on function %s from public,anon,authenticated,service_role',f.signature);
 if f.nspname='public' then execute format('grant execute on function %s to service_role',f.signature); end if;
 end loop;
end $$;

-- Preserve existing minted and burn definitions; include the new immutable fee source.
create or replace function public.get_public_diamond_totals()
returns jsonb language sql stable security definer set search_path='' as $$
 with totals as (
 select coalesce((select sum(e.eligible_diamonds) from public.eligible_chat_earning_events e),0)
 +coalesce((select sum(r.diamonds) from public.referral_reward_ledger r where r.event_type='REFERRAL_COMMISSION'),0)
 +coalesce((select sum(a.diamond_delta) from public.admin_reward_adjustments a where a.adjustment_type='support_compensation' and a.diamond_delta>0),0) as minted,
 coalesce((select sum(l.burned_delta) from public.withdrawal_wallet_ledger l join public.withdrawals w on w.id=l.withdrawal_id where l.event_type='withdrawal_burn' and w.status='completed' and w.completed_at is not null and w.verified_payout_signature is not null),0) as withdrawal_burned,
 coalesce((select sum(amount) from public.prediction_fee_burns),0) as prediction_burned,
 coalesce((select sum(burned_delta) from public.diamond_flip_ledger),0) as flip_burned
 ) select jsonb_build_object('totalDiamondsMinted',minted::text,'totalDiamondsBurned',(withdrawal_burned+prediction_burned+flip_burned)::text,'withdrawalDiamondsBurned',withdrawal_burned::text,'predictionDiamondsBurned',prediction_burned::text,'diamondFlipDiamondsBurned',flip_burned::text) from totals;
$$;

revoke all on function public.get_public_diamond_totals() from public,anon,authenticated;
grant execute on function public.get_public_diamond_totals() to service_role;
