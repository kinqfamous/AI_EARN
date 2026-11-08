-- Predict Number. All monetary mutations run as service_role-only transactions.
create schema if not exists game_private;
revoke all on schema game_private from public, anon, authenticated, service_role;

create table public.earn_activities (
  id text primary key, activity_type text not null, display_name text not null,
  description text not null, enabled boolean not null default false,
  route text not null, eligibility jsonb not null default '{}'::jsonb,
  configuration jsonb not null default '{}'::jsonb
);
insert into public.earn_activities(id,activity_type,display_name,description,route)
values ('predict_number','game','Predict Number','Choose a number and share the prize pool if it wins.','/earn-more/predict-number');
update public.earn_activities set enabled=true where id='predict_number';

create table public.prediction_terms (
  version text primary key, reference text not null unique, body text not null,
  effective_at timestamptz not null default now(), active boolean not null default false
);
create unique index prediction_one_active_terms on public.prediction_terms(active) where active;
insert into public.prediction_terms(version,reference,body,active) values (
 '2026-11-08','predict-number/2026-11-08',
 E'1. Choose a number and enter using diamonds. Published round settings control entry limits, prize pools, duration, eligibility, fees, and allowed numbers.\n2. A platform fee applies to completed rounds, including rounds with no winner. Correct entries share the pool after the fee. If nobody wins, participants receive refunds after the fee.\n3. Winning numbers are revealed after the countdown. You can lose diamonds; winning is not guaranteed. Participate responsibly and risk only diamonds you can afford to lose.\n4. AI EARN provides no financial or investment advice. You must comply with your jurisdiction’s laws and age requirements. AI EARN does not authorize illegal participation and, to the extent legally permitted, is not responsible for user violations.\n5. Cheating, automation abuse, account manipulation, and exploitation are prohibited. Technical failures may require investigation, cancellation, and appropriate refunds. You agree to each round’s published rules.', true);
create table public.prediction_terms_acceptances (
 user_id uuid not null references auth.users(id) on delete restrict,
 terms_version text not null references public.prediction_terms(version),
 terms_reference text not null, accepted_at timestamptz not null default now(),
 primary key(user_id,terms_version)
);

create table public.prediction_config (
 id smallint primary key default 1 check(id=1), enabled boolean not null default false,
 auto_create boolean not null default false,
 entry_cost bigint not null default 10 check(entry_cost between 1 and 9007199254740991),
 max_user_diamonds bigint not null default 30 check(max_user_diamonds between 1 and 9007199254740991),
 max_pool bigint not null default 1000 check(max_pool between 1 and 9007199254740991),
 fee_bps integer not null default 1000 check(fee_bps between 0 and 9999),
 duration_seconds integer not null default 3600 check(duration_seconds between 60 and 2592000),
 audience text not null default 'everyone' check(audience in ('everyone','subscribers')),
 number_min integer not null default 0,
 number_max integer not null default 9,
 number_options integer generated always as (number_max-number_min+1) stored,
 updated_at timestamptz not null default now(), updated_by uuid references auth.users(id),
 check(max_user_diamonds>=entry_cost and max_user_diamonds%entry_cost=0),
 check(max_pool>=entry_cost and max_pool%entry_cost=0),
 check(number_max>=number_min and number_max-number_min between 1 and 29)
);
insert into public.prediction_config(id) values(1);

create table public.prediction_rounds (
 id uuid primary key default gen_random_uuid(),
 status text not null check(status in ('scheduled','open','entries_closed','settling','completed','settlement_failed','cancelled')),
 entry_cost bigint not null check(entry_cost between 1 and 9007199254740991), max_user_diamonds bigint not null check(max_user_diamonds between entry_cost and 9007199254740991),
 max_pool bigint not null check(max_pool between entry_cost and 9007199254740991), fee_bps integer not null check(fee_bps between 0 and 9999),
 audience text not null check(audience in ('everyone','subscribers')),
 number_min integer not null, number_max integer not null,
 number_options integer generated always as (number_max-number_min+1) stored,
 terms_version text not null references public.prediction_terms(version),
 opens_at timestamptz not null, closes_at timestamptz not null,
 seed_commitment text not null check(seed_commitment ~ '^[0-9a-f]{64}$'),
 seed_reveal text, draw_counter integer, winning_number integer,
 pool bigint not null default 0 check(pool>=0 and pool<=max_pool),
 entry_count integer not null default 0 check(entry_count>=0),
 completed_at timestamptz, cancelled_at timestamptz, cancellation_reason text,
 last_error text, created_at timestamptz not null default now(),
 check(max_user_diamonds%entry_cost=0 and max_pool%entry_cost=0),
 check(number_max>=number_min and number_max-number_min between 1 and 29),
 check(closes_at>opens_at),
 check(winning_number is null or winning_number between number_min and number_max),
 check(status<>'completed' or (completed_at is not null and winning_number is not null and seed_reveal is not null and draw_counter is not null)),
 check(status<>'cancelled' or (cancelled_at is not null and cancellation_reason is not null))
);
create unique index prediction_one_live_round on public.prediction_rounds((true)) where status in ('scheduled','open','entries_closed','settling','settlement_failed');
create index prediction_rounds_recent on public.prediction_rounds(created_at desc);
create table game_private.prediction_seeds (
 round_id uuid primary key references public.prediction_rounds(id) on delete restrict,
 seed bytea not null check(octet_length(seed)=32)
);

create table public.prediction_entries (
 id uuid primary key default gen_random_uuid(), round_id uuid not null references public.prediction_rounds(id) on delete restrict,
 user_id uuid not null references auth.users(id) on delete restrict,
 idempotency_key uuid not null, number integer not null, stake bigint not null check(stake>0),
 created_at timestamptz not null default now(), unique(user_id,idempotency_key), unique(id,round_id,user_id)
);
create index prediction_entries_user_recent on public.prediction_entries(user_id,created_at desc);
create index prediction_entries_round on public.prediction_entries(round_id,id);
create table public.prediction_settlements (
 round_id uuid primary key references public.prediction_rounds(id) on delete restrict,
 gross_pool bigint not null check(gross_pool>=0), fee bigint not null check(fee>=0),
 distributable bigint not null check(distributable>=0), winning_entries integer not null check(winning_entries>=0),
 settled_at timestamptz not null default now(), check(gross_pool=fee+distributable)
);
create table public.prediction_allocations (
 id uuid primary key default gen_random_uuid(), entry_id uuid not null unique,
 round_id uuid not null references public.prediction_rounds(id) on delete restrict,
 user_id uuid not null references auth.users(id) on delete restrict,
 amount bigint not null check(amount>0), created_at timestamptz not null default now(), claimed_at timestamptz,
 foreign key(entry_id,round_id,user_id) references public.prediction_entries(id,round_id,user_id)
);
create index prediction_allocations_recent on public.prediction_allocations(created_at desc);
create index prediction_allocations_unclaimed on public.prediction_allocations(user_id) where claimed_at is null;
create table public.prediction_refunds (
 entry_id uuid primary key,
 round_id uuid not null references public.prediction_rounds(id) on delete restrict,
 user_id uuid not null references auth.users(id) on delete restrict,
 amount bigint not null check(amount>=0), reason text not null check(reason in ('no_winner','cancelled')),
 created_at timestamptz not null default now(),
 foreign key(entry_id,round_id,user_id) references public.prediction_entries(id,round_id,user_id)
);
create table public.prediction_fee_burns (
 round_id uuid primary key references public.prediction_rounds(id) on delete restrict,
 amount bigint not null check(amount>=0), created_at timestamptz not null default now()
);
create table public.prediction_wallet_ledger (
 id uuid primary key default gen_random_uuid(), round_id uuid not null references public.prediction_rounds(id) on delete restrict,
 entry_id uuid references public.prediction_entries(id) on delete restrict,
 allocation_id uuid references public.prediction_allocations(id) on delete restrict,
 user_id uuid not null references auth.users(id) on delete restrict,
 event_type text not null check(event_type in ('entry_reserve','stake_settle','fee_burn','no_winner_refund','cancel_refund','claim')),
 available_delta bigint not null default 0, reserved_delta bigint not null default 0, burned_delta bigint not null default 0,
 created_at timestamptz not null default now(),
 check(available_delta<>0 or reserved_delta<>0 or burned_delta<>0),
 check(
  (event_type='entry_reserve' and available_delta<0 and reserved_delta=-available_delta and burned_delta=0) or
  (event_type='stake_settle' and available_delta=0 and reserved_delta<0 and burned_delta=0) or
  (event_type='fee_burn' and available_delta=0 and reserved_delta=0 and burned_delta>0) or
  (event_type='no_winner_refund' and available_delta>0 and reserved_delta=0 and burned_delta=0) or
  (event_type='cancel_refund' and available_delta>0 and reserved_delta=-available_delta and burned_delta=0) or
  (event_type='claim' and available_delta>0 and reserved_delta=0 and burned_delta=0)
 )
);
create unique index prediction_ledger_entry_event on public.prediction_wallet_ledger(entry_id,event_type) where entry_id is not null;
create unique index prediction_ledger_allocation_claim on public.prediction_wallet_ledger(allocation_id) where event_type='claim';

-- No direct client writes or seed reads. Server routes use narrowly granted RPCs.
DO $$ declare t text; begin
 foreach t in array array['earn_activities','prediction_terms','prediction_terms_acceptances','prediction_config','prediction_rounds','prediction_entries','prediction_settlements','prediction_allocations','prediction_refunds','prediction_fee_burns','prediction_wallet_ledger'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public, anon, authenticated, service_role',t);
  execute format('grant select on public.%I to service_role',t);
 end loop;
end $$;
revoke all on game_private.prediction_seeds from public, anon, authenticated, service_role;


-- Rule snapshots and published Terms text cannot be rewritten after creation.
create or replace function public.prediction_round_snapshot_guard() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
 if row(new.entry_cost,new.max_user_diamonds,new.max_pool,new.fee_bps,new.audience,new.number_min,new.number_max,new.terms_version,new.opens_at,new.closes_at,new.seed_commitment)
    is distinct from row(old.entry_cost,old.max_user_diamonds,old.max_pool,old.fee_bps,old.audience,old.number_min,old.number_max,old.terms_version,old.opens_at,old.closes_at,old.seed_commitment) then
  raise exception 'Published round rules are immutable';
 end if;
 return new;
end $$;
create trigger prediction_round_snapshot_immutable before update on public.prediction_rounds
for each row execute function public.prediction_round_snapshot_guard();
create or replace function public.prediction_terms_guard() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
 if row(new.version,new.reference,new.body,new.effective_at) is distinct from row(old.version,old.reference,old.body,old.effective_at) then
  raise exception 'Published prediction terms are immutable';
 end if;
 return new;
end $$;
create trigger prediction_terms_text_immutable before update on public.prediction_terms
for each row execute function public.prediction_terms_guard();
revoke all on function public.prediction_round_snapshot_guard(),public.prediction_terms_guard() from public,anon,authenticated,service_role;

create or replace function public.prediction_accept_terms(p_user_id uuid,p_version text)
returns void language plpgsql security definer set search_path=pg_catalog,public,extensions,game_private as $$
declare v_reference text;
begin
 select reference into v_reference from public.prediction_terms t where t.version=p_version and (t.active or exists(select 1 from public.prediction_rounds r where r.terms_version=t.version and r.status in ('scheduled','open') and r.closes_at>clock_timestamp()));
 if v_reference is null then raise exception 'Current prediction terms required'; end if;
 insert into public.prediction_terms_acceptances(user_id,terms_version,terms_reference)
 values(p_user_id,p_version,v_reference) on conflict(user_id,terms_version) do nothing;
end $$;

create or replace function public.prediction_create_round(p_actor uuid,p_opens_at timestamptz)
returns uuid language plpgsql security definer set search_path=pg_catalog,public,extensions,game_private as $$
declare c public.prediction_config%rowtype; v_id uuid:=gen_random_uuid(); v_seed bytea:=gen_random_bytes(32); v_terms text;
begin
 if p_actor is not null and not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 select * into c from public.prediction_config where id=1 for update;
 if not c.enabled then raise exception 'Prediction game disabled'; end if;
 if p_actor is null and not c.auto_create then raise exception 'Automatic round creation disabled'; end if;
 if p_opens_at<clock_timestamp()-interval '1 minute' then raise exception 'Opening time is in the past'; end if;
 select version into v_terms from public.prediction_terms where active;
 if v_terms is null then raise exception 'No active prediction terms'; end if;
 insert into public.prediction_rounds(id,status,entry_cost,max_user_diamonds,max_pool,fee_bps,audience,number_min,number_max,terms_version,opens_at,closes_at,seed_commitment)
 values(v_id,case when p_opens_at<=clock_timestamp() then 'open' else 'scheduled' end,c.entry_cost,c.max_user_diamonds,c.max_pool,c.fee_bps,c.audience,c.number_min,c.number_max,v_terms,p_opens_at,p_opens_at+make_interval(secs=>c.duration_seconds),encode(digest(v_seed||uuid_send(v_id),'sha256'),'hex'));
 insert into game_private.prediction_seeds(round_id,seed) values(v_id,v_seed);
 if p_actor is not null then insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
 values(p_actor,'super_admin','prediction_round_created','prediction_round',v_id::text,'Scheduled or launched round',jsonb_build_object('opens_at',p_opens_at)); end if;
 return v_id;
end $$;

create or replace function public.prediction_update_config(p_actor uuid,p_values jsonb,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare c public.prediction_config%rowtype; v_old jsonb;
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 if length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Audit reason required'; end if;
 select * into c from public.prediction_config where id=1 for update;
 if p_values ? 'number_options' then
  if jsonb_typeof(p_values->'number_options')<>'number' then raise exception 'Prediction option count must be a whole number'; end if;
  if (p_values->>'number_options')::numeric<>trunc((p_values->>'number_options')::numeric)
     or (p_values->>'number_options')::numeric not between 2 and 30 then
   raise exception 'Prediction option count must be between 2 and 30';
  end if;
 end if;
 v_old:=to_jsonb(c);
 update public.prediction_config set
 enabled=coalesce((p_values->>'enabled')::boolean,c.enabled), auto_create=coalesce((p_values->>'auto_create')::boolean,c.auto_create),
 entry_cost=coalesce((p_values->>'entry_cost')::bigint,c.entry_cost), max_user_diamonds=coalesce((p_values->>'max_user_diamonds')::bigint,c.max_user_diamonds),
 max_pool=coalesce((p_values->>'max_pool')::bigint,c.max_pool), fee_bps=coalesce((p_values->>'fee_bps')::integer,c.fee_bps),
 duration_seconds=coalesce((p_values->>'duration_seconds')::integer,c.duration_seconds),audience=coalesce(p_values->>'audience',c.audience),
 number_min=case when p_values ? 'number_options' then 1 else c.number_min end,
 number_max=case when p_values ? 'number_options' then (p_values->>'number_options')::integer else c.number_max end,
 updated_at=now(),updated_by=p_actor where id=1 returning * into c;
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values)
 values(p_actor,'super_admin','prediction_config_updated','prediction_config','1',btrim(p_reason),v_old,to_jsonb(c));
 return to_jsonb(c);
end $$;

create or replace function public.prediction_enter(p_user_id uuid,p_round_id uuid,p_numbers integer[],p_keys uuid[])
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.prediction_rounds%rowtype; n integer; i integer; v_cost bigint; v_wallet bigint; v_existing integer; v_id uuid;
begin
 if array_length(p_numbers,1) is null or array_length(p_numbers,1)>100 or array_length(p_numbers,1)<>array_length(p_keys,1) then raise exception 'Invalid prediction batch'; end if;
 if exists(select 1 from unnest(p_keys) as keys(key) where key is null) or (select count(distinct key) from unnest(p_keys) as keys(key))<>array_length(p_keys,1) then raise exception 'Duplicate idempotency keys'; end if;
 select * into r from public.prediction_rounds where id=p_round_id for update;
 if not found then raise exception 'Round not found'; end if;
 select count(*) into v_existing from public.prediction_entries where user_id=p_user_id and idempotency_key=any(p_keys);
 if v_existing>0 then
  if v_existing=array_length(p_keys,1) and not exists(select 1 from generate_subscripts(p_keys,1) s left join public.prediction_entries e on e.user_id=p_user_id and e.idempotency_key=p_keys[s] where e.round_id is distinct from p_round_id or e.number is distinct from p_numbers[s]) then
   return jsonb_build_object('replayed',true,'round_id',r.id,'pool',r.pool,'status',r.status,'available_diamonds',(select available_diamonds from public.diamond_wallets where user_id=p_user_id));
  end if;
  raise exception 'Idempotency key conflict';
 end if;
 if not (select enabled from public.prediction_config where id=1) then raise exception 'Prediction game disabled'; end if;
 if not exists(select 1 from public.prediction_terms_acceptances where user_id=p_user_id and terms_version=r.terms_version) then raise exception 'Prediction terms not accepted'; end if;
 if public.admin_user_is_restricted(p_user_id) then raise exception 'Account restricted'; end if;
 if coalesce((select (setting_value->>'enabled')::boolean from public.admin_platform_settings where setting_key='maintenance'),false) then raise exception 'Maintenance enabled'; end if;
 if r.audience='subscribers' and not exists(select 1 from public.user_subscriptions where user_id=p_user_id and status='active' and plan_id<>'free' and activated_at<=clock_timestamp() and expires_at>clock_timestamp()) then raise exception 'Active paid membership required'; end if;
 foreach n in array p_numbers loop if n is null or n<r.number_min or n>r.number_max then raise exception 'Invalid prediction number'; end if; end loop;
 -- A complete replay succeeds only if every key belongs to the same round and number.
 if r.status<>'open' or clock_timestamp()<r.opens_at or clock_timestamp()>=r.closes_at or r.pool+r.entry_cost>r.max_pool then raise exception 'Round closed'; end if;
 v_cost:=r.entry_cost*array_length(p_numbers,1);
 if (select count(*) from public.prediction_entries where round_id=r.id and user_id=p_user_id)+array_length(p_numbers,1)>r.max_user_diamonds/r.entry_cost then raise exception 'Personal entry limit'; end if;
 if r.pool+v_cost>r.max_pool then raise exception 'Pool capacity exceeded'; end if;
 insert into public.diamond_wallets(user_id,available_diamonds) values(p_user_id,0) on conflict(user_id) do nothing;
 select available_diamonds into v_wallet from public.diamond_wallets where user_id=p_user_id for update;
 if v_wallet<v_cost then raise exception 'Insufficient available diamonds'; end if;
 update public.diamond_wallets set available_diamonds=available_diamonds-v_cost,reserved_diamonds=reserved_diamonds+v_cost,updated_at=now() where user_id=p_user_id;
 for i in 1..array_length(p_numbers,1) loop
  insert into public.prediction_entries(round_id,user_id,idempotency_key,number,stake) values(r.id,p_user_id,p_keys[i],p_numbers[i],r.entry_cost) returning id into v_id;
  insert into public.prediction_wallet_ledger(round_id,entry_id,user_id,event_type,available_delta,reserved_delta) values(r.id,v_id,p_user_id,'entry_reserve',-r.entry_cost,r.entry_cost);
 end loop;
 update public.prediction_rounds set pool=pool+v_cost,entry_count=entry_count+array_length(p_numbers,1),status=case when pool+v_cost+entry_cost>max_pool then 'entries_closed' else status end where id=r.id returning * into r;
 return jsonb_build_object('round_id',r.id,'pool',r.pool,'status',r.status,'available_diamonds',v_wallet-v_cost,'replayed',false);
end $$;

-- Unbiased draw: reject 256-bit samples above the largest multiple of choice count.
create or replace function game_private.prediction_draw(p_seed bytea,p_round_id uuid,p_min integer,p_max integer)
returns jsonb language plpgsql immutable set search_path=pg_catalog,public,extensions,game_private as $$
declare span numeric:=p_max::numeric-p_min+1; sample numeric; bytes bytea; i integer; counter integer:=0;
 limit_value numeric:=power(2::numeric,256)-mod(power(2::numeric,256),p_max::numeric-p_min+1);
begin
 loop
  bytes:=digest(p_seed||uuid_send(p_round_id)||int4send(counter),'sha256'); sample:=0;
  for i in 0..31 loop sample:=sample*256+get_byte(bytes,i); end loop;
  if sample<limit_value then return jsonb_build_object('number',p_min+mod(sample,span)::integer,'counter',counter); end if;
  counter:=counter+1;
  if counter>10000 then raise exception 'Draw could not produce unbiased sample'; end if;
 end loop;
end $$;

create or replace function public.prediction_finalize(p_round_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,extensions,game_private as $$
declare r public.prediction_rounds%rowtype; v_seed bytea; v_draw jsonb; v_winners integer; v_fee bigint; v_dist bigint; v_rank integer; e record; v_burn bigint; v_share bigint; v_refund bigint; v_total bigint:=0;
begin
 select * into r from public.prediction_rounds where id=p_round_id for update;
 if not found then raise exception 'Round not found'; end if;
 if r.status='completed' then return jsonb_build_object('status','completed','winning_number',r.winning_number); end if;
 if r.status='cancelled' then raise exception 'Cancelled round'; end if;
 if clock_timestamp()<r.closes_at then raise exception 'Round countdown active'; end if;
 if r.status not in ('open','entries_closed','settlement_failed','settling','scheduled') then raise exception 'Invalid round state'; end if;
 select seed into v_seed from game_private.prediction_seeds where round_id=r.id;
 if v_seed is null or encode(digest(v_seed||uuid_send(r.id),'sha256'),'hex')<>r.seed_commitment then
  update public.prediction_rounds set status='settlement_failed',last_error='Missing or corrupt committed seed' where id=r.id;
  return jsonb_build_object('status','settlement_failed');
 end if;
 v_draw:=game_private.prediction_draw(v_seed,r.id,r.number_min,r.number_max);
 select count(*) into v_winners from public.prediction_entries where round_id=r.id and number=(v_draw->>'number')::integer;
 v_fee:=floor(r.pool::numeric*r.fee_bps/10000)::bigint; v_dist:=r.pool-v_fee;
 -- Lock all participating wallets in a stable order. Entries remain reserved until this transaction commits.
 for e in select distinct user_id from public.prediction_entries where round_id=r.id order by user_id loop
  perform 1 from public.diamond_wallets where user_id=e.user_id for update;
 end loop;
 update public.prediction_rounds set status='settling' where id=r.id;
 for e in select id,user_id,stake,row_number() over(order by id) as rank from public.prediction_entries where round_id=r.id order by id loop
  -- Fee remainder goes to the first entries in UUID order.
  v_burn:=floor(v_fee::numeric*e.rank/r.entry_count)::bigint-floor(v_fee::numeric*(e.rank-1)/r.entry_count)::bigint;
  update public.diamond_wallets set reserved_diamonds=reserved_diamonds-e.stake,burned_diamonds=burned_diamonds+v_burn,updated_at=now() where user_id=e.user_id and reserved_diamonds>=e.stake;
  if not found then raise exception 'Missing reserved entry stake'; end if;
  insert into public.prediction_wallet_ledger(round_id,entry_id,user_id,event_type,reserved_delta) values(r.id,e.id,e.user_id,'stake_settle',-e.stake);
  if v_burn>0 then insert into public.prediction_wallet_ledger(round_id,entry_id,user_id,event_type,burned_delta) values(r.id,e.id,e.user_id,'fee_burn',v_burn); end if;
 end loop;
 if v_winners>0 then
  v_rank:=0;
  for e in select id,user_id from public.prediction_entries where round_id=r.id and number=(v_draw->>'number')::integer order by id loop
   v_rank:=v_rank+1;
   v_share:=floor(v_dist::numeric*v_rank/v_winners)::bigint-floor(v_dist::numeric*(v_rank-1)/v_winners)::bigint;
   if v_share>0 then insert into public.prediction_allocations(entry_id,round_id,user_id,amount) values(e.id,r.id,e.user_id,v_share); end if;
   v_total:=v_total+v_share;
  end loop;
 else
  v_rank:=0;
  for e in select id,user_id from public.prediction_entries where round_id=r.id order by id loop
   v_rank:=v_rank+1;
   v_refund:=floor(v_dist::numeric*v_rank/r.entry_count)::bigint-floor(v_dist::numeric*(v_rank-1)/r.entry_count)::bigint;
   insert into public.prediction_refunds(entry_id,round_id,user_id,amount,reason) values(e.id,r.id,e.user_id,v_refund,'no_winner');
   if v_refund>0 then
    update public.diamond_wallets set available_diamonds=available_diamonds+v_refund,updated_at=now() where user_id=e.user_id;
    insert into public.prediction_wallet_ledger(round_id,entry_id,user_id,event_type,available_delta) values(r.id,e.id,e.user_id,'no_winner_refund',v_refund);
   end if;
   v_total:=v_total+v_refund;
  end loop;
 end if;
 if v_total<>v_dist then raise exception 'Settlement does not reconcile'; end if;
 insert into public.prediction_settlements(round_id,gross_pool,fee,distributable,winning_entries,settled_at) values(r.id,r.pool,v_fee,v_dist,v_winners,clock_timestamp());
 if v_fee>0 then insert into public.prediction_fee_burns(round_id,amount) values(r.id,v_fee); end if;
 update public.prediction_rounds set status='completed',winning_number=(v_draw->>'number')::integer,draw_counter=(v_draw->>'counter')::integer,seed_reveal=encode(v_seed,'hex'),completed_at=clock_timestamp(),last_error=null where id=r.id;
 return jsonb_build_object('status','completed','winning_number',v_draw->>'number','fee',v_fee,'distributable',v_dist,'winning_entries',v_winners);
end $$;

create or replace function public.prediction_claim(p_user_id uuid,p_allocation_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare a public.prediction_allocations%rowtype; v_balance bigint;
begin
 select * into a from public.prediction_allocations where id=p_allocation_id for update;
 if not found or a.user_id<>p_user_id then raise exception 'Allocation not found'; end if;
 if not exists(select 1 from public.prediction_rounds where id=a.round_id and status='completed') then raise exception 'Round not completed'; end if;
 if a.claimed_at is null then
  update public.diamond_wallets set available_diamonds=available_diamonds+a.amount,updated_at=now() where user_id=a.user_id returning available_diamonds into v_balance;
  update public.prediction_allocations set claimed_at=clock_timestamp() where id=a.id;
  insert into public.prediction_wallet_ledger(round_id,entry_id,allocation_id,user_id,event_type,available_delta) values(a.round_id,a.entry_id,a.id,a.user_id,'claim',a.amount);
 else select available_diamonds into v_balance from public.diamond_wallets where user_id=a.user_id; end if;
 return jsonb_build_object('claimed_at',(select claimed_at from public.prediction_allocations where id=a.id),'amount',a.amount,'available_diamonds',v_balance);
end $$;

create or replace function public.prediction_cancel(p_actor uuid,p_round_id uuid,p_reason text)
returns void language plpgsql security definer set search_path=pg_catalog,public,extensions as $$
declare r public.prediction_rounds%rowtype; e record;
begin
 if p_actor is null or not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 if length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Cancellation reason required'; end if;
 select * into r from public.prediction_rounds where id=p_round_id for update;
 if not found or r.status in ('completed','cancelled') then raise exception 'Round cannot be cancelled'; end if;
 for e in select * from public.prediction_entries where round_id=r.id order by user_id,id loop
  update public.diamond_wallets set available_diamonds=available_diamonds+e.stake,reserved_diamonds=reserved_diamonds-e.stake,updated_at=now() where user_id=e.user_id and reserved_diamonds>=e.stake;
  if not found then raise exception 'Missing reserved entry stake'; end if;
  insert into public.prediction_refunds(entry_id,round_id,user_id,amount,reason) values(e.id,r.id,e.user_id,e.stake,'cancelled');
  insert into public.prediction_wallet_ledger(round_id,entry_id,user_id,event_type,available_delta,reserved_delta) values(r.id,e.id,e.user_id,'cancel_refund',e.stake,-e.stake);
 end loop;
 update public.prediction_rounds set status='cancelled',cancelled_at=clock_timestamp(),cancellation_reason=p_reason,
  seed_reveal=(select encode(seed,'hex') from game_private.prediction_seeds where round_id=r.id and encode(digest(seed||uuid_send(r.id),'sha256'),'hex')=r.seed_commitment) where id=r.id;
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason)
 values(p_actor,'super_admin','prediction_round_cancelled','prediction_round',r.id::text,btrim(p_reason));
end $$;

-- A DB-owned loop is called only by the Netlify scheduled function. A failed round
-- stays visible for admin investigation; later rounds are not created over it.
create or replace function public.prediction_tick()
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r record; v_processed integer:=0; v_failed integer:=0; v_result jsonb; c public.prediction_config%rowtype;
begin
 -- Keep overlapping minute ticks from racing while creating the next round.
 if not pg_try_advisory_xact_lock(7011,8432) then
  return jsonb_build_object('skipped','another prediction tick is running');
 end if;
 select * into c from public.prediction_config where id=1;
 -- Disabling entries must not strand existing reserved stakes.
 for r in select id,status,closes_at from public.prediction_rounds where status in ('scheduled','open','entries_closed','settling','settlement_failed') order by created_at limit 20 loop
  begin
   if r.status='scheduled' and r.closes_at>clock_timestamp() then update public.prediction_rounds set status='open' where id=r.id and status='scheduled' and opens_at<=clock_timestamp(); end if;
   if r.closes_at<=clock_timestamp() then v_result:=public.prediction_finalize(r.id); if v_result->>'status'='settlement_failed' then v_failed:=v_failed+1; else v_processed:=v_processed+1; end if; end if;
  exception when others then
   update public.prediction_rounds set status='settlement_failed',last_error=left(sqlerrm,500) where id=r.id and status<>'completed'; v_failed:=v_failed+1;
  end;
 end loop;
 if c.enabled and c.auto_create and not exists(select 1 from public.prediction_rounds where status in ('scheduled','open','entries_closed','settling','settlement_failed')) then
  perform public.prediction_create_round(null,clock_timestamp());
 end if;
 return jsonb_build_object('processed',v_processed,'failed',v_failed);
end $$;

-- No mutable ledger or acceptance history, including through service_role table access.
create or replace function public.prediction_immutable() returns trigger language plpgsql set search_path=pg_catalog as $$ begin raise exception 'Prediction history is immutable'; end $$;
DO $$ declare t text; begin
 foreach t in array array['prediction_entries','prediction_terms_acceptances','prediction_settlements','prediction_refunds','prediction_fee_burns','prediction_wallet_ledger'] loop
  execute format('create trigger immutable_%I before update or delete on public.%I for each row execute function public.prediction_immutable()',t,t);
 end loop;
end $$;

revoke all on function public.prediction_accept_terms(uuid,text),public.prediction_create_round(uuid,timestamptz),public.prediction_update_config(uuid,jsonb,text),public.prediction_enter(uuid,uuid,integer[],uuid[]),public.prediction_finalize(uuid),public.prediction_claim(uuid,uuid),public.prediction_cancel(uuid,uuid,text),public.prediction_tick() from public,anon,authenticated;
grant execute on function public.prediction_accept_terms(uuid,text),public.prediction_create_round(uuid,timestamptz),public.prediction_update_config(uuid,jsonb,text),public.prediction_enter(uuid,uuid,integer[],uuid[]),public.prediction_finalize(uuid),public.prediction_claim(uuid,uuid),public.prediction_cancel(uuid,uuid,text),public.prediction_tick() to service_role;
revoke all on function game_private.prediction_draw(bytea,uuid,integer,integer),public.prediction_immutable() from public,anon,authenticated,service_role;

create or replace function public.prediction_admin_retry(p_actor uuid,p_round_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_result jsonb;
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 if length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Audit reason required'; end if;
 v_result:=public.prediction_finalize(p_round_id);
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
 values(p_actor,'super_admin','prediction_settlement_retried','prediction_round',p_round_id::text,btrim(p_reason),v_result);
 return v_result;
end $$;
revoke all on function public.prediction_admin_retry(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.prediction_admin_retry(uuid,uuid,text) to service_role;

create or replace function public.prediction_admin_report(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 return jsonb_build_object(
  'rounds',(select count(*) from public.prediction_rounds),
  'activeRounds',(select count(*) from public.prediction_rounds where status='open'),
  'entered',(select coalesce(sum(stake),0)::text from public.prediction_entries),
  'feesBurned',(select coalesce(sum(amount),0)::text from public.prediction_fee_burns),
  'allocated',(select coalesce(sum(amount),0)::text from public.prediction_allocations),
  'claimed',(select coalesce(sum(amount),0)::text from public.prediction_allocations where claimed_at is not null),
  'outstanding',(select coalesce(sum(amount),0)::text from public.prediction_allocations where claimed_at is null),
  'refunded',(select coalesce(sum(amount),0)::text from public.prediction_refunds),
  'pendingOrFailed',(select count(*) from public.prediction_rounds where status in ('settling','settlement_failed')),
  'participantsPerRound',coalesce((select jsonb_object_agg(round_id::text,participant_count) from (select round_id,count(distinct user_id) participant_count from public.prediction_entries group by round_id) participants),'{}'::jsonb)
 );
end $$;
revoke all on function public.prediction_admin_report(uuid) from public,anon,authenticated;
grant execute on function public.prediction_admin_report(uuid) to service_role;

create or replace function public.prediction_user_summary(p_user_id uuid)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object(
  'unclaimedDiamonds',coalesce((select sum(amount) from public.prediction_allocations where user_id=p_user_id and claimed_at is null),0)::text,
  'unclaimedCount',(select count(*) from public.prediction_allocations where user_id=p_user_id and claimed_at is null)
 );
$$;
revoke all on function public.prediction_user_summary(uuid) from public,anon,authenticated;
grant execute on function public.prediction_user_summary(uuid) to service_role;

-- Keep the existing public minted definition, and add game fees to global burns.
-- Report each burn source separately so withdrawal and game accounting remain distinct.
create or replace function public.get_public_diamond_totals()
returns jsonb language sql stable security definer set search_path = '' as $$
 with totals as (
  select
   coalesce((select pg_catalog.sum(e.eligible_diamonds) from public.eligible_chat_earning_events e),0)
   + coalesce((select pg_catalog.sum(r.diamonds) from public.referral_reward_ledger r where r.event_type='REFERRAL_COMMISSION'),0)
   + coalesce((select pg_catalog.sum(a.diamond_delta) from public.admin_reward_adjustments a where a.adjustment_type='support_compensation' and a.diamond_delta>0),0) as minted,
   coalesce((select pg_catalog.sum(l.burned_delta) from public.withdrawal_wallet_ledger l join public.withdrawals w on w.id=l.withdrawal_id
    where l.event_type='withdrawal_burn' and w.status='completed' and w.completed_at is not null and w.verified_payout_signature is not null),0) as withdrawal_burned,
   coalesce((select pg_catalog.sum(amount) from public.prediction_fee_burns),0) as prediction_burned
 )
 select pg_catalog.jsonb_build_object('totalDiamondsMinted',minted::text,
  'totalDiamondsBurned',(withdrawal_burned+prediction_burned)::text,
  'withdrawalDiamondsBurned',withdrawal_burned::text,
  'predictionDiamondsBurned',prediction_burned::text) from totals;
$$;
revoke all on function public.get_public_diamond_totals() from public,anon,authenticated;
grant execute on function public.get_public_diamond_totals() to service_role;
