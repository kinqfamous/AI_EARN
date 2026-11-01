-- Reconcile the newer chat API's claim contract with the subscription snapshot
-- quota logic. Migration 202610310001 replaced the single-flight RPC and
-- stopped returning `claimed`, so the API rejected every new reservation.
create or replace function public.reserve_eligible_chat_request(
  p_user_id uuid, p_chat_request_id uuid, p_utc_date date
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_limit integer;
  v_used integer;
  v_reset_at timestamptz;
  v_existing public.chat_reward_requests%rowtype;
  v_existing_found boolean := false;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null or p_chat_request_id is null or p_utc_date <> (now() at time zone 'UTC')::date then
    raise exception 'Invalid chat request';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('chat-reward:' || p_user_id::text, 0));
  select * into v_existing from public.chat_reward_requests
    where user_id=p_user_id and chat_request_id=p_chat_request_id for update;
  v_existing_found := found;

  if v_existing_found and v_existing.status='completed' then
    return jsonb_build_object('state','completed','diamonds',v_existing.reward_diamonds::text);
  end if;
  if v_existing_found and v_existing.status='reserved'
     and v_existing.created_at > now()-interval '2 minutes' then
    return jsonb_build_object('state','in_progress');
  end if;

  -- Requests have a 30-second provider timeout. Clear older abandoned holds so
  -- errors or interrupted requests cannot consume a user's daily chat slots.
  update public.chat_reward_requests set status='released'
    where user_id=p_user_id and utc_date=p_utc_date and status='reserved'
      and created_at<=now()-interval '2 minutes';

  select coalesce(sum(daily_chat_limit_snapshot),0)::integer into v_limit
    from public.user_subscriptions
    where user_id=p_user_id and status='active' and activated_at<=now() and expires_at>now();
  if v_limit=0 then
    select daily_chat_limit into v_limit from public.membership_plans where id='free' and enabled;
  end if;
  if coalesce(v_limit,0)<=0 then raise exception 'Chat is unavailable for this account'; end if;

  select coalesce((select max(reset_at) from public.admin_chat_quota_resets
    where user_id=p_user_id and utc_date=p_utc_date),
    date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')
    into v_reset_at;
  -- A stale reservation is reclaimed as the same request; do not count its old
  -- row against the daily allowance a second time.
  select count(*)::integer into v_used from public.chat_reward_requests
    where user_id=p_user_id and utc_date=p_utc_date and created_at>=v_reset_at
      and status in ('reserved','completed') and chat_request_id<>p_chat_request_id;
  if v_used>=v_limit then raise exception 'Daily chat limit reached'; end if;

  if v_existing_found then
    update public.chat_reward_requests set status='reserved',utc_date=p_utc_date,reward_diamonds=0,
      free_reward=false,created_at=now(),completed_at=null
      where user_id=p_user_id and chat_request_id=p_chat_request_id;
  else
    insert into public.chat_reward_requests(user_id,chat_request_id,utc_date)
      values(p_user_id,p_chat_request_id,p_utc_date);
  end if;
  return jsonb_build_object('state','reserved','claimed',true,'dailyLimit',v_limit,'used',v_used+1);
end $$;
revoke all on function public.reserve_eligible_chat_request(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.reserve_eligible_chat_request(uuid,uuid,date) to service_role;
