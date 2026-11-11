-- Idempotent, durable in-app notifications for Predict Number allocations that
-- have actually been credited to a user's wallet.
alter table public.user_notifications
  add column if not exists source_key text,
  add column if not exists action_url text;

alter table public.user_notifications
  drop constraint if exists user_notifications_notification_type_check;
alter table public.user_notifications
  add constraint user_notifications_notification_type_check
  check (notification_type in ('product','payment','prediction_winner'));

alter table public.user_notifications
  drop constraint if exists user_notifications_prediction_action_url_check;
alter table public.user_notifications
  add constraint user_notifications_prediction_action_url_check
  check (action_url is null or action_url like '/earn-more/predict-number%');

create unique index if not exists user_notifications_source_key_unique
  on public.user_notifications(source_key)
  where source_key is not null;

-- Do not deliver new alerts for claims completed before this feature was enabled.
create table if not exists public.prediction_winner_notification_config (
  id smallint primary key default 1 check (id = 1),
  enabled_at timestamptz not null default clock_timestamp()
);
insert into public.prediction_winner_notification_config(id) values (1) on conflict (id) do nothing;
alter table public.prediction_winner_notification_config enable row level security;
revoke all on public.prediction_winner_notification_config from public, anon, authenticated;
grant select on public.prediction_winner_notification_config to service_role;

create or replace function public.prediction_notify_claimed_winners()
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  inserted_count integer;
begin
  insert into public.user_notifications(
    recipient_user_id, title, message, notification_type, source_key, action_url
  )
  select
    allocation.user_id,
    'Congratulations! You Won 🎉',
    'You won ' || allocation.amount::text || ' diamonds in Predict Number! Your winnings have been credited to your diamond balance.',
    'prediction_winner',
    'predict_number:allocation:' || allocation.id::text,
    '/earn-more/predict-number?roundId=' || allocation.round_id::text
  from public.prediction_allocations allocation
  cross join public.prediction_winner_notification_config config
  join public.prediction_rounds round
    on round.id = allocation.round_id and round.status = 'completed'
  join public.prediction_wallet_ledger ledger
    on ledger.allocation_id = allocation.id
   and ledger.round_id = allocation.round_id
   and ledger.user_id = allocation.user_id
   and ledger.event_type = 'claim'
   and ledger.available_delta = allocation.amount
  where config.id = 1
    and allocation.claimed_at is not null
    and ledger.created_at >= config.enabled_at
  on conflict (source_key) where source_key is not null do nothing;

  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$$;

revoke all on function public.prediction_notify_claimed_winners() from public, anon, authenticated;
grant execute on function public.prediction_notify_claimed_winners() to service_role;
