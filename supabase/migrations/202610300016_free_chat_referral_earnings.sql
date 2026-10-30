-- A completed Free-tier reward must create the same canonical eligible-chat
-- earning event as a paid stacked reward. The paid path already calls
-- record_eligible_chat_earning inside credit_stacked_chat_reward.
-- This trigger runs in the same transaction as the Free wallet credit and
-- chat_reward_requests completion. A failure rolls the entire award back.
create or replace function public.record_free_chat_referral_earning()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_recorded boolean;
begin
  select public.record_eligible_chat_earning(
    new.user_id,
    new.chat_request_id,
    new.reward_diamonds,
    'chat:' || new.chat_request_id::text,
    new.completed_at
  ) into v_recorded;
  if not v_recorded then
    raise exception 'Eligible chat earning already exists for this request';
  end if;
  return new;
end $$;
revoke all on function public.record_free_chat_referral_earning() from public,anon,authenticated;

drop trigger if exists free_chat_referral_earning on public.chat_reward_requests;
create trigger free_chat_referral_earning
after update of status,reward_diamonds,free_reward on public.chat_reward_requests
for each row
when (old.status <> 'completed' and new.status = 'completed'
  and new.free_reward and new.reward_diamonds > 0)
execute function public.record_free_chat_referral_earning();

-- No historical wallet, reward, or commission rows are modified here.
-- Previously completed Free rewards need an audited reconciliation before
-- any missed referral commission is credited.
