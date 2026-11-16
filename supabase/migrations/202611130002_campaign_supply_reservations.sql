-- Add community reservations once; locked totals already include wallet reserved_diamonds.
-- Reporting only. Review and apply separately; never changes financial records.
begin;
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
 ), amounts as (
   select (m.data->>'totalDiamondsMinted')::numeric minted,
     (m.data->>'totalDiamondsBurned')::numeric burned,
     w.available,
     w.reserved + o.prediction + o.referral + p.equity + p.claimable + p.withdrawals locked,
     coalesce(p.ok,false) and r.ok accounts_ok
   from minted_burned m cross join wallets w cross join obligations o
   cross join reservation_check r left join pool p on true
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
revoke all on function public.get_public_roadmap_supply() from public, anon, authenticated;
grant execute on function public.get_public_roadmap_supply() to service_role;
notify pgrst, 'reload schema';
commit;
