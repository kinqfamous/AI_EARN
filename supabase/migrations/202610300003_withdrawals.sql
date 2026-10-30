-- Apply after 202610300001 and 202610300002. Disabled until authenticated
-- server routes, a treasury, and an independently checked payout worker exist.
create extension if not exists pgcrypto;

alter table public.diamond_wallets
  add column if not exists reserved_diamonds bigint not null default 0 check (reserved_diamonds >= 0),
  add column if not exists burned_diamonds bigint not null default 0 check (burned_diamonds >= 0);

create table if not exists public.withdrawal_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  can_review boolean not null default false,
  can_refund boolean not null default false,
  can_configure boolean not null default false,
  granted_at timestamptz not null default now()
);

create table if not exists public.withdrawal_settings (
  id smallint primary key default 1 check (id = 1),
  withdrawals_enabled boolean not null default false,
  payout_execution_enabled boolean not null default false,
  min_withdrawal_diamonds bigint not null default 100 check (min_withdrawal_diamonds > 0),
  max_daily_withdrawal_diamonds bigint not null default 10000 check (max_daily_withdrawal_diamonds > 0),
  withdrawal_fee_bps integer not null default 1000 check (withdrawal_fee_bps between 0 and 9999),
  diamonds_per_usdc bigint not null default 100 check (diamonds_per_usdc > 0),
  processing_notice_hours integer not null default 24 check (processing_notice_hours between 1 and 720),
  approval_mode text not null default 'manual' check (approval_mode = 'manual'),
  network text not null default 'mainnet-beta' check (network = 'mainnet-beta'),
  usdc_mint text not null default 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    check (usdc_mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'),
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  check (min_withdrawal_diamonds <= max_daily_withdrawal_diamonds)
);
insert into public.withdrawal_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.withdrawals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete restrict,
  idempotency_key uuid not null,
  destination_wallet text not null,
  destination_token_account text not null,
  requested_diamonds bigint not null check (requested_diamonds > 0),
  gross_usdc_base_units bigint not null check (gross_usdc_base_units > 0),
  fee_usdc_base_units bigint not null check (fee_usdc_base_units >= 0),
  net_usdc_base_units bigint not null check (net_usdc_base_units > 0),
  diamonds_per_usdc_snapshot bigint not null check (diamonds_per_usdc_snapshot > 0),
  fee_bps_snapshot integer not null check (fee_bps_snapshot between 0 and 9999),
  processing_notice_hours_snapshot integer not null check (processing_notice_hours_snapshot > 0),
  network_snapshot text not null check (network_snapshot = 'mainnet-beta'),
  usdc_mint_snapshot text not null,
  status text not null default 'pending_review' check (status in (
    'pending_review', 'approved', 'payout_preparing', 'payout_submitted',
    'confirming', 'completed', 'failed_review_required',
    'rejected_refund_pending', 'reconciliation_required', 'refunded'
  )),
  submitted_at timestamptz not null default now(),
  approved_at timestamptz,
  approved_by uuid references auth.users(id),
  completed_at timestamptz,
  refunded_at timestamptz,
  refunded_by uuid references auth.users(id),
  refund_reason text,
  verified_payout_signature text,
  updated_at timestamptz not null default now(),
  unique (user_id, idempotency_key),
  unique (verified_payout_signature),
  check (gross_usdc_base_units = fee_usdc_base_units + net_usdc_base_units),
  check (completed_at is null or (status = 'completed' and verified_payout_signature is not null)),
  check (refunded_at is null or (status = 'refunded' and refunded_by is not null and refund_reason is not null)),
  check (not (completed_at is not null and refunded_at is not null))
);
create index if not exists withdrawals_user_submitted on public.withdrawals (user_id, submitted_at desc);
create index if not exists withdrawals_status_submitted on public.withdrawals (status, submitted_at);

create table if not exists public.withdrawal_payout_attempts (
  id uuid primary key default gen_random_uuid(),
  withdrawal_id uuid not null references public.withdrawals(id) on delete restrict,
  attempt_number integer not null check (attempt_number > 0),
  transaction_signature text unique,
  signed_transaction bytea,
  last_valid_block_height bigint,
  destination_token_account text not null,
  expected_usdc_base_units bigint not null check (expected_usdc_base_units > 0),
  status text not null check (status in ('preparing', 'submitted', 'confirming', 'uncertain', 'failed_final', 'verified_finalized')),
  submitted_at timestamptz,
  finalized_at timestamptz,
  verification_result jsonb,
  error_details text,
  resolved_by uuid references auth.users(id),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (withdrawal_id, attempt_number),
  check (status <> 'verified_finalized' or (transaction_signature is not null and finalized_at is not null))
);
create unique index if not exists withdrawal_one_unresolved_attempt
  on public.withdrawal_payout_attempts (withdrawal_id)
  where status in ('preparing', 'submitted', 'confirming', 'uncertain', 'verified_finalized');

create table if not exists public.withdrawal_wallet_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete restrict,
  withdrawal_id uuid not null references public.withdrawals(id) on delete restrict,
  event_type text not null check (event_type in ('withdrawal_reserve', 'withdrawal_burn', 'withdrawal_refund')),
  available_delta bigint not null,
  reserved_delta bigint not null,
  burned_delta bigint not null,
  created_at timestamptz not null default now(),
  unique (withdrawal_id, event_type),
  check (
    (event_type = 'withdrawal_reserve' and available_delta < 0 and reserved_delta = -available_delta and burned_delta = 0) or
    (event_type = 'withdrawal_burn' and available_delta = 0 and reserved_delta < 0 and burned_delta = -reserved_delta) or
    (event_type = 'withdrawal_refund' and available_delta > 0 and reserved_delta = -available_delta and burned_delta = 0)
  )
);

create table if not exists public.withdrawal_admin_audit (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users(id),
  action text not null,
  withdrawal_id uuid references public.withdrawals(id),
  previous_status text,
  new_status text,
  reason text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.withdrawal_admins enable row level security;
alter table public.withdrawal_settings enable row level security;
alter table public.withdrawals enable row level security;
alter table public.withdrawal_payout_attempts enable row level security;
alter table public.withdrawal_wallet_ledger enable row level security;
alter table public.withdrawal_admin_audit enable row level security;
create policy "users read own withdrawals" on public.withdrawals for select using (auth.uid() = user_id);
create policy "users read own withdrawal ledger" on public.withdrawal_wallet_ledger for select using (auth.uid() = user_id);
-- Settings, admin grants, attempts and audit entries are exposed through trusted RPCs only.

create or replace function public.withdrawal_is_admin(p_permission text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select case p_permission
    when 'review' then can_review when 'refund' then can_refund
    when 'configure' then can_configure else false end
    from public.withdrawal_admins where user_id = auth.uid()), false);
$$;
revoke all on function public.withdrawal_is_admin(text) from public, anon;
grant execute on function public.withdrawal_is_admin(text) to authenticated;

-- The trusted server must first validate the wallet and existing USDC ATA with
-- the Solana SDK, then call this RPC with its service-role credential. Clients
-- cannot call this financial transaction directly.
create or replace function public.submit_withdrawal(
  p_user_id uuid, p_destination_wallet text, p_destination_token_account text,
  p_requested_diamonds bigint, p_idempotency_key uuid
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_settings public.withdrawal_settings%rowtype;
  v_wallet public.diamond_wallets%rowtype;
  v_existing uuid;
  v_submitted_at timestamptz := now();
  v_daily bigint;
  v_gross bigint;
  v_fee bigint;
  v_net bigint;
  v_id uuid;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null or p_idempotency_key is null then raise exception 'User and idempotency key required'; end if;
  if p_destination_wallet !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
     or p_destination_token_account !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' then
    raise exception 'Server-validated Solana wallet and token account required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('withdrawal:' || p_user_id::text, 0));
  select id into v_existing from public.withdrawals
    where user_id = p_user_id and idempotency_key = p_idempotency_key;
  if v_existing is not null then return v_existing; end if;
  select * into v_settings from public.withdrawal_settings where id = 1 for share;
  if not v_settings.withdrawals_enabled then raise exception 'Withdrawals are disabled'; end if;
  if p_requested_diamonds is null or p_requested_diamonds < v_settings.min_withdrawal_diamonds then
    raise exception 'Withdrawal below minimum';
  end if;
  if p_requested_diamonds > v_settings.max_daily_withdrawal_diamonds then raise exception 'Daily withdrawal limit exceeded'; end if;
  select coalesce(sum(requested_diamonds), 0) into v_daily from public.withdrawals
    where user_id = p_user_id
      and submitted_at >= date_trunc('day', v_submitted_at at time zone 'UTC') at time zone 'UTC'
      and submitted_at < (date_trunc('day', v_submitted_at at time zone 'UTC') + interval '1 day') at time zone 'UTC';
  if v_daily + p_requested_diamonds > v_settings.max_daily_withdrawal_diamonds then
    raise exception 'Daily withdrawal limit exceeded';
  end if;
  select * into v_wallet from public.diamond_wallets where user_id = p_user_id for update;
  if not found or v_wallet.available_diamonds < p_requested_diamonds then raise exception 'Insufficient available diamonds'; end if;
  v_gross := floor(p_requested_diamonds::numeric * 1000000 / v_settings.diamonds_per_usdc)::bigint;
  v_fee := floor(v_gross::numeric * v_settings.withdrawal_fee_bps / 10000)::bigint;
  v_net := v_gross - v_fee;
  if v_gross <= 0 or v_net <= 0 then raise exception 'Net USDC payout must be positive'; end if;
  insert into public.withdrawals (
    user_id, idempotency_key, destination_wallet, destination_token_account,
    requested_diamonds, gross_usdc_base_units, fee_usdc_base_units, net_usdc_base_units,
    diamonds_per_usdc_snapshot, fee_bps_snapshot, processing_notice_hours_snapshot,
    network_snapshot, usdc_mint_snapshot, submitted_at
  ) values (
    p_user_id, p_idempotency_key, p_destination_wallet, p_destination_token_account,
    p_requested_diamonds, v_gross, v_fee, v_net, v_settings.diamonds_per_usdc,
    v_settings.withdrawal_fee_bps, v_settings.processing_notice_hours,
    v_settings.network, v_settings.usdc_mint, v_submitted_at
  ) returning id into v_id;
  update public.diamond_wallets set available_diamonds = available_diamonds - p_requested_diamonds,
    reserved_diamonds = reserved_diamonds + p_requested_diamonds, updated_at = now()
    where user_id = p_user_id;
  insert into public.withdrawal_wallet_ledger
    (user_id, withdrawal_id, event_type, available_delta, reserved_delta, burned_delta)
    values (p_user_id, v_id, 'withdrawal_reserve', -p_requested_diamonds, p_requested_diamonds, 0);
  return v_id;
end $$;
revoke all on function public.submit_withdrawal(uuid, text, text, bigint, uuid) from public, anon, authenticated;
grant execute on function public.submit_withdrawal(uuid, text, text, bigint, uuid) to service_role;

create or replace function public.review_withdrawal(p_withdrawal_id uuid, p_approve boolean, p_reason text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_request public.withdrawals%rowtype; v_next text;
begin
  if not public.withdrawal_is_admin('review') then raise exception 'Withdrawal review permission required'; end if;
  if nullif(btrim(p_reason), '') is null then raise exception 'Review reason required'; end if;
  select * into v_request from public.withdrawals where id = p_withdrawal_id for update;
  if not found then raise exception 'Withdrawal not found'; end if;
  v_next := case when p_approve then 'approved' else 'rejected_refund_pending' end;
  if v_request.status = v_next then return v_next; end if;
  if v_request.status <> 'pending_review' then raise exception 'Invalid withdrawal transition'; end if;
  update public.withdrawals set status = v_next, updated_at = now(),
    approved_at = case when p_approve then now() else approved_at end,
    approved_by = case when p_approve then auth.uid() else approved_by end
    where id = p_withdrawal_id;
  insert into public.withdrawal_admin_audit(actor_user_id, action, withdrawal_id, previous_status, new_status, reason)
    values (auth.uid(), case when p_approve then 'approve' else 'reject' end,
      p_withdrawal_id, v_request.status, v_next, p_reason);
  return v_next;
end $$;
revoke all on function public.review_withdrawal(uuid, boolean, text) from public, anon;
grant execute on function public.review_withdrawal(uuid, boolean, text) to authenticated;

create or replace function public.retry_withdrawal_payout(p_withdrawal_id uuid, p_reason text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_request public.withdrawals%rowtype;
begin
  if not public.withdrawal_is_admin('review') then raise exception 'Withdrawal review permission required'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 12 then raise exception 'Detailed retry reason required'; end if;
  select * into v_request from public.withdrawals where id = p_withdrawal_id for update;
  if not found then raise exception 'Withdrawal not found'; end if;
  if v_request.status <> 'failed_review_required' then raise exception 'Withdrawal is not eligible for payout retry'; end if;
  if not exists (select 1 from public.withdrawal_payout_attempts where withdrawal_id = p_withdrawal_id)
    or exists (select 1 from public.withdrawal_payout_attempts where withdrawal_id = p_withdrawal_id
      and (status <> 'failed_final' or resolved_at is null)) then
    raise exception 'All prior payout attempts must be conclusively resolved';
  end if;
  update public.withdrawals set status = 'approved', updated_at = now() where id = p_withdrawal_id;
  insert into public.withdrawal_admin_audit(actor_user_id, action, withdrawal_id,
    previous_status, new_status, reason)
    values (auth.uid(), 'retry_payout', p_withdrawal_id, v_request.status, 'approved', p_reason);
  return 'approved';
end $$;
revoke all on function public.retry_withdrawal_payout(uuid, text) from public, anon;
grant execute on function public.retry_withdrawal_payout(uuid, text) to authenticated;

-- A worker may prepare only an approved request while payout execution is
-- enabled in the database. An existing unresolved attempt is always reused.
create or replace function public.prepare_withdrawal_payout(p_withdrawal_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_request public.withdrawals%rowtype; v_attempt uuid; v_number integer;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  select * into v_request from public.withdrawals where id = p_withdrawal_id for update;
  if not found then raise exception 'Withdrawal not found'; end if;
  select id into v_attempt from public.withdrawal_payout_attempts where withdrawal_id = p_withdrawal_id
    and status in ('preparing', 'submitted', 'confirming', 'uncertain', 'verified_finalized');
  if v_attempt is not null then return v_attempt; end if;
  if v_request.status <> 'approved' then raise exception 'Payout is not approved'; end if;
  if not (select payout_execution_enabled from public.withdrawal_settings where id = 1) then
    raise exception 'Payout execution is disabled';
  end if;
  select coalesce(max(attempt_number), 0) + 1 into v_number from public.withdrawal_payout_attempts
    where withdrawal_id = p_withdrawal_id;
  insert into public.withdrawal_payout_attempts
    (withdrawal_id, attempt_number, destination_token_account, expected_usdc_base_units, status)
    values (p_withdrawal_id, v_number, v_request.destination_token_account,
      v_request.net_usdc_base_units, 'preparing') returning id into v_attempt;
  update public.withdrawals set status = 'payout_preparing', updated_at = now() where id = p_withdrawal_id;
  return v_attempt;
end $$;
revoke all on function public.prepare_withdrawal_payout(uuid) from public, anon, authenticated;
grant execute on function public.prepare_withdrawal_payout(uuid) to service_role;

-- Persist the *signed bytes* and signature before broadcasting. A retry may
-- resend exactly these bytes, never construct a different transaction blindly.
create or replace function public.record_signed_withdrawal_payout(
  p_attempt_id uuid, p_signature text, p_signed_transaction bytea, p_last_valid_block_height bigint
) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_attempt public.withdrawal_payout_attempts%rowtype; v_request public.withdrawals%rowtype;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  if nullif(btrim(p_signature), '') is null or octet_length(p_signed_transaction) = 0
    or p_last_valid_block_height is null or p_last_valid_block_height <= 0 then
    raise exception 'Signed transaction, signature, and block height required';
  end if;
  select * into v_attempt from public.withdrawal_payout_attempts where id = p_attempt_id;
  if not found then raise exception 'Payout attempt not found'; end if;
  select * into v_request from public.withdrawals where id = v_attempt.withdrawal_id for update;
  select * into v_attempt from public.withdrawal_payout_attempts where id = p_attempt_id for update;
  if v_attempt.transaction_signature = p_signature and v_attempt.signed_transaction = p_signed_transaction
    and v_attempt.last_valid_block_height = p_last_valid_block_height
    and v_attempt.status in ('submitted', 'confirming', 'uncertain', 'verified_finalized') then return v_attempt.status; end if;
  if v_attempt.status <> 'preparing' or v_request.status <> 'payout_preparing' then
    raise exception 'Payout attempt already signed or invalid state';
  end if;
  update public.withdrawal_payout_attempts set transaction_signature = p_signature,
    signed_transaction = p_signed_transaction, last_valid_block_height = p_last_valid_block_height,
    status = 'submitted', submitted_at = now(), updated_at = now()
    where id = p_attempt_id;
  update public.withdrawals set status = 'payout_submitted', updated_at = now()
    where id = v_request.id;
  return 'submitted';
end $$;
revoke all on function public.record_signed_withdrawal_payout(uuid, text, bytea, bigint) from public, anon, authenticated;
grant execute on function public.record_signed_withdrawal_payout(uuid, text, bytea, bigint) to service_role;

create or replace function public.fail_withdrawal_preparation(p_attempt_id uuid, p_reason text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_attempt public.withdrawal_payout_attempts%rowtype; v_request public.withdrawals%rowtype;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 8 then raise exception 'Failure reason required'; end if;
  select * into v_attempt from public.withdrawal_payout_attempts where id = p_attempt_id;
  if not found then raise exception 'Payout attempt not found'; end if;
  select * into v_request from public.withdrawals where id = v_attempt.withdrawal_id for update;
  select * into v_attempt from public.withdrawal_payout_attempts where id = p_attempt_id for update;
  if v_attempt.status <> 'preparing' or v_attempt.signed_transaction is not null
    or v_attempt.transaction_signature is not null or v_request.status <> 'payout_preparing' then
    raise exception 'Preparation is no longer safe to fail';
  end if;
  update public.withdrawal_payout_attempts set status = 'failed_final', resolved_at = now(),
    error_details = p_reason, updated_at = now() where id = p_attempt_id;
  update public.withdrawals set status = 'failed_review_required', updated_at = now()
    where id = v_request.id;
  insert into public.withdrawal_admin_audit(action, withdrawal_id, previous_status, new_status, reason)
    values ('preparation_failed', v_request.id, v_request.status, 'failed_review_required', p_reason);
  return 'failed_review_required';
end $$;
revoke all on function public.fail_withdrawal_preparation(uuid, text) from public, anon, authenticated;
grant execute on function public.fail_withdrawal_preparation(uuid, text) to service_role;

create or replace function public.record_withdrawal_payout_outcome(
  p_attempt_id uuid, p_outcome text, p_verification jsonb
) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_attempt public.withdrawal_payout_attempts%rowtype; v_request public.withdrawals%rowtype; v_next text;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_outcome not in ('verified_finalized', 'uncertain', 'failed_final') then raise exception 'Invalid payout outcome'; end if;
  if p_verification is null or p_verification = '{}'::jsonb then raise exception 'Verification evidence required'; end if;
  select * into v_attempt from public.withdrawal_payout_attempts where id = p_attempt_id;
  if not found then raise exception 'Payout attempt not found'; end if;
  select * into v_request from public.withdrawals where id = v_attempt.withdrawal_id for update;
  select * into v_attempt from public.withdrawal_payout_attempts where id = p_attempt_id for update;
  if v_request.status in ('completed', 'refunded') then raise exception 'Withdrawal is final'; end if;
  if v_attempt.status = p_outcome then return p_outcome; end if;
  if v_attempt.status not in ('submitted', 'confirming', 'uncertain') then raise exception 'Payout has not been submitted'; end if;
  if p_outcome = 'verified_finalized' and v_attempt.transaction_signature is null then
    raise exception 'Verified payout requires a signature';
  end if;
  v_next := case p_outcome when 'verified_finalized' then 'confirming'
    when 'failed_final' then 'failed_review_required' else 'reconciliation_required' end;
  update public.withdrawal_payout_attempts set status = p_outcome,
    verification_result = p_verification,
    finalized_at = case when p_outcome = 'verified_finalized' then now() else finalized_at end,
    resolved_at = case when p_outcome in ('verified_finalized', 'failed_final') then now() else null end,
    updated_at = now() where id = p_attempt_id;
  update public.withdrawals set status = v_next, updated_at = now() where id = v_request.id;
  insert into public.withdrawal_admin_audit(action, withdrawal_id, previous_status, new_status, reason, metadata)
    values ('payout_outcome', v_request.id, v_request.status, v_next,
      'Payout worker recorded ' || p_outcome, jsonb_build_object('attemptId', p_attempt_id, 'verification', p_verification));
  return p_outcome;
end $$;
revoke all on function public.record_withdrawal_payout_outcome(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_withdrawal_payout_outcome(uuid, text, jsonb) to service_role;

-- Manual reconciliation is a two-step admin act: first attest that RPC history,
-- finality, and blockhash expiry prove no payout can still settle; then refund.
create or replace function public.confirm_withdrawal_payout_absent(
  p_attempt_id uuid, p_reason text, p_evidence_reference text
) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_attempt public.withdrawal_payout_attempts%rowtype; v_request public.withdrawals%rowtype;
begin
  if not public.withdrawal_is_admin('refund') then raise exception 'Withdrawal refund permission required'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 12 or length(btrim(coalesce(p_evidence_reference, ''))) < 8 then
    raise exception 'Reconciliation reason and evidence reference required';
  end if;
  select * into v_attempt from public.withdrawal_payout_attempts where id = p_attempt_id;
  if not found then raise exception 'Payout attempt not found'; end if;
  select * into v_request from public.withdrawals where id = v_attempt.withdrawal_id for update;
  select * into v_attempt from public.withdrawal_payout_attempts where id = p_attempt_id for update;
  if v_request.status in ('completed', 'refunded') or v_attempt.status = 'verified_finalized' then
    raise exception 'Successful payout cannot be marked absent';
  end if;
  if v_attempt.status = 'failed_final' and v_attempt.resolved_by is not null then return 'failed_review_required'; end if;
  if v_attempt.status not in ('submitted', 'confirming', 'uncertain', 'failed_final') then
    raise exception 'Attempt cannot be reconciled from its current state';
  end if;
  if exists (select 1 from public.withdrawal_payout_attempts other
    where other.withdrawal_id = v_request.id and other.id <> v_attempt.id
      and other.status in ('preparing', 'submitted', 'confirming', 'uncertain', 'verified_finalized')) then
    raise exception 'Another payout attempt may still settle';
  end if;
  update public.withdrawal_payout_attempts set status = 'failed_final', resolved_by = auth.uid(),
    resolved_at = now(), verification_result = coalesce(verification_result, '{}'::jsonb) ||
      jsonb_build_object('adminAttestation', p_reason, 'evidenceReference', p_evidence_reference),
    updated_at = now() where id = p_attempt_id;
  update public.withdrawals set status = 'failed_review_required', updated_at = now() where id = v_request.id;
  insert into public.withdrawal_admin_audit(actor_user_id, action, withdrawal_id,
    previous_status, new_status, reason, metadata)
    values (auth.uid(), 'confirm_payout_absent', v_request.id, v_request.status,
      'failed_review_required', p_reason, jsonb_build_object('attemptId', p_attempt_id, 'evidenceReference', p_evidence_reference));
  return 'failed_review_required';
end $$;
revoke all on function public.confirm_withdrawal_payout_absent(uuid, text, text) from public, anon;
grant execute on function public.confirm_withdrawal_payout_absent(uuid, text, text) to authenticated;

-- Refund approval is explicit and cannot run while any attempt may still finalize.
-- A failed_final attempt requires documented reconciliation by the admin team.
create or replace function public.approve_withdrawal_refund(p_withdrawal_id uuid, p_reason text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_request public.withdrawals%rowtype; v_reserved bigint;
begin
  if not public.withdrawal_is_admin('refund') then raise exception 'Withdrawal refund permission required'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 12 then raise exception 'Detailed refund reason required'; end if;
  select * into v_request from public.withdrawals where id = p_withdrawal_id for update;
  if not found then raise exception 'Withdrawal not found'; end if;
  if v_request.status = 'refunded' then return 'refunded'; end if;
  if v_request.status not in ('rejected_refund_pending', 'failed_review_required') then
    raise exception 'Withdrawal is not eligible for refund';
  end if;
  if exists (select 1 from public.withdrawal_payout_attempts where withdrawal_id = p_withdrawal_id
    and (status <> 'failed_final' or resolved_at is null)) then
    raise exception 'Payout attempt remains live or uncertain';
  end if;
  select reserved_diamonds into v_reserved from public.diamond_wallets
    where user_id = v_request.user_id for update;
  if v_reserved < v_request.requested_diamonds then raise exception 'Reserved diamonds missing'; end if;
  update public.diamond_wallets set reserved_diamonds = reserved_diamonds - v_request.requested_diamonds,
    available_diamonds = available_diamonds + v_request.requested_diamonds,
    updated_at = now() where user_id = v_request.user_id;
  insert into public.withdrawal_wallet_ledger
    (user_id, withdrawal_id, event_type, available_delta, reserved_delta, burned_delta)
    values (v_request.user_id, p_withdrawal_id, 'withdrawal_refund',
      v_request.requested_diamonds, -v_request.requested_diamonds, 0);
  update public.withdrawals set status = 'refunded', refunded_at = now(),
    refunded_by = auth.uid(), refund_reason = p_reason, updated_at = now()
    where id = p_withdrawal_id;
  insert into public.withdrawal_admin_audit(actor_user_id, action, withdrawal_id, previous_status, new_status, reason)
    values (auth.uid(), 'refund', p_withdrawal_id, v_request.status, 'refunded', p_reason);
  return 'refunded';
end $$;
revoke all on function public.approve_withdrawal_refund(uuid, text) from public, anon;
grant execute on function public.approve_withdrawal_refund(uuid, text) to authenticated;

-- Called only after an independent mainnet verifier has confirmed finality,
-- official USDC mint, exact ATA, exact net amount, and matching signature.
create or replace function public.finalize_verified_withdrawal(p_withdrawal_id uuid, p_attempt_id uuid)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_request public.withdrawals%rowtype; v_attempt public.withdrawal_payout_attempts%rowtype; v_reserved bigint;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  select * into v_request from public.withdrawals where id = p_withdrawal_id for update;
  if not found then raise exception 'Withdrawal not found'; end if;
  if v_request.status = 'completed' then return 'completed'; end if;
  if v_request.status = 'refunded' then raise exception 'Refunded withdrawal cannot complete'; end if;
  if v_request.status not in ('payout_submitted', 'confirming', 'reconciliation_required') then
    raise exception 'Invalid withdrawal transition';
  end if;
  select * into v_attempt from public.withdrawal_payout_attempts
    where id = p_attempt_id and withdrawal_id = p_withdrawal_id for update;
  if not found or v_attempt.status <> 'verified_finalized' or v_attempt.transaction_signature is null
    or v_attempt.destination_token_account <> v_request.destination_token_account
    or v_attempt.expected_usdc_base_units <> v_request.net_usdc_base_units then
    raise exception 'Finalized payout verification is required';
  end if;
  select reserved_diamonds into v_reserved from public.diamond_wallets
    where user_id = v_request.user_id for update;
  if v_reserved < v_request.requested_diamonds then raise exception 'Reserved diamonds missing'; end if;
  update public.diamond_wallets set reserved_diamonds = reserved_diamonds - v_request.requested_diamonds,
    burned_diamonds = burned_diamonds + v_request.requested_diamonds,
    updated_at = now() where user_id = v_request.user_id;
  insert into public.withdrawal_wallet_ledger
    (user_id, withdrawal_id, event_type, available_delta, reserved_delta, burned_delta)
    values (v_request.user_id, p_withdrawal_id, 'withdrawal_burn',
      0, -v_request.requested_diamonds, v_request.requested_diamonds);
  update public.withdrawals set status = 'completed', completed_at = now(),
    verified_payout_signature = v_attempt.transaction_signature, updated_at = now()
    where id = p_withdrawal_id;
  insert into public.withdrawal_admin_audit(action, withdrawal_id, previous_status, new_status, reason, metadata)
    values ('payout_completed', p_withdrawal_id, v_request.status, 'completed',
      'Finalized USDC transfer independently verified',
      jsonb_build_object('attemptId', p_attempt_id, 'signature', v_attempt.transaction_signature));
  return 'completed';
end $$;
revoke all on function public.finalize_verified_withdrawal(uuid, uuid) from public, anon, authenticated;
grant execute on function public.finalize_verified_withdrawal(uuid, uuid) to service_role;

create or replace function public.update_withdrawal_settings(p_values jsonb, p_reason text)
returns public.withdrawal_settings language plpgsql security definer set search_path = public, pg_temp as $$
declare v_before public.withdrawal_settings%rowtype; v_after public.withdrawal_settings%rowtype;
begin
  if not public.withdrawal_is_admin('configure') then raise exception 'Withdrawal configuration permission required'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 8 then raise exception 'Change reason required'; end if;
  if p_values is null or p_values = '{}'::jsonb or exists (
    select 1 from jsonb_object_keys(p_values) as setting_keys(key)
    where key not in ('withdrawals_enabled', 'payout_execution_enabled', 'min_withdrawal_diamonds',
      'max_daily_withdrawal_diamonds', 'withdrawal_fee_bps', 'diamonds_per_usdc', 'processing_notice_hours')
  ) then raise exception 'Invalid settings update'; end if;
  select * into v_before from public.withdrawal_settings where id = 1 for update;
  update public.withdrawal_settings set
    withdrawals_enabled = coalesce((p_values ->> 'withdrawals_enabled')::boolean, withdrawals_enabled),
    payout_execution_enabled = coalesce((p_values ->> 'payout_execution_enabled')::boolean, payout_execution_enabled),
    min_withdrawal_diamonds = coalesce((p_values ->> 'min_withdrawal_diamonds')::bigint, min_withdrawal_diamonds),
    max_daily_withdrawal_diamonds = coalesce((p_values ->> 'max_daily_withdrawal_diamonds')::bigint, max_daily_withdrawal_diamonds),
    withdrawal_fee_bps = coalesce((p_values ->> 'withdrawal_fee_bps')::integer, withdrawal_fee_bps),
    diamonds_per_usdc = coalesce((p_values ->> 'diamonds_per_usdc')::bigint, diamonds_per_usdc),
    processing_notice_hours = coalesce((p_values ->> 'processing_notice_hours')::integer, processing_notice_hours),
    updated_by = auth.uid(), updated_at = now()
    where id = 1 returning * into v_after;
  insert into public.withdrawal_admin_audit(actor_user_id, action, previous_status, new_status, reason, metadata)
    values (auth.uid(), 'settings_update', null, null, p_reason,
      jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_after)));
  return v_after;
end $$;
revoke all on function public.update_withdrawal_settings(jsonb, text) from public, anon;
grant execute on function public.update_withdrawal_settings(jsonb, text) to authenticated;

create or replace function public.get_withdrawal_dashboard(p_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_settings public.withdrawal_settings%rowtype;
  v_available bigint;
  v_reserved bigint;
  v_today bigint;
  v_history jsonb;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  select * into v_settings from public.withdrawal_settings where id = 1;
  select coalesce(available_diamonds, 0), coalesce(reserved_diamonds, 0)
    into v_available, v_reserved from public.diamond_wallets where user_id = p_user_id;
  v_available := coalesce(v_available, 0);
  v_reserved := coalesce(v_reserved, 0);
  select coalesce(sum(requested_diamonds), 0) into v_today from public.withdrawals
    where user_id = p_user_id and (submitted_at at time zone 'UTC')::date = (now() at time zone 'UTC')::date;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'destinationWallet', destination_wallet,
    'requestedDiamonds', requested_diamonds::text,
    'grossUsdcBaseUnits', gross_usdc_base_units::text,
    'feeUsdcBaseUnits', fee_usdc_base_units::text,
    'netUsdcBaseUnits', net_usdc_base_units::text,
    'status', status, 'submittedAt', submitted_at,
    'completedAt', completed_at, 'verifiedPayoutSignature', verified_payout_signature
  ) order by submitted_at desc), '[]'::jsonb) into v_history
    from (select * from public.withdrawals where user_id = p_user_id
      order by submitted_at desc limit 50) recent;
  return jsonb_build_object(
    'settings', jsonb_build_object(
      'withdrawalsEnabled', v_settings.withdrawals_enabled,
      'minWithdrawalDiamonds', v_settings.min_withdrawal_diamonds::text,
      'maxDailyWithdrawalDiamonds', v_settings.max_daily_withdrawal_diamonds::text,
      'feeBps', v_settings.withdrawal_fee_bps,
      'diamondsPerUsdc', v_settings.diamonds_per_usdc::text,
      'processingNoticeHours', v_settings.processing_notice_hours,
      'network', v_settings.network,
      'usdcMint', v_settings.usdc_mint
    ),
    'balance', jsonb_build_object(
      'availableDiamonds', v_available::text,
      'reservedDiamonds', v_reserved::text,
      'totalUnburnedDiamonds', (v_available + v_reserved)::text
    ),
    'submittedTodayDiamonds', v_today::text,
    'history', v_history
  );
end $$;
revoke all on function public.get_withdrawal_dashboard(uuid) from public, anon, authenticated;
grant execute on function public.get_withdrawal_dashboard(uuid) to service_role;

create or replace function public.get_withdrawal_worker_batch(p_kind text, p_limit integer default 25)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_result jsonb;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_limit not between 1 and 100 then raise exception 'Invalid batch limit'; end if;
  if p_kind = 'approved' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'destinationWallet', destination_wallet,
      'destinationTokenAccount', destination_token_account,
      'netUsdcBaseUnits', net_usdc_base_units::text,
      'status', status
    )), '[]'::jsonb) into v_result from (
      select * from public.withdrawals where status in ('approved', 'payout_preparing')
      order by approved_at, id limit p_limit
    ) candidates;
  elsif p_kind = 'unresolved' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'attemptId', attempt.id, 'withdrawalId', withdrawal.id,
      'signature', attempt.transaction_signature,
      'signedTransactionHex', encode(attempt.signed_transaction, 'hex'),
      'lastValidBlockHeight', attempt.last_valid_block_height::text,
      'destinationWallet', withdrawal.destination_wallet,
      'destinationTokenAccount', withdrawal.destination_token_account,
      'netUsdcBaseUnits', withdrawal.net_usdc_base_units::text,
      'status', attempt.status
    )), '[]'::jsonb) into v_result from (
      select * from public.withdrawal_payout_attempts
      where status in ('submitted', 'confirming', 'uncertain', 'verified_finalized')
      order by created_at, id limit p_limit
    ) attempt join public.withdrawals withdrawal on withdrawal.id = attempt.withdrawal_id;
  elsif p_kind = 'aged' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'status', status, 'submittedAt', submitted_at
    ) order by submitted_at), '[]'::jsonb) into v_result from (
      select withdrawal.id, withdrawal.status, withdrawal.submitted_at
      from public.withdrawals withdrawal cross join public.withdrawal_settings settings
      where settings.id = 1 and withdrawal.submitted_at < now() - make_interval(hours => settings.processing_notice_hours)
        and withdrawal.status in ('pending_review', 'approved', 'payout_preparing', 'payout_submitted', 'confirming', 'reconciliation_required')
      order by withdrawal.submitted_at limit p_limit
    ) overdue;
  else raise exception 'Invalid worker batch kind';
  end if;
  return v_result;
end $$;
revoke all on function public.get_withdrawal_worker_batch(text, integer) from public, anon, authenticated;
grant execute on function public.get_withdrawal_worker_batch(text, integer) to service_role;

create or replace function public.get_admin_withdrawal_dashboard()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_settings public.withdrawal_settings%rowtype; v_requests jsonb; v_audit jsonb; v_attempts jsonb;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  select * into v_settings from public.withdrawal_settings where id = 1;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'userId', user_id, 'destinationWallet', destination_wallet,
    'requestedDiamonds', requested_diamonds::text,
    'grossUsdcBaseUnits', gross_usdc_base_units::text,
    'feeUsdcBaseUnits', fee_usdc_base_units::text,
    'netUsdcBaseUnits', net_usdc_base_units::text,
    'status', status, 'submittedAt', submitted_at, 'approvedAt', approved_at,
    'completedAt', completed_at, 'verifiedPayoutSignature', verified_payout_signature
  ) order by submitted_at desc), '[]'::jsonb) into v_requests
    from (select * from public.withdrawals order by submitted_at desc limit 100) recent;
  select coalesce(jsonb_agg(jsonb_build_object(
    'actorUserId', actor_user_id, 'action', action, 'withdrawalId', withdrawal_id,
    'previousStatus', previous_status, 'newStatus', new_status, 'reason', reason,
    'createdAt', created_at
  ) order by created_at desc), '[]'::jsonb) into v_audit
    from (select * from public.withdrawal_admin_audit order by created_at desc limit 50) recent;
  select coalesce(jsonb_agg(jsonb_build_object(
    'attemptId', id, 'withdrawalId', withdrawal_id, 'attemptNumber', attempt_number,
    'signature', transaction_signature, 'status', status,
    'submittedAt', submitted_at, 'finalizedAt', finalized_at
  ) order by created_at desc), '[]'::jsonb) into v_attempts
    from (select * from public.withdrawal_payout_attempts order by created_at desc limit 100) recent;
  return jsonb_build_object(
    'settings', jsonb_build_object(
      'withdrawalsEnabled', v_settings.withdrawals_enabled,
      'payoutExecutionEnabled', v_settings.payout_execution_enabled,
      'minWithdrawalDiamonds', v_settings.min_withdrawal_diamonds::text,
      'maxDailyWithdrawalDiamonds', v_settings.max_daily_withdrawal_diamonds::text,
      'feeBps', v_settings.withdrawal_fee_bps,
      'diamondsPerUsdc', v_settings.diamonds_per_usdc::text,
      'processingNoticeHours', v_settings.processing_notice_hours,
      'network', v_settings.network, 'usdcMint', v_settings.usdc_mint,
      'updatedAt', v_settings.updated_at, 'updatedBy', v_settings.updated_by
    ),
    'withdrawals', v_requests, 'attempts', v_attempts, 'audit', v_audit,
    'totalReservedDiamonds', (select coalesce(sum(reserved_diamonds), 0)::text from public.diamond_wallets),
    'pendingNetUsdcBaseUnits', (select coalesce(sum(net_usdc_base_units), 0)::text
      from public.withdrawals where status in ('pending_review', 'approved', 'payout_preparing',
        'payout_submitted', 'confirming', 'reconciliation_required')),
    'completedFeeUsdcBaseUnits', (select coalesce(sum(fee_usdc_base_units), 0)::text
      from public.withdrawals where status = 'completed'),
    'overdueRequests', (select count(*)::text from public.withdrawals
      where submitted_at < now() - make_interval(hours => v_settings.processing_notice_hours)
        and status in ('pending_review', 'approved', 'payout_preparing', 'payout_submitted', 'confirming', 'reconciliation_required')),
    'submittedTodayDiamonds', (select coalesce(sum(requested_diamonds), 0)::text from public.withdrawals
      where (submitted_at at time zone 'UTC')::date = (now() at time zone 'UTC')::date)
  );
end $$;
revoke all on function public.get_admin_withdrawal_dashboard() from public, anon, authenticated;
grant execute on function public.get_admin_withdrawal_dashboard() to service_role;

-- Financial history is append-only even for accidental service-role writes.
create or replace function public.reject_withdrawal_ledger_change()
returns trigger language plpgsql as $$
begin raise exception 'Withdrawal ledger rows are immutable'; end $$;
drop trigger if exists reject_withdrawal_ledger_change on public.withdrawal_wallet_ledger;
create trigger reject_withdrawal_ledger_change before update or delete on public.withdrawal_wallet_ledger
  for each row execute function public.reject_withdrawal_ledger_change();
drop trigger if exists reject_withdrawal_admin_audit_change on public.withdrawal_admin_audit;
create trigger reject_withdrawal_admin_audit_change before update or delete on public.withdrawal_admin_audit
  for each row execute function public.reject_withdrawal_ledger_change();
