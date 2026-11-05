-- Public payout visibility is enabled by default. Users can opt out at any time.
alter table public.profiles
  alter column public_payout_visibility set default true;

update public.profiles
set public_payout_visibility = true,
    updated_at = now()
where public_payout_visibility = false;

-- Publish previously completed, verified payouts for profiles moved to the
-- default. This preserves the existing feed records and adds any missing rows.
insert into public.withdrawal_public_payout_events (
  withdrawal_id, user_id, net_usdc_base_units, transaction_signature,
  network, finalized_at, published_at
)
select w.id, w.user_id, w.net_usdc_base_units, w.verified_payout_signature,
       w.network_snapshot, w.completed_at, now()
from public.withdrawals w
join public.profiles p on p.user_id = w.user_id and p.public_payout_visibility
where w.status = 'completed'
  and w.completed_at is not null
  and w.verified_payout_signature is not null
on conflict (withdrawal_id) do nothing;

update public.withdrawal_public_payout_events e
set published_at = coalesce(e.published_at, now())
from public.profiles p
where p.user_id = e.user_id
  and p.public_payout_visibility
  and e.published_at is null;
