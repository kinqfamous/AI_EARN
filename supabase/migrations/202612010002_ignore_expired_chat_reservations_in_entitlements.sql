-- Expired chat reservations must not remain counted in the user's daily allowance.
-- Preserve all existing reward policy and bonus entitlement fields from the
-- current authoritative RPC, replacing only its dailyChats value.
begin;

alter function public.get_authoritative_chat_entitlements(uuid)
  rename to get_authoritative_chat_entitlements_before_reservation_expiry;
revoke all on function public.get_authoritative_chat_entitlements_before_reservation_expiry(uuid)
  from public, anon, authenticated, service_role;

create function public.get_authoritative_chat_entitlements(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_result jsonb;
  v_now timestamptz;
  v_utc_day date;
  v_reset_at timestamptz;
  v_used integer;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null then raise exception 'User is required'; end if;

  v_now:=clock_timestamp();
  v_utc_day:=(v_now at time zone 'UTC')::date;
  v_result:=public.get_authoritative_chat_entitlements_before_reservation_expiry(p_user_id);
  v_reset_at:=coalesce((v_result->>'dailyResetAt')::timestamptz,
    date_trunc('day',v_now at time zone 'UTC') at time zone 'UTC');

  select count(*)::integer into v_used
  from public.chat_reward_requests r
  where r.user_id=p_user_id and r.utc_date=v_utc_day and r.created_at>=v_reset_at
    and (r.status='completed' or (r.status='reserved' and r.created_at>v_now-interval '2 minutes'));

  return v_result||jsonb_build_object('serverTime',v_now,'dailyChats',v_used);
end $$;

revoke all on function public.get_authoritative_chat_entitlements(uuid) from public, anon, authenticated;
grant execute on function public.get_authoritative_chat_entitlements(uuid) to service_role;

notify pgrst, 'reload schema';

commit;
