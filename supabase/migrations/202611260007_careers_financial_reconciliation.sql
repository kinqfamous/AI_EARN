begin;

-- Keep immutable financial evidence independent of profile and auth-user rows.
alter table careers_private.operations
  add column financial_reference uuid not null default gen_random_uuid();
create unique index careers_operations_financial_reference
  on careers_private.operations(financial_reference);

create table careers_private.financial_burns (
  reference uuid primary key,
  kind text not null check(kind in ('registration','cv','scan')),
  amount bigint not null check(amount>0),
  settled_at timestamptz not null
);
alter table careers_private.financial_burns enable row level security;
revoke all on careers_private.financial_burns from public,anon,authenticated,service_role;
create index careers_financial_burns_settled on careers_private.financial_burns(settled_at);

-- Backfill completed operations exactly once before changing the reporting source.
-- The financial reference carries no account or CV identity and has no auth FK.
insert into careers_private.financial_burns(reference,kind,amount,settled_at)
select financial_reference,kind,fee,coalesce(finished_at,created_at)
from careers_private.operations
where state='completed' and fee>0
on conflict(reference) do nothing;

create function careers_private.reject_financial_burn_change() returns trigger
language plpgsql set search_path='' as $$
begin
  raise exception 'CAREERS_FINANCIAL_HISTORY_IMMUTABLE';
end $$;
create trigger careers_financial_burns_immutable
  before update or delete on careers_private.financial_burns
  for each row execute function careers_private.reject_financial_burn_change();
revoke all on function careers_private.reject_financial_burn_change() from public,anon,authenticated,service_role;

create function careers_private.record_financial_burn(p_reference uuid,p_kind text,p_amount bigint,p_settled_at timestamptz)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_amount<=0 then return; end if;
  insert into careers_private.financial_burns(reference,kind,amount,settled_at)
    values(p_reference,p_kind,p_amount,p_settled_at)
    on conflict(reference) do nothing;
  if not exists(select 1 from careers_private.financial_burns
      where reference=p_reference and kind=p_kind and amount=p_amount) then
    raise exception 'CAREERS_FINANCIAL_REFERENCE_CONFLICT';
  end if;
end $$;
revoke all on function careers_private.record_financial_burn(uuid,text,bigint,timestamptz)
  from public,anon,authenticated,service_role;

create or replace function public.careers_save_profile(p_user uuid,p_id uuid,p_profile jsonb,p_fee bigint,p_testing boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s careers_private.settings; charged boolean:=false; financial_ref uuid;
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
      values(p_user,p_id,'registration','completed',s.registration_fee,0,1,now())
      returning financial_reference into financial_ref;
    perform careers_private.record_financial_burn(financial_ref,'registration',s.registration_fee,clock_timestamp());
    insert into public.user_notifications(recipient_user_id,title,message)
      values(p_user,'Career profile registered','Your AI EARN Careers profile is ready.');
    charged:=s.registration_fee>0;
  end if;
  insert into careers_private.profiles(user_id,profile) values(p_user,p_profile)
    on conflict(user_id) do update set profile=excluded.profile,updated_at=now();
  delete from careers_private.drafts where user_id=p_user;
  return jsonb_build_object('registered',true,'charged',charged);
end $$;

create or replace function public.careers_finish(p_user uuid,p_id uuid,p_lease uuid,p_payload jsonb,p_partial boolean,p_failed boolean)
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
    -- Keep the same owner lock and shared-job lock order used before this correction.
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
      where user_id=p_user and reserved_diamonds>=op.fee
        and (delivered=0 or burned_diamonds<=9223372036854775807-op.fee)
        and (delivered>0 or available_diamonds<=9223372036854775807-op.fee);
    if not found then raise exception 'CAREERS_RECONCILIATION_REQUIRED'; end if;
  end if;
  if delivered>0 then
    perform careers_private.record_financial_burn(op.financial_reference,op.kind,op.fee,clock_timestamp());
  end if;
  update careers_private.operations set state=next_state,result_count=delivered,partial=p_partial,finished_at=now()
    where user_id=p_user and id=p_id and state='reserved';
  if not found then raise exception 'CAREERS_RECONCILIATION_REQUIRED'; end if;
  return jsonb_build_object('id',p_id,'state',next_state,'count',delivered,'partial',p_partial);
end $$;

create function careers_private.reconcile_expired_operation(p_user uuid,p_id uuid)
returns text language plpgsql security definer set search_path='' as $$
declare op careers_private.operations; saved_results integer:=0; terminal text;
begin
  -- All begin, finish, status and deletion paths use the same lock namespace.
  perform pg_advisory_xact_lock(hashtextextended('careers:'||p_user,0));
  select * into op from careers_private.operations
    where user_id=p_user and id=p_id and state='reserved'
    for update;
  if not found then return 'not_reserved'; end if;
  if op.expires_at>clock_timestamp() then return 'not_expired'; end if;

  -- `careers_finish` commits its result, wallet transition and terminal state in
  -- one transaction. Verify that durable result before deciding whether to burn
  -- the immutable accepted fee or release the reservation.
  if op.kind='cv' then
    select count(*) into saved_results from careers_private.cvs where user_id=p_user and id=p_id;
  elsif op.kind='scan' then
    select count(*) into saved_results from careers_private.discoveries where user_id=p_user and operation_id=p_id;
  end if;
  if (op.kind='scan' and saved_results>op.result_limit) or (op.kind='cv' and saved_results>1) then
    raise exception 'CAREERS_RECONCILIATION_REQUIRED';
  end if;

  if saved_results>0 then
    if op.fee>0 then
      update public.diamond_wallets set reserved_diamonds=reserved_diamonds-op.fee,
        burned_diamonds=burned_diamonds+op.fee,updated_at=clock_timestamp()
        where user_id=p_user and reserved_diamonds>=op.fee
          and burned_diamonds<=9223372036854775807-op.fee;
      if not found then raise exception 'CAREERS_RECONCILIATION_REQUIRED'; end if;
    end if;
    perform careers_private.record_financial_burn(op.financial_reference,op.kind,op.fee,clock_timestamp());
    update careers_private.operations set state='completed',result_count=saved_results,
      partial=(kind='scan' and saved_results<result_limit),finished_at=clock_timestamp()
      where user_id=p_user and id=p_id and state='reserved';
    if not found then raise exception 'CAREERS_RECONCILIATION_REQUIRED'; end if;
    terminal:='settled';
  else
    if op.fee>0 then
      update public.diamond_wallets set reserved_diamonds=reserved_diamonds-op.fee,
        available_diamonds=available_diamonds+op.fee,updated_at=clock_timestamp()
        where user_id=p_user and reserved_diamonds>=op.fee
          and available_diamonds<=9223372036854775807-op.fee;
      if not found then raise exception 'CAREERS_RECONCILIATION_REQUIRED'; end if;
    end if;
    update careers_private.operations set state='failed',finished_at=clock_timestamp()
      where user_id=p_user and id=p_id and state='reserved';
    if not found then raise exception 'CAREERS_RECONCILIATION_REQUIRED'; end if;
    terminal:='released';
  end if;
  return terminal;
end $$;
revoke all on function careers_private.reconcile_expired_operation(uuid,uuid)
  from public,anon,authenticated,service_role;

create or replace function careers_private.release_expired(p_user uuid) returns void
language plpgsql security definer set search_path='' as $$
declare expired_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('careers:'||p_user,0));
  select id into expired_id from careers_private.operations
    where user_id=p_user and state='reserved' and expires_at<=clock_timestamp()
    order by expires_at,id limit 1;
  if expired_id is not null then
    perform careers_private.reconcile_expired_operation(p_user,expired_id);
  end if;
end $$;

create index careers_operations_expired_recovery
  on careers_private.operations(expires_at,user_id,id) where state='reserved';

create function public.careers_reconcile_expired(p_batch integer default 100)
returns jsonb language plpgsql security definer set search_path='' as $$
declare candidate record; outcome text; checked integer:=0; released integer:=0; settled integer:=0; skipped integer:=0; errors integer:=0;
begin
  if p_batch not between 1 and 250 then raise exception 'CAREERS_INVALID_BATCH'; end if;
  for candidate in
    select user_id,id from careers_private.operations
    where state='reserved' and expires_at<=clock_timestamp()
    order by expires_at,user_id,id limit p_batch
  loop
    checked:=checked+1;
    begin
      -- Do not wait behind an active successful settlement; let its next scheduled
      -- pass reconsider the row. The operation is re-read under this owner lock.
      if not pg_try_advisory_xact_lock(hashtextextended('careers:'||candidate.user_id,0)) then
        skipped:=skipped+1;
        continue;
      end if;
      outcome:=careers_private.reconcile_expired_operation(candidate.user_id,candidate.id);
      if outcome='released' then released:=released+1;
      elsif outcome='settled' then settled:=settled+1;
      else skipped:=skipped+1;
      end if;
    exception when others then
      errors:=errors+1;
    end;
  end loop;
  return jsonb_build_object('checked',checked,'released',released,'settled',settled,'skipped',skipped,'errors',errors);
end $$;
revoke all on function public.careers_reconcile_expired(integer) from public,anon,authenticated;
grant execute on function public.careers_reconcile_expired(integer) to service_role;

-- The shared burn response remains backward compatible and includes every
-- existing source, account closures, and the identity-free Careers ledger.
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
revoke all on function public.get_public_diamond_totals() from public,anon,authenticated;
grant execute on function public.get_public_diamond_totals() to service_role;

notify pgrst,'reload schema';
commit;
