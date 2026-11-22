-- Keep homepage figures aggregate-only and count distinct finalized, verified mainnet USDC payouts.
begin;
create or replace function public.get_public_roadmap_ecosystem_stats()
returns jsonb
language sql
stable
security definer
set search_path = ''
set statement_timeout = '8s'
as $$
  with verified_payouts as (
    select distinct on (w.verified_payout_signature)
      w.verified_payout_signature, w.net_usdc_base_units
    from public.withdrawals w
    join public.withdrawal_public_payout_events e
      on e.withdrawal_id = w.id
      and e.transaction_signature = w.verified_payout_signature
      and e.network = 'mainnet-beta'
      and e.finalized_at is not null
    where w.status = 'completed'
      and w.completed_at is not null
      and w.verified_payout_signature is not null
      and w.network_snapshot = 'mainnet-beta'
      and w.usdc_mint_snapshot = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    order by w.verified_payout_signature, w.completed_at, w.id
  )
  select jsonb_build_object(
    'registeredUsers', (select count(*)::text from auth.users),
    'totalPaidUsdcBaseUnits', coalesce((select sum(net_usdc_base_units)::numeric::text from verified_payouts), '0'),
    'payoutCount', (select count(*)::text from verified_payouts),
    'dataTimestamp', statement_timestamp()
  );
$$;
revoke all on function public.get_public_roadmap_ecosystem_stats() from public, anon, authenticated;
grant execute on function public.get_public_roadmap_ecosystem_stats() to service_role;
notify pgrst, 'reload schema';
commit;
