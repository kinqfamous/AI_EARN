-- Preserve a complete per-withdrawal record for every verified payout, including
-- completed rows created before the public payout capture trigger was installed.
insert into public.withdrawal_public_payout_events (
  withdrawal_id, user_id, net_usdc_base_units, transaction_signature,
  network, finalized_at, published_at
)
select w.id, w.user_id, w.net_usdc_base_units, w.verified_payout_signature,
       w.network_snapshot, w.completed_at,
       case when exists (select 1 from public.profiles p where p.user_id = w.user_id and p.public_payout_visibility)
         then now() else null end
from public.withdrawals w
where w.status = 'completed'
  and w.completed_at is not null
  and w.verified_payout_signature is not null
on conflict (withdrawal_id) do nothing;

-- Public aggregate totals include every verified payout. The individual feed
-- remains filtered by each account's existing public visibility preference.
create or replace function public.get_public_payout_totals()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'totalPaidUsdcBaseUnits', coalesce(sum(net_usdc_base_units), 0)::text,
    'payoutCount', count(*)::text
  )
  from public.withdrawal_public_payout_events
$$;
revoke all on function public.get_public_payout_totals() from public, anon, authenticated;
grant execute on function public.get_public_payout_totals() to service_role;

-- Revenue means collected subscription payments. Only approved, verified
-- payment intents count; pending, expired, rejected, and manual-review intents
-- are excluded. Amounts are stored in exact USDC base units.
create or replace function public.admin_subscription_revenue(p_since timestamptz default now() - interval '30 days')
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare result jsonb;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  select jsonb_build_object(
    'allTimeUsdcBaseUnits', coalesce(sum(amount_usdc_base_units), 0)::text,
    'periodUsdcBaseUnits', coalesce(sum(amount_usdc_base_units) filter (where coalesce(reviewed_at, created_at) >= p_since), 0)::text,
    'allTimePaymentCount', count(*)::text,
    'periodPaymentCount', count(*) filter (where coalesce(reviewed_at, created_at) >= p_since)::text
  ) into result
  from public.payment_intents
  where status = 'approved';
  return result;
end $$;
revoke all on function public.admin_subscription_revenue(timestamptz) from public, anon, authenticated;
grant execute on function public.admin_subscription_revenue(timestamptz) to service_role;
