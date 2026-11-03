-- Public leaderboard aggregates from authoritative, immutable accounting ledgers.
-- Only support compensation is treated as an authorized admin reward. Missing
-- rewards and calculation corrections remain accounting adjustments, not minting.
create or replace function public.get_public_diamond_totals()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with totals as (
    select
      coalesce((select pg_catalog.sum(e.eligible_diamonds) from public.eligible_chat_earning_events e), 0)
        + coalesce((select pg_catalog.sum(r.diamonds) from public.referral_reward_ledger r where r.event_type = 'REFERRAL_COMMISSION'), 0)
        + coalesce((select pg_catalog.sum(a.diamond_delta) from public.admin_reward_adjustments a
                    where a.adjustment_type = 'support_compensation' and a.diamond_delta > 0), 0) as minted,
      coalesce((select pg_catalog.sum(l.burned_delta)
                from public.withdrawal_wallet_ledger l
                join public.withdrawals w on w.id = l.withdrawal_id
                where l.event_type = 'withdrawal_burn'
                  and w.status = 'completed'
                  and w.completed_at is not null
                  and w.verified_payout_signature is not null), 0) as burned
  )
  select pg_catalog.jsonb_build_object(
    'totalDiamondsMinted', minted::text,
    'totalDiamondsBurned', burned::text
  )
  from totals;
$$;

revoke all on function public.get_public_diamond_totals() from public, anon, authenticated;
grant execute on function public.get_public_diamond_totals() to service_role;
