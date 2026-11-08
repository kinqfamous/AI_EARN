-- Atomically claim every completed, unclaimed prediction allocation for one
-- authenticated user. This changes only wallet credits and claim records.
create or replace function public.prediction_claim_all(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  a record;
  claimed_allocation public.prediction_allocations%rowtype;
  allocation_ids uuid[] := array[]::uuid[];
  allocation_id uuid;
  total_amount numeric := 0;
  claimed_count integer := 0;
  available_balance bigint;
begin
  if p_user_id is null then raise exception 'Authenticated user required'; end if;

  -- Lock in a stable order so simultaneous bulk claims cannot double-credit.
  for a in
    select allocation.id, allocation.amount
    from public.prediction_allocations allocation
    join public.prediction_rounds round on round.id = allocation.round_id
    where allocation.user_id = p_user_id
      and allocation.claimed_at is null
      and round.status = 'completed'
    order by allocation.id
    for update of allocation
  loop
    allocation_ids := array_append(allocation_ids, a.id);
    total_amount := total_amount + a.amount;
  end loop;

  select wallet.available_diamonds into available_balance
  from public.diamond_wallets wallet
  where wallet.user_id = p_user_id
  for update;
  if not found then raise exception 'Wallet not found'; end if;

  if cardinality(allocation_ids) = 0 then
    return jsonb_build_object('claimed_count', 0, 'amount', '0', 'available_diamonds', available_balance);
  end if;

  update public.diamond_wallets
  set available_diamonds = available_diamonds + total_amount::bigint, updated_at = clock_timestamp()
  where user_id = p_user_id
  returning available_diamonds into available_balance;

  foreach allocation_id in array allocation_ids loop
    update public.prediction_allocations
    set claimed_at = clock_timestamp()
    where id = allocation_id and claimed_at is null
    returning * into claimed_allocation;
    if found then
      insert into public.prediction_wallet_ledger(round_id, entry_id, allocation_id, user_id, event_type, available_delta)
      values(claimed_allocation.round_id, claimed_allocation.entry_id, claimed_allocation.id, p_user_id, 'claim', claimed_allocation.amount);
      claimed_count := claimed_count + 1;
    end if;
  end loop;

  return jsonb_build_object('claimed_count', claimed_count, 'amount', total_amount::text, 'available_diamonds', available_balance);
end;
$$;

revoke all on function public.prediction_claim_all(uuid) from public, anon, authenticated;
grant execute on function public.prediction_claim_all(uuid) to service_role;
