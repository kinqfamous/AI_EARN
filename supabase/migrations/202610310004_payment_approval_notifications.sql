-- Persist a user-facing in-app notification for every successful subscription
-- activation, including both automatic payment matching and staff approval.
alter table public.user_notifications
  add column if not exists notification_type text not null default 'product'
  check (notification_type in ('product','payment'));

create index if not exists user_notifications_payment_recipient_created
  on public.user_notifications(recipient_user_id,created_at desc)
  where notification_type='payment';

create or replace function public.notify_subscription_payment_approved()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_plan_name text;
begin
  if new.status='approved' and (tg_op='INSERT' or old.status is distinct from 'approved') then
    select name into v_plan_name from public.membership_plans where id=new.plan_id;
    insert into public.user_notifications(recipient_user_id,created_by,title,message,notification_type)
    values(
      new.user_id,
      null,
      'Payment approved',
      'Your payment for the ' || coalesce(v_plan_name,new.plan_id) || ' subscription was approved. Your 30-day subscription is active.',
      'payment'
    );
  end if;
  return new;
end $$;
revoke all on function public.notify_subscription_payment_approved() from public,anon,authenticated;

drop trigger if exists payment_approved_notification on public.payment_intents;
create trigger payment_approved_notification
  after insert or update of status on public.payment_intents
  for each row execute function public.notify_subscription_payment_approved();
