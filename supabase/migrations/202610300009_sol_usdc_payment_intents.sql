-- Durable Solana USDC deposit requests and staff-controlled subscription activation.
alter table public.membership_plans add column if not exists price_usdc integer not null default 0 check (price_usdc >= 0);
update public.membership_plans set price_usdc = case id
  when 'starter' then 3 when 'basic' then 5 when 'pro' then 15 when 'business' then 50 when 'elite' then 100 else 0 end;

create table if not exists public.payment_intents (
  id uuid primary key default gen_random_uuid(),
  idempotency_key uuid not null unique,
  user_id uuid not null references auth.users(id) on delete restrict,
  plan_id text not null references public.membership_plans(id),
  amount_usdc_base_units bigint not null check (amount_usdc_base_units > 0),
  receiving_wallet text not null,
  receiving_token_account text not null,
  status text not null default 'pending' check (status in ('pending','verified_awaiting_approval','manual_review','approved','rejected','expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id),
  check (plan_id <> 'free'), check (expires_at > created_at)
);
create unique index if not exists payment_intents_active_amount_unique on public.payment_intents(amount_usdc_base_units)
  where status in ('pending','verified_awaiting_approval');
create index if not exists payment_intents_user_created on public.payment_intents(user_id,created_at desc);
create index if not exists payment_intents_match on public.payment_intents(amount_usdc_base_units,status,expires_at);
create unique index if not exists payment_intents_one_open_plan on public.payment_intents(user_id,plan_id) where status='pending';

create table if not exists public.crypto_payments (
  signature text primary key,
  intent_id uuid references public.payment_intents(id) on delete restrict,
  user_id uuid references auth.users(id) on delete restrict,
  amount_usdc_base_units bigint not null check (amount_usdc_base_units > 0),
  receiving_token_account text not null,
  slot bigint not null,
  block_time timestamptz,
  status text not null check (status in ('verified_awaiting_approval','manual_review','approved','rejected')),
  detected_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id)
);
create index if not exists crypto_payments_queue on public.crypto_payments(status,detected_at desc);
create table if not exists public.payment_review_audit (
  id uuid primary key default gen_random_uuid(), payment_signature text not null references public.crypto_payments(signature),
  actor_user_id uuid references auth.users(id), action text not null check (action in ('approve','reject','auto_approve')),
  reason text not null, created_at timestamptz not null default now()
);
alter table public.payment_intents enable row level security;
alter table public.crypto_payments enable row level security;
alter table public.payment_review_audit enable row level security;
revoke all on public.payment_intents,public.crypto_payments,public.payment_review_audit from anon,authenticated;
grant select,insert,update on public.payment_intents,public.crypto_payments to service_role;
grant select,insert on public.payment_review_audit to service_role;

create or replace function public.create_usdc_payment_intent(
  p_user_id uuid,p_plan_id text,p_receiving_wallet text,p_receiving_token_account text,p_expiry_minutes integer,p_idempotency_key uuid
) returns public.payment_intents language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_intent public.payment_intents; v_price integer; v_amount bigint; v_try integer;
begin
  if p_expiry_minutes not between 5 and 180 then raise exception 'Invalid expiry'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text,0));
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_plan_id,0));
  select price_usdc into v_price from public.membership_plans where id=p_plan_id and enabled and id<>'free';
  if v_price is null or v_price<=0 then raise exception 'Invalid plan'; end if;
  if exists(select 1 from public.user_subscriptions where user_id=p_user_id and plan_id=p_plan_id and status='active' and expires_at>now()) then
    raise exception 'That plan is already active';
  end if;
  select * into v_intent from public.payment_intents where idempotency_key=p_idempotency_key;
  if found then
    if v_intent.user_id<>p_user_id or v_intent.plan_id<>p_plan_id then raise exception 'Idempotency key conflict'; end if;
    return v_intent;
  end if;
  update public.payment_intents set status='expired' where user_id=p_user_id and plan_id=p_plan_id and status='pending' and expires_at<=now();
  select * into v_intent from public.payment_intents where user_id=p_user_id and plan_id=p_plan_id and status='pending' and expires_at>now() order by created_at desc limit 1;
  if found then return v_intent; end if;
  for v_try in 1..100 loop
    v_amount := v_price::bigint*1000000 + 1 + floor(random()*9999)::bigint;
    begin
      insert into public.payment_intents(idempotency_key,user_id,plan_id,amount_usdc_base_units,receiving_wallet,receiving_token_account,expires_at)
      values(p_idempotency_key,p_user_id,p_plan_id,v_amount,p_receiving_wallet,p_receiving_token_account,now()+make_interval(mins=>p_expiry_minutes))
      returning * into v_intent;
      return v_intent;
    exception when unique_violation then
      null;
    end;
  end loop;
  raise exception 'Could not allocate a unique payment amount';
end $$;
revoke all on function public.create_usdc_payment_intent(uuid,text,text,text,integer,uuid) from public,anon,authenticated;
grant execute on function public.create_usdc_payment_intent(uuid,text,text,text,integer,uuid) to service_role;

create or replace function public.record_verified_usdc_payment(p_signature text,p_amount bigint,p_token_account text,p_slot bigint,p_block_time timestamptz)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_matches integer; v_intent public.payment_intents;
begin
  if p_signature is null or length(p_signature)<80 or p_amount<=0 or p_slot<=0 then raise exception 'Invalid verified payment'; end if;
  if exists(select 1 from public.crypto_payments where signature=p_signature) then return 'duplicate'; end if;
  select count(*) into v_matches from public.payment_intents i where i.amount_usdc_base_units=p_amount
    and i.receiving_token_account=p_token_account and i.status='pending'
    and p_block_time between i.created_at and i.expires_at;
  if v_matches=1 then
    select * into v_intent from public.payment_intents i where i.amount_usdc_base_units=p_amount
      and i.receiving_token_account=p_token_account and i.status='pending'
      and p_block_time between i.created_at and i.expires_at for update;
    if exists(select 1 from public.user_subscriptions s where s.user_id=v_intent.user_id and s.plan_id=v_intent.plan_id and s.status='active' and s.expires_at>now()) then
      update public.payment_intents set status='manual_review' where id=v_intent.id;
      insert into public.crypto_payments(signature,intent_id,user_id,amount_usdc_base_units,receiving_token_account,slot,block_time,status)
      values(p_signature,v_intent.id,v_intent.user_id,p_amount,p_token_account,p_slot,p_block_time,'manual_review');
      return 'manual_review';
    end if;
    insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at)
    values(v_intent.user_id,v_intent.plan_id,'active',now(),now()+interval '30 days');
    update public.payment_intents set status='approved',reviewed_at=now() where id=v_intent.id;
    insert into public.crypto_payments(signature,intent_id,user_id,amount_usdc_base_units,receiving_token_account,slot,block_time,status,reviewed_at)
    values(p_signature,v_intent.id,v_intent.user_id,p_amount,p_token_account,p_slot,p_block_time,'approved',now());
    insert into public.payment_review_audit(payment_signature,actor_user_id,action,reason)
    values(p_signature,null,'auto_approve','Automatic activation after exact finalized USDC amount matched the active request');
    return 'approved';
  end if;
  insert into public.crypto_payments(signature,amount_usdc_base_units,receiving_token_account,slot,block_time,status)
  values(p_signature,p_amount,p_token_account,p_slot,p_block_time,'manual_review');
  return 'manual_review';
end $$;
revoke all on function public.record_verified_usdc_payment(text,bigint,text,bigint,timestamptz) from public,anon,authenticated;
grant execute on function public.record_verified_usdc_payment(text,bigint,text,bigint,timestamptz) to service_role;

create or replace function public.review_usdc_payment(p_actor_id uuid,p_signature text,p_approve boolean,p_reason text)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_payment public.crypto_payments; v_role text; v_intent public.payment_intents;
begin
  if length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Review reason required'; end if;
  select role into v_role from public.admin_staff_roles where user_id=p_actor_id;
  if coalesce(v_role,'') not in ('super_admin','moderator') then raise exception 'Staff role required'; end if;
  select * into v_payment from public.crypto_payments where signature=p_signature for update;
  if not found or v_payment.status not in ('verified_awaiting_approval','manual_review') then raise exception 'Payment is not eligible for review'; end if;
  if p_approve and v_payment.intent_id is null then raise exception 'Unmatched payment cannot activate a plan'; end if;
  if v_payment.intent_id is not null then select * into v_intent from public.payment_intents where id=v_payment.intent_id for update; end if;
  if p_approve then
    insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at)
    values(v_intent.user_id,v_intent.plan_id,'active',now(),now()+interval '30 days');
    update public.crypto_payments set status='approved',reviewed_at=now(),reviewed_by=p_actor_id where signature=p_signature;
    update public.payment_intents set status='approved',reviewed_at=now(),reviewed_by=p_actor_id where id=v_intent.id;
  else
    update public.crypto_payments set status='rejected',reviewed_at=now(),reviewed_by=p_actor_id where signature=p_signature;
    if v_payment.intent_id is not null then
      update public.payment_intents set status='rejected',reviewed_at=now(),reviewed_by=p_actor_id where id=v_intent.id;
    end if;
  end if;
  insert into public.payment_review_audit(payment_signature,actor_user_id,action,reason)
  values(p_signature,p_actor_id,case when p_approve then 'approve' else 'reject' end,btrim(p_reason));
  return case when p_approve then 'approved' else 'rejected' end;
end $$;
revoke all on function public.review_usdc_payment(uuid,text,boolean,text) from public,anon,authenticated;
grant execute on function public.review_usdc_payment(uuid,text,boolean,text) to service_role;

create or replace function public.associate_manual_usdc_payment(p_user_id uuid,p_intent_id uuid,p_signature text)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_payment public.crypto_payments; v_intent public.payment_intents;
begin
  select * into v_payment from public.crypto_payments where signature=p_signature for update;
  if not found then raise exception 'Payment not found'; end if;
  if v_payment.intent_id=p_intent_id and v_payment.user_id=p_user_id and v_payment.status='manual_review' then return 'manual_review'; end if;
  if v_payment.intent_id=p_intent_id and v_payment.user_id=p_user_id and v_payment.status='approved' then return 'approved'; end if;
  select * into v_intent from public.payment_intents where id=p_intent_id and user_id=p_user_id for update;
  if not found then raise exception 'Payment request not found'; end if;
  if v_payment.status<>'manual_review' or v_payment.intent_id is not null then raise exception 'Payment is not awaiting manual matching'; end if;
  if v_intent.status not in ('pending','expired') or v_payment.receiving_token_account<>v_intent.receiving_token_account then raise exception 'Request is not eligible'; end if;
  if v_payment.block_time is not null and v_payment.block_time<v_intent.created_at then raise exception 'Payment time is outside the request window'; end if;
  update public.crypto_payments set intent_id=v_intent.id,user_id=p_user_id where signature=p_signature;
  update public.payment_intents set status='manual_review' where id=v_intent.id;
  return 'manual_review';
end $$;
revoke all on function public.associate_manual_usdc_payment(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.associate_manual_usdc_payment(uuid,uuid,text) to service_role;
