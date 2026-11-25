begin;
create schema careers_private;
revoke all on schema careers_private from public, anon, authenticated;

create table careers_private.settings (
  id boolean primary key default true check (id),
  state text not null default 'coming_soon' check (state in ('coming_soon','live','maintenance')),
  registration_fee bigint not null default 10 check (registration_fee between 0 and 1000000),
  cv_fee bigint not null default 10 check (cv_fee between 0 and 1000000),
  scan_fee bigint not null default 10 check (scan_fee between 0 and 1000000),
  limits integer[] not null default array[5,10,10,20,20,20]
    check (cardinality(limits)=6 and array_position(limits,null) is null and 1<=all(limits) and 50>=all(limits)),
  jooble_enabled boolean not null default false,
  himalayas_enabled boolean not null default false,
  daily_provider_budget integer not null default 100 check (daily_provider_budget between 1 and 10000),
  request_timeout_ms integer not null default 4500 check (request_timeout_ms between 1000 and 10000),
  pdf_bytes integer not null default 5242880 check (pdf_bytes between 1024 and 8388608),
  pdf_pages integer not null default 10 check (pdf_pages between 1 and 30),
  revision bigint not null default 1
);
insert into careers_private.settings default values;

create table careers_private.entitlements (
  user_id uuid primary key references auth.users on delete cascade,
  registered_at timestamptz not null default now()
);
create table careers_private.profiles (
  user_id uuid primary key references careers_private.entitlements on delete cascade,
  profile jsonb not null check (jsonb_typeof(profile)='object' and octet_length(profile::text)<=80000),
  updated_at timestamptz not null default now()
);
create table careers_private.drafts (
  user_id uuid primary key references auth.users on delete cascade,
  profile jsonb not null check (jsonb_typeof(profile)='object' and octet_length(profile::text)<=80000),
  step integer not null check (step between 0 and 6)
);
create table careers_private.operations (
  user_id uuid not null references auth.users on delete cascade,
  id uuid not null,
  kind text not null check (kind in ('registration','cv','scan')),
  state text not null check (state in ('reserved','completed','empty','failed')),
  fee bigint not null check (fee>=0),
  result_limit integer not null check (result_limit between 0 and 50),
  result_count integer not null default 0 check (result_count>=0),
  partial boolean not null default false,
  lease uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '2 minutes',
  finished_at timestamptz,
  primary key(user_id,id)
);
create unique index careers_one_reserved on careers_private.operations(user_id) where state='reserved';
create index careers_user_operation_budget on careers_private.operations(user_id,kind,created_at desc);
create index careers_operation_analytics on careers_private.operations(kind,state,finished_at);
create table careers_private.cvs (
  user_id uuid not null references careers_private.profiles on delete cascade,
  id uuid not null,
  cv jsonb not null check (jsonb_typeof(cv)='object' and octet_length(cv::text)<=80000),
  created_at timestamptz not null default now(),
  primary key(user_id,id)
);
create table careers_private.uploads (
  user_id uuid primary key references careers_private.profiles on delete cascade,
  path text not null unique,
  digest text not null check (digest ~ '^[a-f0-9]{64}$')
);
create table careers_private.jobs (
  fingerprint text primary key,
  job jsonb not null check (jsonb_typeof(job)='object' and octet_length(job::text)<=25000),
  first_seen_at timestamptz not null default now()
);
create unique index careers_unique_provider_job on careers_private.jobs((job->>'provider'),(job->>'id'))
  where job ? 'provider' and job ? 'id';
create table careers_private.discoveries (
  user_id uuid not null references careers_private.profiles on delete cascade,
  fingerprint text not null references careers_private.jobs,
  operation_id uuid not null,
  score integer not null check (score between 0 and 100),
  explanations jsonb not null,
  status text not null default 'discovered' check (status in ('discovered','saved','applied','interviewing','hired','rejected')),
  notes text not null default '' check (char_length(notes)<=2000),
  discovered_at timestamptz not null default now(),
  applied_at timestamptz,
  interview_at timestamptz,
  hired_at timestamptz,
  primary key(user_id,fingerprint),
  foreign key(user_id,operation_id) references careers_private.operations
);
create index careers_discovery_pages on careers_private.discoveries(user_id,discovered_at desc,fingerprint);
create index careers_discovery_status on careers_private.discoveries(user_id,status,discovered_at desc);
create table careers_private.feedback (
  user_id uuid primary key references careers_private.profiles on delete cascade,
  rating integer not null check (rating between 1 and 5),
  body text not null check (char_length(body)<=1000),
  consent boolean not null default false,
  moderation text not null default 'pending' check (moderation in ('pending','approved','invalid')),
  updated_at timestamptz not null default now()
);
create table careers_private.provider_usage (
  provider text not null check (provider in ('jooble','himalayas')),
  day date not null,
  requests integer not null default 0,
  errors integer not null default 0,
  elapsed_ms bigint not null default 0,
  cache_hits integer not null default 0,
  primary key(provider,day)
);
create table careers_private.provider_cache (
  provider text not null,
  cache_key text not null,
  jobs jsonb not null,
  expires_at timestamptz not null,
  primary key(provider,cache_key)
);
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname='careers_private' loop
    execute format('alter table careers_private.%I enable row level security',t);
  end loop;
end $$;
revoke all on all tables in schema careers_private from public,anon,authenticated,service_role;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('careers-cvs','careers-cvs',false,8388608,array['application/pdf']);
-- Service-side upload, deletion and signed access are checked by owner before reaching Storage.

create function careers_private.tier(p_user uuid) returns integer language sql stable set search_path='' as $$
  select coalesce(max(array_position(array['free','starter','basic','pro','business','elite'],plan_id::text)),1)
  from public.user_subscriptions where user_id=p_user and status='active'
    and activated_at<=now() and expires_at>now()
$$;

create function careers_private.guard(p_user uuid,p_testing boolean) returns careers_private.settings
language plpgsql set search_path='' as $$
declare s careers_private.settings;
begin
  select * into strict s from careers_private.settings;
  if s.state='maintenance' or (s.state<>'live' and not p_testing) then
    raise exception 'CAREERS_UNAVAILABLE';
  end if;
  if public.admin_user_is_restricted(p_user) then raise exception 'CAREERS_RESTRICTED'; end if;
  return s;
end $$;

create function careers_private.check_wallet_maintenance() returns void language plpgsql set search_path='' as $$
begin
  if coalesce((select (setting_value->>'enabled')::boolean from public.admin_platform_settings where setting_key='maintenance'),true) then
    raise exception 'CAREERS_UNAVAILABLE';
  end if;
end $$;

create function careers_private.release_expired(p_user uuid) returns void language plpgsql set search_path='' as $$
declare release_fee bigint;
begin
  update careers_private.operations set state='failed',finished_at=now()
    where user_id=p_user and state='reserved' and expires_at<=clock_timestamp() returning fee into release_fee;
  if release_fee>0 then
    update public.diamond_wallets set reserved_diamonds=reserved_diamonds-release_fee,
      available_diamonds=available_diamonds+release_fee,updated_at=now()
      where user_id=p_user and reserved_diamonds>=release_fee;
    if not found then raise exception 'CAREERS_RECONCILIATION_REQUIRED'; end if;
  end if;
end $$;

create function public.careers_begin(p_user uuid,p_id uuid,p_kind text,p_fee bigint,p_testing boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s careers_private.settings; op careers_private.operations; fee_quote bigint; job_limit integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('careers:'||p_user,0));
  perform careers_private.release_expired(p_user);
  select * into op from careers_private.operations where user_id=p_user and id=p_id;
  if found then
    if op.kind<>p_kind then raise exception 'CAREERS_OPERATION_CONFLICT'; end if;
    return jsonb_build_object('state',op.state,'id',op.id,'count',op.result_count,'partial',op.partial);
  end if;
  s:=careers_private.guard(p_user,p_testing);
  perform careers_private.check_wallet_maintenance();
  if p_kind not in ('cv','scan') or not exists(select 1 from careers_private.profiles where user_id=p_user) then
    raise exception 'CAREERS_PROFILE_REQUIRED';
  end if;
  if exists(select 1 from careers_private.operations where user_id=p_user and state='reserved') then raise exception 'CAREERS_BUSY'; end if;
  if exists(select 1 from careers_private.operations where user_id=p_user and kind=p_kind and created_at>now()-interval '5 seconds') then
    raise exception 'CAREERS_RATE_LIMIT';
  end if;
  fee_quote:=case p_kind when 'cv' then s.cv_fee else s.scan_fee end;
  job_limit:=case p_kind when 'scan' then s.limits[careers_private.tier(p_user)] else 0 end;
  if p_fee is distinct from fee_quote then raise exception 'CAREERS_FEE_CHANGED'; end if;
  if fee_quote>0 then
    update public.diamond_wallets set available_diamonds=available_diamonds-fee_quote,
      reserved_diamonds=reserved_diamonds+fee_quote,updated_at=now()
      where user_id=p_user and available_diamonds>=fee_quote and burned_diamonds<=9223372036854775807-fee_quote;
    if not found then raise exception 'CAREERS_INSUFFICIENT_DIAMONDS'; end if;
  end if;
  insert into careers_private.operations(user_id,id,kind,state,fee,result_limit)
    values(p_user,p_id,p_kind,'reserved',fee_quote,job_limit) returning * into op;
  return jsonb_build_object('state','reserved','id',p_id,'lease',op.lease,'limit',job_limit);
end $$;

create function public.careers_save_profile(p_user uuid,p_id uuid,p_profile jsonb,p_fee bigint,p_testing boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s careers_private.settings; charged boolean:=false;
begin
  perform pg_advisory_xact_lock(hashtextextended('careers:'||p_user,0));
  s:=careers_private.guard(p_user,p_testing);
  if exists(select 1 from careers_private.operations where user_id=p_user and id=p_id) then
    if not exists(select 1 from careers_private.operations where user_id=p_user and id=p_id and kind='registration') then
      raise exception 'CAREERS_OPERATION_CONFLICT';
    end if;
    return jsonb_build_object('registered',true,'charged',false);
  end if;
  if not exists(select 1 from careers_private.entitlements where user_id=p_user) then
    perform careers_private.check_wallet_maintenance();
    if p_fee is distinct from s.registration_fee then raise exception 'CAREERS_FEE_CHANGED'; end if;
    if s.registration_fee>0 then
      update public.diamond_wallets set available_diamonds=available_diamonds-s.registration_fee,
        burned_diamonds=burned_diamonds+s.registration_fee,updated_at=now()
        where user_id=p_user and available_diamonds>=s.registration_fee and burned_diamonds<=9223372036854775807-s.registration_fee;
      if not found then raise exception 'CAREERS_INSUFFICIENT_DIAMONDS'; end if;
    end if;
    insert into careers_private.entitlements(user_id) values(p_user);
    insert into careers_private.operations(user_id,id,kind,state,fee,result_limit,result_count,finished_at)
      values(p_user,p_id,'registration','completed',s.registration_fee,0,1,now());
    insert into public.user_notifications(recipient_user_id,title,message)
      values(p_user,'Career profile registered','Your AI EARN Careers profile is ready.');
    charged:=s.registration_fee>0;
  end if;
  insert into careers_private.profiles(user_id,profile) values(p_user,p_profile)
    on conflict(user_id) do update set profile=excluded.profile,updated_at=now();
  delete from careers_private.drafts where user_id=p_user;
  return jsonb_build_object('registered',true,'charged',charged);
end $$;

create function public.careers_finish(p_user uuid,p_id uuid,p_lease uuid,p_payload jsonb,p_partial boolean,p_failed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare op careers_private.operations; item jsonb; delivered integer:=0; next_state text; fp text;
begin
  perform pg_advisory_xact_lock(hashtextextended('careers:'||p_user,0));
  select * into strict op from careers_private.operations where user_id=p_user and id=p_id;
  if op.state<>'reserved' then
    return jsonb_build_object('id',p_id,'state',op.state,'count',op.result_count,'partial',op.partial);
  end if;
  if p_lease is distinct from op.lease then raise exception 'CAREERS_OPERATION_CONFLICT'; end if;
  if op.expires_at<=clock_timestamp() then p_failed:=true; end if;
  if not p_failed and op.kind='cv' then
    insert into careers_private.cvs(user_id,id,cv) values(p_user,p_id,p_payload);
    insert into public.user_notifications(recipient_user_id,title,message)
      values(p_user,'Your CV is ready','Review and download your new CV in AI EARN Careers.');
    delivered:=1;
  elsif not p_failed and op.kind='scan' then
    -- Serialize short scan commits that may share provider records. Provider calls run outside this lock.
    perform pg_advisory_xact_lock(hashtextextended('careers:shared-jobs',0));
    for item in select value from jsonb_array_elements(p_payload)
    loop
      exit when delivered>=op.result_limit;
      select fingerprint into fp from careers_private.jobs
        where fingerprint=item->>'fingerprint'
           or (job ? 'provider' and job ? 'id' and job->>'provider'=item->'job'->>'provider' and job->>'id'=item->'job'->>'id')
        order by (fingerprint=item->>'fingerprint') desc limit 1;
      if not found then
        fp:=item->>'fingerprint';
        insert into careers_private.jobs(fingerprint,job) values(fp,item->'job');
      end if;
      insert into careers_private.discoveries(user_id,fingerprint,operation_id,score,explanations)
        values(p_user,fp,p_id,(item->>'score')::int,item->'explanations') on conflict do nothing;
      if found then delivered:=delivered+1; end if;
    end loop;
  end if;
  next_state:=case when p_failed then 'failed' when delivered>0 then 'completed' else 'empty' end;
  if op.fee>0 then
    update public.diamond_wallets set reserved_diamonds=reserved_diamonds-op.fee,
      available_diamonds=available_diamonds+case when delivered=0 then op.fee else 0 end,
      burned_diamonds=burned_diamonds+case when delivered>0 then op.fee else 0 end,updated_at=now()
      where user_id=p_user and reserved_diamonds>=op.fee;
    if not found then raise exception 'CAREERS_RECONCILIATION_REQUIRED'; end if;
  end if;
  update careers_private.operations set state=next_state,result_count=delivered,partial=p_partial,finished_at=now()
    where user_id=p_user and id=p_id;
  return jsonb_build_object('id',p_id,'state',next_state,'count',delivered,'partial',p_partial);
end $$;

-- Include completed charges and open reservations in the existing supply reconciliation.
create or replace function public.get_public_diamond_totals()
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
   coalesce((select sum(fee) from careers_private.operations where state='completed'),0) careers_burned
 ) select jsonb_build_object('totalDiamondsMinted',minted::text,
  'totalDiamondsBurned',(withdrawal_burned+prediction_burned+flip_burned+treasury_burned+spin_burned+stake_burned+careers_burned)::text,
  'careersDiamondsBurned',careers_burned::text,'withdrawalDiamondsBurned',withdrawal_burned::text,'predictionDiamondsBurned',prediction_burned::text,
  'diamondSpinDiamondsBurned',spin_burned::text,'stakeDiamondsBurned',stake_burned::text,
  'diamondFlipDiamondsBurned',flip_burned::text,'platformWalletDiamondsBurned',treasury_burned::text) from totals;
$$;
create or replace function public.get_public_roadmap_supply()
returns jsonb language sql stable security definer
set search_path = ''
set statement_timeout = '8s'
as $$
 with minted_burned as (
   select public.get_public_diamond_totals() data
 ), wallets as (
   select coalesce(sum(available_diamonds::numeric),0) available,
     coalesce(sum(reserved_diamonds::numeric),0) reserved
   from public.diamond_wallets
 ), obligations as (
   select
     coalesce((select sum(amount::numeric) from public.prediction_allocations where claimed_at is null),0) prediction,
     coalesce((select sum(diamonds::numeric) from public.referral_reward_ledger where event_type='REFERRAL_COMMISSION' and claimed_at is null),0) referral
 ), reservation_ledger as (
   select user_id, sum(reserved_delta::numeric) amount from (
     select user_id,reserved_delta from public.withdrawal_wallet_ledger
     union all select user_id,reserved_delta from public.prediction_wallet_ledger
     union all select user_id,reserved_delta from public.diamond_flip_ledger
     union all select user_id,reserved_delta from public.community_transfers
     union all select user_id,fee from careers_private.operations where state='reserved'
   ) l group by user_id
 ), reservation_check as (
   select not exists (
     select 1 from public.diamond_wallets w full join reservation_ledger l using(user_id)
     where coalesce(w.reserved_diamonds,0)::numeric <> coalesce(l.amount,0)
   ) ok
 ), pool as (
   select p.equity::numeric equity,p.claimable::numeric claimable,p.withdrawals::numeric withdrawals,
     game_private.diamond_flip_reconciled_deep() and game_private.diamond_flip_reconciled() ok
   from public.diamond_flip_pool p where p.id=1
 ), stake as (
   select coalesce(sum(equity::numeric+protected+pending),0) locked,game_private.stake_reconciled() ok
   from game_private.stake_pools
 ), amounts as (
   select (m.data->>'totalDiamondsMinted')::numeric minted,
     (m.data->>'totalDiamondsBurned')::numeric burned,
     w.available,
     w.reserved + o.prediction + o.referral + p.equity + p.claimable + p.withdrawals + s.locked
       + coalesce((select sum(escrow_delta) from game_private.diamond_spin_ledger),0) locked,
     coalesce(p.ok,false) and s.ok and r.ok accounts_ok
   from minted_burned m cross join wallets w cross join obligations o
   cross join reservation_check r cross join stake s left join pool p on true
 ), checked as (
   select *, minted-burned total,
     accounts_ok and minted>=0 and burned>=0 and available>=0 and locked>=0
       and minted-burned=available+locked reconciled
   from amounts
 )
 select jsonb_build_object(
   'status',case when reconciled then 'verified' else 'unreconciled' end,
   'dataTimestamp',statement_timestamp(),
   'lifetimeMinted',case when reconciled then minted::text end,
   'totalSupply',case when reconciled then total::text end,
   'circulatingSupply',case when reconciled then available::text end,
   'totalBurned',case when reconciled then burned::text end,
   'stakedLocked',case when reconciled then locked::text end
 ) from checked;
$$;
revoke all on function public.careers_begin(uuid,uuid,text,bigint,boolean),
  public.careers_save_profile(uuid,uuid,jsonb,bigint,boolean),
  public.careers_finish(uuid,uuid,uuid,jsonb,boolean,boolean) from public,anon,authenticated;
grant execute on function public.careers_begin(uuid,uuid,text,bigint,boolean),
  public.careers_save_profile(uuid,uuid,jsonb,bigint,boolean),
  public.careers_finish(uuid,uuid,uuid,jsonb,boolean,boolean) to service_role;
notify pgrst,'reload schema';
commit;
