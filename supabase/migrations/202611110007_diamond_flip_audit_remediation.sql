-- Additive remediation. Apply ONLY after independent review; no external connections.
-- Claim fee remainder is owed basis-point-diamond units: floor((gross*bps+remainder)/10000).
-- Carry the remainder across rates without repricing any previous gross or historical claim.
-- Trader fee floor pricing is intentionally unchanged, including its approved rounding limitation.
-- Existing completed claims/flips are not rewritten. Legacy receipts remain NULL.
begin;
lock table public.diamond_flip_pool in exclusive mode;
alter table public.diamond_flip_config add column revision bigint not null default 1 check(revision>0);
alter table public.diamond_flip_positions add column preference_revision bigint not null default 1;
alter table public.diamond_flip_positions add column fee_remainder integer not null default 0 check(fee_remainder between 0 and 9999);
alter table public.diamond_flip_claims add column carry_version smallint not null default 0;
alter table public.diamond_flip_claims add column remainder_before integer not null default 0 check(remainder_before between 0 and 9999);
alter table public.diamond_flip_claims add column remainder_after integer not null default 0 check(remainder_after between 0 and 9999);
do $$declare c record;begin
 for c in select conname from pg_constraint where conrelid='public.diamond_flip_claims'::regclass and contype='c' and pg_get_constraintdef(oid) like '%floor%' loop
 execute format('alter table public.diamond_flip_claims drop constraint %I',c.conname);end loop;
end$$;
alter table public.diamond_flip_claims add constraint diamond_flip_cumulative_claim_fee check(
 fee=floor((gross::numeric*fee_bps+remainder_before)/10000) and gross=fee+net);
-- Historical remainder_after=0 is preserved; exact carry is enforced for new quotes by the RPC/trigger.
alter table public.diamond_flip_flips add column protocol_version text not null default 'diamond-flip:v1' check(protocol_version='diamond-flip:v1');
alter table public.diamond_flip_flips add column accepted_receipt jsonb;
alter table public.diamond_flip_flips add column last_attempt_at timestamptz;
alter table public.diamond_flip_flips add column next_retry_at timestamptz not null default clock_timestamp();
alter table public.diamond_flip_withdrawals add column last_attempt_at timestamptz;
alter table public.diamond_flip_withdrawals add column next_retry_at timestamptz not null default clock_timestamp();
create index diamond_flip_retry_flips on public.diamond_flip_flips(next_retry_at,id) where status='accepted';
create index diamond_flip_retry_withdrawals on public.diamond_flip_withdrawals(next_retry_at,eligible_at,id) where status='cooldown';
create index diamond_flip_pending_owner on public.diamond_flip_flips(user_id,accepted_at,id) where status='accepted';
create index diamond_flip_manual_providers on public.diamond_flip_positions(user_id) where not auto_reinvest and shares>0;
create index diamond_flip_preparation_cleanup on public.diamond_flip_flips(created_at,id) where status in ('prepared','expired');

-- Exact transactionally maintained audit totals, not an independent source of diamonds.
create table game_private.diamond_flip_totals (
 id smallint primary key check(id=1), ledger_equity numeric not null, ledger_claimable numeric not null,
 ledger_withdrawals numeric not null, burned numeric not null, trader_burned numeric not null,
 claim_burned numeric not null, wagered numeric not null, position_shares numeric not null,
 position_claimable numeric not null, pending_withdrawals numeric not null, accepted_exposure numeric not null, providers bigint not null);
insert into game_private.diamond_flip_totals
select 1,coalesce(sum(equity_delta),0),coalesce(sum(claimable_delta),0),coalesce(sum(withdrawal_delta),0),coalesce(sum(burned_delta),0),
 coalesce(sum(burned_delta) filter(where event_type='settlement'),0),coalesce(sum(burned_delta) filter(where event_type='profit_claim'),0),
 (select coalesce(sum(wager),0) from public.diamond_flip_flips where status in ('accepted','completed')),
 (select coalesce(sum(shares),0) from public.diamond_flip_positions),
 (select coalesce(sum(claimable),0) from public.diamond_flip_positions),
 (select coalesce(sum(amount),0) from public.diamond_flip_withdrawals where status='cooldown'),
 (select coalesce(sum(net_wager),0) from public.diamond_flip_flips where status='accepted'),
 (select count(*) from public.diamond_flip_positions where shares>0)
from public.diamond_flip_ledger;
revoke all on game_private.diamond_flip_totals from public,anon,authenticated,service_role;

create function game_private.diamond_flip_totals_trigger() returns trigger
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
 update game_private.diamond_flip_totals set accepted_exposure=accepted_exposure+(case when new.status='accepted' then new.net_wager else 0 end)-(case when old.status='accepted' then old.net_wager else 0 end),
 wagered=wagered+(case when new.status in ('accepted','completed') then new.wager else 0 end)-(case when old.status in ('accepted','completed') then old.wager else 0 end) where id=1;
 else
 update game_private.diamond_flip_totals set pending_withdrawals=pending_withdrawals+(case when new.status='cooldown' then new.amount else 0 end)-(case when old.status='cooldown' then old.amount else 0 end) where id=1;
 end if;
 if not found then raise exception 'Accounting totals missing';end if;
 return coalesce(new,old);
end $$;
create trigger diamond_flip_ledger_totals after insert on public.diamond_flip_ledger for each row execute function game_private.diamond_flip_totals_trigger();
create trigger diamond_flip_position_totals after insert or update or delete on public.diamond_flip_positions for each row execute function game_private.diamond_flip_totals_trigger();
create trigger diamond_flip_flip_totals after insert or update or delete on public.diamond_flip_flips for each row execute function game_private.diamond_flip_totals_trigger();
create trigger diamond_flip_withdrawal_totals after insert or update or delete on public.diamond_flip_withdrawals for each row execute function game_private.diamond_flip_totals_trigger();
alter function game_private.diamond_flip_reconciled() rename to diamond_flip_reconciled_deep;
do $$begin if game_private.diamond_flip_reconciled_deep() is distinct from true then raise exception 'Existing pool does not reconcile; migration aborted';end if;end$$;
create function game_private.diamond_flip_reconciled() returns boolean
language sql stable security definer set search_path=pg_catalog,public,game_private as $$
 select coalesce((select p.shares=t.position_shares and p.claimable=t.position_claimable and p.withdrawals=t.pending_withdrawals
 and p.exposure=t.accepted_exposure and p.equity=t.ledger_equity and p.claimable=t.ledger_claimable
 and p.withdrawals=t.ledger_withdrawals from public.diamond_flip_pool p join game_private.diamond_flip_totals t using(id) where p.id=1),false)
$$;

create function game_private.diamond_flip_protocol_guard() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,extensions,game_private as $$
declare seed bytea; expected text;
begin
 if tg_op='DELETE' then
 if old.status<>'expired' or old.created_at>clock_timestamp()-interval '7 days' then raise exception 'Financial fairness evidence is immutable';end if;return old;
 end if;
 if (new.id,new.user_id,new.commitment,new.protocol_version,new.created_at) is distinct from (old.id,old.user_id,old.commitment,old.protocol_version,old.created_at) then raise exception 'Prepared commitment is immutable';end if;
 if old.status='completed' then
 if new is distinct from old then raise exception 'Completed flip is immutable';end if;return new;
 end if;
 if old.status='expired' then raise exception 'Expired flip is immutable';end if;
 if old.status='prepared' then
 if new.status not in ('prepared','expired','accepted') then raise exception 'Invalid flip transition';end if;
 if new.status='accepted' then
 new.accepted_receipt:=jsonb_build_object('id',new.id,'commitment',old.commitment,'protocol',old.protocol_version,
 'clientSeed',new.client_seed,'choice',new.choice,'wager',new.wager::text,'fee',new.fee::text,'feeBps',new.fee_bps,'netWager',new.net_wager::text,'acceptedAt',new.accepted_at);
 elsif new.accepted_receipt is not null then raise exception 'Invalid acceptance receipt';end if;
 else
 if (to_jsonb(new)-array['status','outcome','payout','seed_reveal','completed_at','attempts','last_error','last_attempt_at','next_retry_at']) is distinct from
 (to_jsonb(old)-array['status','outcome','payout','seed_reveal','completed_at','attempts','last_error','last_attempt_at','next_retry_at']) then raise exception 'Accepted fairness fields are immutable';end if;
 if new.status not in ('accepted','completed') then raise exception 'Invalid flip transition';end if;
 if new.status='completed' then
 select s.seed into strict seed from game_private.diamond_flip_seeds s where flip_id=old.id;
 expected:=case when get_byte(extensions.hmac(convert_to('diamond-flip:v1:'||old.id||':'||old.client_seed,'UTF8'),seed,'sha256'),0)&1=0 then 'heads' else 'tails' end;
 if new.seed_reveal is distinct from encode(seed,'hex') or encode(extensions.digest(seed,'sha256'),'hex')<>old.commitment or new.outcome is distinct from expected or new.payout is distinct from (case when old.choice=expected then 2*old.net_wager else 0 end) then raise exception 'Invalid settlement proof';end if;
 elsif (new.outcome,new.payout,new.seed_reveal,new.completed_at) is distinct from (old.outcome,old.payout,old.seed_reveal,old.completed_at) then raise exception 'Unsettled proof cannot change';end if;
 end if;
 return new;
end $$;
create trigger diamond_flip_protocol_immutable before update or delete on public.diamond_flip_flips for each row execute function game_private.diamond_flip_protocol_guard();
create function game_private.diamond_flip_seed_guard() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if tg_op='DELETE' and exists(select 1 from public.diamond_flip_flips where id=old.flip_id and status='expired' and created_at<clock_timestamp()-interval '7 days') then return old;end if;
 raise exception 'Server seed is immutable';
end $$;
create trigger diamond_flip_seed_immutable before update or delete on game_private.diamond_flip_seeds for each row execute function game_private.diamond_flip_seed_guard();

create table game_private.diamond_flip_budgets(user_id uuid not null,kind text not null,window_at timestamptz not null,used integer not null,primary key(user_id,kind,window_at));
revoke all on game_private.diamond_flip_budgets from public,anon,authenticated,service_role;
create function public.diamond_flip_budget(p_user uuid,p_kind text) returns void
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare cap integer;used integer;t timestamptz:=date_trunc('minute',clock_timestamp());
begin
 if p_user is null then raise exception 'Invalid budget owner';end if;
 cap:=case p_kind when 'prepare' then 35 when 'abandon' then 10 when 'preview' then 20 when 'history' then 30 when 'status' then 120 when 'preference' then 20 when 'terms' then 20 when 'view' then 60 end;
 if cap is null then raise exception 'Invalid budget';end if;
 insert into game_private.diamond_flip_budgets values(p_user,p_kind,t,1) on conflict(user_id,kind,window_at) do update set used=diamond_flip_budgets.used+1 returning diamond_flip_budgets.used into used;
 if used>cap then raise exception 'Request budget exceeded. Please retry shortly.';end if;
end $$;


create or replace function public.diamond_flip_prepare(p_user uuid,p_allow boolean,p_testing boolean default false) returns jsonb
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
 return jsonb_build_object('id',f.id,'commitment',f.commitment,'created_at',f.created_at,'protocol',f.protocol_version);
end $$;

create or replace function public.diamond_flip_abandon(p_user uuid,p_id uuid) returns text
language plpgsql security definer set search_path=pg_catalog,public as $$
declare f public.diamond_flip_flips%rowtype;
begin
 perform 1 from public.diamond_flip_pool where id=1 for update;
 select * into strict f from public.diamond_flip_flips where id=p_id and user_id=p_user for update;
 if f.status='prepared' then update public.diamond_flip_flips set status='expired' where id=f.id; return 'expired'; end if;
 return f.status;
end $$;

create or replace function game_private.diamond_flip_claim_result(c public.diamond_flip_claims) returns jsonb
language sql immutable set search_path=pg_catalog as $$
 select jsonb_build_object('id',c.id,'gross',c.gross::text,'feeBps',c.fee_bps,'fee',c.fee::text,'net',c.net::text,'expiresAt',c.expires_at,'completedAt',c.completed_at,'remainderBefore',c.remainder_before,'remainderAfter',c.remainder_after,'carryVersion',c.carry_version)
$$;

create or replace function public.diamond_flip_claim_preview(p_user uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; q public.diamond_flip_positions%rowtype; v public.diamond_flip_claims%rowtype; f bigint; t timestamptz;
begin
 perform 1 from public.diamond_flip_pool where id=1 for update;
 if not game_private.diamond_flip_reconciled() then raise exception 'Pool reconciliation failed'; end if;
 select * into strict c from public.diamond_flip_config where id=1;
 select * into q from public.diamond_flip_positions where user_id=p_user for update;
 if not found or q.claimable<=0 then raise exception 'No claimable profits'; end if;
 select * into v from public.diamond_flip_claims where user_id=p_user and completed_at is null for update;
 if found and v.carry_version=1 and v.gross=q.claimable and v.remainder_before=q.fee_remainder and v.fee_version=c.claim_fee_version and v.expires_at>clock_timestamp() then return game_private.diamond_flip_claim_result(v); end if;
 -- Unaccepted previews hold no money and are safe to replace; completed records are immutable.
 delete from public.diamond_flip_claims where user_id=p_user and completed_at is null;
 t:=clock_timestamp(); f:=floor((q.claimable::numeric*c.claim_fee_bps+q.fee_remainder)/10000)::bigint;
 insert into public.diamond_flip_claims(user_id,gross,fee_bps,fee,net,fee_version,created_at,expires_at,remainder_before,remainder_after,carry_version)
 values(p_user,q.claimable,c.claim_fee_bps,f,q.claimable-f,c.claim_fee_version,t,t+interval '5 minutes',q.fee_remainder,mod(q.claimable::numeric*c.claim_fee_bps+q.fee_remainder,10000)::integer,1) returning * into v;
 return game_private.diamond_flip_claim_result(v);
end $$;

create or replace function public.diamond_flip_claim(p_user uuid,p_id uuid) returns jsonb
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
 if v.carry_version<>1 or v.expires_at<=clock_timestamp() or v.fee_version<>c.claim_fee_version or v.fee_bps<>c.claim_fee_bps or v.gross<>q.claimable or v.remainder_before<>q.fee_remainder then raise exception 'Claim preview changed. Please review a fresh confirmation.'; end if;
 update public.diamond_wallets set available_diamonds=available_diamonds+v.net,burned_diamonds=burned_diamonds+v.fee,updated_at=now() where user_id=p_user;
 if not found then raise exception 'Claim wallet missing'; end if;
 update public.diamond_flip_positions set fee_remainder=v.remainder_after,claimable=claimable-v.gross,claimed=claimed+v.gross,claimed_net=claimed_net+v.net,claim_fees_burned=claim_fees_burned+v.fee where user_id=p_user;
 update public.diamond_flip_pool set claimable=claimable-v.gross where id=1;
 insert into public.diamond_flip_ledger(user_id,operation_key,event_type,available_delta,claimable_delta,burned_delta,details)
 values(p_user,'claim:'||v.id,'profit_claim',v.net,-v.gross,v.fee,jsonb_build_object('claim_id',v.id,'gross',v.gross::text,'fee_bps',v.fee_bps,'fee',v.fee::text,'net',v.net::text,'remainder_before',v.remainder_before,'remainder_after',v.remainder_after));
 update public.diamond_flip_claims set completed_at=clock_timestamp() where id=v.id returning * into v;
 return game_private.diamond_flip_claim_result(v);
end $$;

create or replace function game_private.diamond_flip_claim_guard() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
 if old.completed_at is not null then raise exception 'Completed claim is immutable'; end if;
 if tg_op='UPDATE' and (new.id,new.user_id,new.gross,new.fee_bps,new.fee,new.net,new.fee_version,new.created_at,new.expires_at,new.remainder_before,new.remainder_after,new.carry_version) is distinct from (old.id,old.user_id,old.gross,old.fee_bps,old.fee,old.net,old.fee_version,old.created_at,old.expires_at,old.remainder_before,old.remainder_after,old.carry_version) then raise exception 'Claim quote is immutable'; end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;

create function game_private.diamond_flip_quote_carry_guard() returns trigger
language plpgsql set search_path=pg_catalog as $$begin
 if new.carry_version<>1 or new.remainder_after<>mod(new.gross::numeric*new.fee_bps+new.remainder_before,10000) then raise exception 'Invalid fee remainder';end if;return new;end$$;
create trigger diamond_flip_quote_carry before insert on public.diamond_flip_claims for each row execute function game_private.diamond_flip_quote_carry_guard();


create or replace function game_private.diamond_flip_liquidity_internal(p_user uuid,p_key uuid,p_action text,p_amount bigint default 0,p_auto boolean default true,p_allow boolean default false,p_testing boolean default false) returns jsonb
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
  update public.diamond_flip_positions set shares=shares+v_shares,deposited=deposited+p_amount where user_id=p_user;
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
  update public.diamond_flip_positions set preference_revision=preference_revision+case when auto_reinvest is distinct from p_auto then 1 else 0 end,auto_reinvest=p_auto where user_id=p_user;
  insert into public.diamond_flip_ledger(user_id,operation_key,event_type,details) values(p_user,'liquidity:'||p_key,'mode',jsonb_build_object('request',d,'previous_auto',q.auto_reinvest));
 end if;
 return (select details from public.diamond_flip_ledger where user_id=p_user and operation_key='liquidity:'||p_key);
end $$;

create or replace function public.diamond_flip_liquidity(p_user uuid,p_key uuid,p_action text,p_amount bigint default 0,p_auto boolean default true,p_allow boolean default false,p_testing boolean default false) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$begin
 if p_action='mode' then raise exception 'Preference revision required. Refresh before saving.';end if;
 return game_private.diamond_flip_liquidity_internal(p_user,p_key,p_action,p_amount,p_auto,p_allow,p_testing);
end$$;
create function public.diamond_flip_set_preference(p_user uuid,p_key uuid,p_auto boolean,p_expected_revision bigint) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare q public.diamond_flip_positions%rowtype;l public.diamond_flip_ledger%rowtype;
begin
 perform 1 from public.diamond_flip_pool where id=1 for update;
 select * into l from public.diamond_flip_ledger where user_id=p_user and operation_key='liquidity:'||p_key;
 if found then
 if l.details->'request' is distinct from jsonb_build_object('action','mode','amount','0','auto',p_auto) then raise exception 'Idempotency key conflict';end if;return l.details;end if;
 select * into strict q from public.diamond_flip_positions where user_id=p_user for update;
 if p_expected_revision is null or q.preference_revision<>p_expected_revision then raise exception 'Preference changed in another session. Refresh before saving.';end if;
 return game_private.diamond_flip_liquidity_internal(p_user,p_key,'mode',0,p_auto,false,false);
end$$;


create or replace function game_private.diamond_flip_admin_internal(p_actor uuid,p_values jsonb default null,p_reason text default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; n public.diamond_flip_config%rowtype; p public.diamond_flip_pool%rowtype; v_effective text; v_config jsonb;
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 select * into strict p from public.diamond_flip_pool where id=1 for update;
 select * into strict c from public.diamond_flip_config where id=1 for update;
 if p_values is not null then
  if length(btrim(coalesce(p_reason,'')))<8 or jsonb_typeof(p_values)<>'object' or exists(select 1 from jsonb_object_keys(p_values) k where k not in ('state','launch_at','audience','min_wager','max_wager','wager_increment','min_deposit','min_pool','single_risk_bps','combined_risk_bps','fee_bps','claim_fee_bps')) then raise exception 'Invalid configuration or audit reason'; end if;
  if exists(select 1 from jsonb_each(p_values) v where v.key in ('fee_bps','claim_fee_bps') and (jsonb_typeof(v.value)<>'number' or v.value::text !~ '^[0-9]+$')) then raise exception 'Fee rates must be integer basis points'; end if;
  if (p_values ? 'fee_bps' and (p_values->>'fee_bps')::numeric>9900) or (p_values ? 'claim_fee_bps' and (p_values->>'claim_fee_bps')::numeric>10000) then raise exception 'Fee rate out of range'; end if;
  select * into n from jsonb_populate_record(c,p_values);
  if n.state not in ('active','coming_soon','paused') then raise exception 'Invalid configuration or audit reason'; end if;
  if n.state='coming_soon' and (n.launch_at is null or n.launch_at<=statement_timestamp()) then raise exception 'Launch time must be in the future'; end if;
  if n.state in ('active','paused') then n.launch_at:=null; end if;
  if n.fee_bps not between 0 and 9900 or n.claim_fee_bps not between 0 and 10000 then raise exception 'Fee rate out of range'; end if;
  if p.exposure>floor(p.equity::numeric*n.combined_risk_bps/10000) or exists(select 1 from public.diamond_flip_flips where status='accepted' and net_wager>floor(p.equity::numeric*n.single_risk_bps/10000)) then raise exception 'Settings must preserve accepted exposure backing'; end if;
  update public.diamond_flip_config set revision=revision+1,fee_bps=n.fee_bps,claim_fee_bps=n.claim_fee_bps,claim_fee_version=case when n.claim_fee_bps<>c.claim_fee_bps then gen_random_uuid() else c.claim_fee_version end,
   state=n.state,visible=true,armed=false,launch_at=n.launch_at,readiness_approved=false,audience=n.audience,min_wager=n.min_wager,max_wager=n.max_wager,wager_increment=n.wager_increment,min_deposit=n.min_deposit,min_pool=n.min_pool,single_risk_bps=n.single_risk_bps,combined_risk_bps=n.combined_risk_bps,
   availability_version=case when (n.launch_at,n.state) is distinct from (c.launch_at,c.state) then gen_random_uuid() else c.availability_version end,updated_at=clock_timestamp() where id=1 returning * into n;
  update public.earn_activities set enabled=true where id='diamond_flip';
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values) values(p_actor,'super_admin','diamond_flip_config','diamond_flip','1',p_reason,to_jsonb(c),to_jsonb(n));
  c:=n;
 end if;
 v_effective:=game_private.diamond_flip_state(false);
 v_config:=to_jsonb(c);
 if v_effective='active' and c.state='coming_soon' then v_config:=jsonb_set(jsonb_set(v_config,'{state}','"active"'::jsonb),'{launch_at}','null'::jsonb); end if;
 return jsonb_build_object('config',v_config,'pool',jsonb_build_object('equity',p.equity::text,'exposure',p.exposure::text,'claimable',p.claimable::text,'withdrawals',p.withdrawals::text,'shares',p.shares::text),
  'state',v_effective,'reconciled',game_private.diamond_flip_reconciled(),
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

drop function public.diamond_flip_admin(uuid,jsonb,text);
create function public.diamond_flip_admin(p_actor uuid,p_values jsonb default null,p_reason text default null,p_expected_revision bigint default null,p_resume boolean default false) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype;r jsonb;v jsonb:=p_values;
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required';end if;
 perform 1 from public.diamond_flip_pool where id=1 for update;
 select * into strict c from public.diamond_flip_config where id=1 for update;
 if p_values is not null then
 if p_expected_revision is null or p_expected_revision<>c.revision then raise exception 'Settings changed in another session. Refresh before saving.';end if;
 if c.state='paused' and coalesce(p_values->>'state','paused')<>'paused' and not coalesce(p_resume,false) then raise exception 'Explicit resume required';end if;
 -- A passed schedule is already effectively Active; normalize only when not paused.
 if c.state='coming_soon' and c.launch_at<=statement_timestamp() and not (v ? 'state') then v:=v||'{"state":"active"}';end if;
 end if;
 r:=game_private.diamond_flip_admin_internal(p_actor,v,p_reason);
 r:=jsonb_set(r,'{config,revision}',to_jsonb((r#>>'{config,revision}')::text));
 return r||jsonb_build_object('recovery',jsonb_build_object(
 'flips',(select coalesce(jsonb_agg(to_jsonb(f)),'[]') from (select id,status,attempts,last_error,last_attempt_at,next_retry_at,net_wager::text as exposure,accepted_at from public.diamond_flip_flips where status='accepted' order by next_retry_at,id limit 100)f),
 'withdrawals',(select coalesce(jsonb_agg(to_jsonb(w)),'[]') from (select id,status,attempts,last_error,last_attempt_at,next_retry_at,eligible_at,amount::text from public.diamond_flip_withdrawals where status='cooldown' order by next_retry_at,id limit 100)w)));
end$$;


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
   'availableLiquidity',(p.equity-p.exposure)::text,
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
 update public.diamond_flip_flips set last_attempt_at=clock_timestamp(),status='completed',outcome=v_outcome,payout=v_payout,seed_reveal=encode(v_seed,'hex'),completed_at=clock_timestamp(),last_error=null where id=f.id;
end $$;

create or replace function game_private.diamond_flip_release(p_id uuid) returns void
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
 update public.diamond_flip_withdrawals set last_attempt_at=clock_timestamp(),status='completed',completed_at=clock_timestamp(),last_error=null where id=w.id;
 insert into public.diamond_flip_ledger(user_id,operation_key,event_type,available_delta,withdrawal_delta,details) values(w.user_id,'release:'||w.id,'withdrawal_completed',w.amount,-w.amount,jsonb_build_object('withdrawal_id',w.id));
 insert into public.user_notifications(recipient_user_id,title,message) values(w.user_id,'Liquidity withdrawal completed',w.amount||' diamonds have been credited to your available wallet. Withdrawal fee: 0 diamonds.');
end $$;

create or replace function public.diamond_flip_tick() returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare r record;v_processed integer:=0;v_failed integer:=0;v_started timestamptz:=clock_timestamp();
begin
 perform 1 from public.diamond_flip_pool where id=1 for update;
 for r in select id from public.diamond_flip_flips where status='accepted' and next_retry_at<=statement_timestamp() order by next_retry_at,id limit 100 loop
 exit when clock_timestamp()>v_started+interval '2 seconds';
 begin
 perform public.diamond_flip_finalize(r.id);v_processed:=v_processed+1;
 exception when others then
 update public.diamond_flip_flips set attempts=attempts+1,last_attempt_at=clock_timestamp(),next_retry_at=clock_timestamp()+make_interval(secs=>least(3600,30*power(2,least(attempts,7)))::integer),last_error='Settlement requires retry ('||sqlstate||')' where id=r.id;v_failed:=v_failed+1;
 end;end loop;
 for r in select id from public.diamond_flip_withdrawals where status='cooldown' and eligible_at<=statement_timestamp() and next_retry_at<=statement_timestamp() order by next_retry_at,id limit 100 loop
 exit when clock_timestamp()>v_started+interval '4 seconds';
 begin
 perform game_private.diamond_flip_release(r.id);v_processed:=v_processed+1;
 exception when others then
 update public.diamond_flip_withdrawals set attempts=attempts+1,last_attempt_at=clock_timestamp(),next_retry_at=clock_timestamp()+make_interval(secs=>least(3600,30*power(2,least(attempts,7)))::integer),last_error='Withdrawal requires retry ('||sqlstate||')' where id=r.id;v_failed:=v_failed+1;
 end;end loop;
 if clock_timestamp()>v_started+interval '5 seconds' then return jsonb_build_object('processed',v_processed,'failed',v_failed);end if;
 -- Cleanup only never-accepted evidence, bounded per tick; accepted/completed proofs persist.
 update public.diamond_flip_flips set status='expired' where id in (select id from public.diamond_flip_flips where status='prepared' and created_at<clock_timestamp()-interval '15 minutes' order by created_at limit 100);
 for r in select id from public.diamond_flip_flips where status='expired' and created_at<clock_timestamp()-interval '7 days' order by created_at limit 100 loop
 delete from game_private.diamond_flip_seeds where flip_id=r.id;delete from public.diamond_flip_flips where id=r.id;
 end loop;
 delete from game_private.diamond_flip_budgets where ctid in(select ctid from game_private.diamond_flip_budgets where window_at<clock_timestamp()-interval '1 day' limit 1000);
 return jsonb_build_object('processed',v_processed,'failed',v_failed);
end$$;
-- Explicit audited retry does not edit wallets, reserves, proof or outcome.
create function public.diamond_flip_retry(p_actor uuid,p_id uuid,p_kind text,p_reason text) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') or length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Invalid recovery authorization or reason';end if;
 perform 1 from public.diamond_flip_pool where id=1 for update;
 if p_kind='flip' then update public.diamond_flip_flips set next_retry_at=clock_timestamp() where id=p_id and status='accepted';
 elsif p_kind='withdrawal' then update public.diamond_flip_withdrawals set next_retry_at=clock_timestamp() where id=p_id and status='cooldown';else raise exception 'Invalid recovery kind';end if;
 if not found then raise exception 'Pending operation not found';end if;
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values)values(p_actor,'super_admin','diamond_flip_retry',p_kind,p_id::text,p_reason,null,jsonb_build_object('retryRequested',true));
end$$;
-- Slow independent audit deliberately stays outside gameplay. Compare totals to original records.
create function public.diamond_flip_reconciliation(p_actor uuid) returns jsonb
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
 'accepted_exposure',(select coalesce(sum(net_wager),0) from public.diamond_flip_flips where status='accepted'),
 'providers',(select count(*) from public.diamond_flip_positions where shares>0)) from game_private.diamond_flip_totals t where id=1),
 'walletAvailable',(select coalesce(sum(available_diamonds::numeric),0)::text from public.diamond_wallets),
 'walletReserved',(select coalesce(sum(reserved_diamonds::numeric),0)::text from public.diamond_wallets),
 'gameWalletDelta',(select coalesce(sum(available_delta::numeric+reserved_delta),0)::text from public.diamond_flip_ledger),
 'gameLedgerConserved',(select coalesce(sum(available_delta::numeric+reserved_delta+equity_delta+claimable_delta+withdrawal_delta+burned_delta),0)=0 from public.diamond_flip_ledger));
end$$;


create or replace function public.diamond_flip_diagnostics(p_actor uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare tables_ready boolean; rls_ready boolean; grants_ready boolean; rpcs_ready boolean; reconciled boolean; terms_ready boolean; registry_ready boolean; database_ready boolean; financial_ready boolean; reason text;
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 select bool_and(c.oid is not null),bool_and(coalesce(c.relrowsecurity,false)),
  bool_and(case when c.oid is null then false else has_table_privilege('service_role',c.oid,'SELECT') and not has_table_privilege('authenticated',c.oid,'SELECT') and not has_table_privilege('authenticated',c.oid,'INSERT') and not has_table_privilege('service_role',c.oid,'UPDATE') end)
 into tables_ready,rls_ready,grants_ready from unnest(array['diamond_flip_config','diamond_flip_pool','diamond_flip_positions','diamond_flip_terms','diamond_flip_terms_acceptances','diamond_flip_flips','diamond_flip_withdrawals','diamond_flip_ledger','diamond_flip_claims']) n left join pg_class c on c.oid=to_regclass('public.'||n);
 select bool_and(case when oid is null then false else has_function_privilege('service_role',oid,'EXECUTE') and not has_function_privilege('authenticated',oid,'EXECUTE') and not has_function_privilege('anon',oid,'EXECUTE') end) into rpcs_ready
 from (select to_regprocedure(signature)::oid as oid from unnest(array['public.diamond_flip_set_preference(uuid,uuid,boolean,bigint)','public.diamond_flip_budget(uuid,text)','public.diamond_flip_retry(uuid,uuid,text,text)','public.diamond_flip_reconciliation(uuid)','public.diamond_flip_accept_terms(uuid,text)','public.diamond_flip_prepare(uuid,boolean,boolean)','public.diamond_flip_accept(uuid,uuid,bigint,text,text,boolean,boolean,integer)','public.diamond_flip_finalize(uuid)','public.diamond_flip_liquidity(uuid,uuid,text,bigint,boolean,boolean,boolean)','public.diamond_flip_claim_preview(uuid)','public.diamond_flip_claim(uuid,uuid)','public.diamond_flip_snapshot(uuid,boolean,integer)','public.diamond_flip_availability(uuid,uuid,boolean)','public.diamond_flip_tick()','public.diamond_flip_admin(uuid,jsonb,text,bigint,boolean)']) signature) f;
 reconciled:=game_private.diamond_flip_reconciled();
 terms_ready:=exists(select 1 from public.diamond_flip_terms t join public.diamond_flip_config c on c.terms_version=t.version where c.id=1);
 registry_ready:=exists(select 1 from public.earn_activities where id='diamond_flip' and activity_type='game' and route='/earn-more/diamond-flip');
 database_ready:=tables_ready and rls_ready and grants_ready and rpcs_ready and registry_ready;
 financial_ready:=database_ready and reconciled and terms_ready;
 reason:=case when not tables_ready then 'Required Diamond Flip tables are missing.' when not rls_ready or not grants_ready or not rpcs_ready then 'Diamond Flip RLS or server RPC permissions are incomplete.' when not reconciled then 'Pool and ledger reconciliation failed.' when not terms_ready then 'Current Diamond Flip terms are missing.' when not registry_ready then 'Diamond Flip is missing from the Earn More Games registry.' else null end;
 return jsonb_build_object('migrationVersion','202611110007','databaseReady',database_ready,'financialReady',financial_ready,'readinessReason',reason,'reconciled',reconciled,'registryReady',registry_ready,'currentTermsReady',terms_ready,
  'currentUserEligible',not public.admin_user_is_restricted(p_actor) and exists(select 1 from public.diamond_flip_terms_acceptances a join public.diamond_flip_config c on c.terms_version=a.version where a.user_id=p_actor and c.id=1) and not coalesce((select (setting_value->>'enabled')::boolean from public.admin_platform_settings where setting_key='maintenance'),true) and exists(select 1 from public.diamond_flip_config c where c.id=1 and (c.audience='everyone' or exists(select 1 from public.user_subscriptions s where s.user_id=p_actor and s.status='active' and s.plan_id<>'free' and s.activated_at<=clock_timestamp() and s.expires_at>clock_timestamp()))));
end $$;

create function game_private.diamond_flip_rebuild_totals(p_actor uuid,p_reason text) returns void
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') or length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Invalid reconciliation authorization';end if;
 perform 1 from public.diamond_flip_pool where id=1 for update;
 lock table public.diamond_flip_ledger,public.diamond_flip_positions,public.diamond_flip_flips,public.diamond_flip_withdrawals in share row exclusive mode;
 if game_private.diamond_flip_reconciled_deep() is distinct from true then raise exception 'Source financial records do not reconcile; rebuild refused';end if;
insert into game_private.diamond_flip_totals
select 1,coalesce(sum(equity_delta),0),coalesce(sum(claimable_delta),0),coalesce(sum(withdrawal_delta),0),coalesce(sum(burned_delta),0),
 coalesce(sum(burned_delta) filter(where event_type='settlement'),0),coalesce(sum(burned_delta) filter(where event_type='profit_claim'),0),
 (select coalesce(sum(wager),0) from public.diamond_flip_flips where status in ('accepted','completed')),
 (select coalesce(sum(shares),0) from public.diamond_flip_positions),
 (select coalesce(sum(claimable),0) from public.diamond_flip_positions),
 (select coalesce(sum(amount),0) from public.diamond_flip_withdrawals where status='cooldown'),
 (select coalesce(sum(net_wager),0) from public.diamond_flip_flips where status='accepted'),
 (select count(*) from public.diamond_flip_positions where shares>0)
from public.diamond_flip_ledger where true
on conflict(id)do update set ledger_equity=excluded.ledger_equity,ledger_claimable=excluded.ledger_claimable,ledger_withdrawals=excluded.ledger_withdrawals,burned=excluded.burned,trader_burned=excluded.trader_burned,claim_burned=excluded.claim_burned,wagered=excluded.wagered,position_shares=excluded.position_shares,position_claimable=excluded.position_claimable,pending_withdrawals=excluded.pending_withdrawals,accepted_exposure=excluded.accepted_exposure,providers=excluded.providers;
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values)values(p_actor,'super_admin','diamond_flip_totals_rebuild','diamond_flip','1',p_reason,null,jsonb_build_object('sourceVerified',true));
end$$;

-- Every new helper loses default PUBLIC execute. Only public entrypoints get service execute.
do $$declare f record;begin
 for f in select p.oid::regprocedure as signature,n.nspname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in('public','game_private') and p.proname like 'diamond_flip_%' loop
 execute format('revoke all on function %s from public,anon,authenticated,service_role',f.signature);
 if f.nspname='public' then execute format('grant execute on function %s to service_role',f.signature);end if;
 end loop;
end$$;
notify pgrst,'reload schema';
commit;
