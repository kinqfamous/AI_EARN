-- Read-only candidate report. It does not repair or mutate historical records.
-- Review each result against audit/support evidence and wallet history before
-- authorizing any separate remediation.
select a.id as adjustment_id,
       a.idempotency_key as request_id,
       a.user_id,
       a.actor_user_id,
       a.adjustment_type,
       a.diamond_delta,
       a.reason,
       a.created_at,
       w.available_diamonds as current_available_diamonds,
       w.burned_diamonds as current_wallet_burned_diamonds
from public.admin_reward_adjustments a
left join public.admin_adjustment_burns b on b.adjustment_id=a.id
left join public.diamond_wallets w on w.user_id=a.user_id
where a.diamond_delta<0
  and b.adjustment_id is null
order by a.created_at,a.id;
