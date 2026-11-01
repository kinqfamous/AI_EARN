-- A claim credits the spendable diamond wallet. Enforce account restrictions
-- inside the client-callable RPC so direct PostgREST calls cannot bypass the API.
create or replace function public.claim_referral_rewards()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_email_confirmed timestamptz;
  v_amount bigint;
  v_count bigint;
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  if public.admin_user_is_restricted(v_user) then raise exception 'Account activity is restricted'; end if;
  if coalesce((select setting_value->>'enabled' from public.admin_platform_settings where setting_key='maintenance'), 'true') = 'true' then
    raise exception 'Referral claims are unavailable during maintenance';
  end if;
  select email_confirmed_at into v_email_confirmed from auth.users where id = v_user;
  if v_email_confirmed is null then raise exception 'Verified account required to claim referral rewards'; end if;

  with claimable as (
    select id, diamonds from public.referral_reward_ledger
    where referrer_user_id = v_user and event_type = 'REFERRAL_COMMISSION' and claimed_at is null
    order by created_at, id
    for update
  ), claimed as (
    update public.referral_reward_ledger ledger
      set claimed_at = now()
      from claimable
      where ledger.id = claimable.id
      returning ledger.diamonds
  )
  select coalesce(sum(diamonds), 0), count(*) into v_amount, v_count from claimed;

  if v_amount <= 0 then raise exception 'No claimable referral rewards'; end if;
  insert into public.diamond_wallets (user_id, available_diamonds)
  values (v_user, v_amount)
  on conflict (user_id) do update set
    available_diamonds = public.diamond_wallets.available_diamonds + excluded.available_diamonds,
    updated_at = now();
  return jsonb_build_object('claimed', true, 'diamonds', v_amount::text, 'rewardCount', v_count);
end $$;
revoke all on function public.claim_referral_rewards() from public, anon;
grant execute on function public.claim_referral_rewards() to authenticated;
