-- A chat slot is governed by the configured daily allowance. Diamond reward
-- capacity determines whether that chat earns a reward, not whether it may run.
create or replace function public.reserve_eligible_chat_request(
  p_user_id uuid,p_chat_request_id uuid,p_utc_date date
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_req public.chat_reward_requests%rowtype;
  v_cutover timestamptz;
  v_limit integer;
  v_used integer;
  v_reset timestamptz;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null or p_chat_request_id is null or p_utc_date is null
     or p_utc_date<>(clock_timestamp() at time zone 'UTC')::date then
    raise exception 'Invalid chat request';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user_id::text,0));
  select * into v_req from public.chat_reward_requests
    where user_id=p_user_id and chat_request_id=p_chat_request_id for update;
  if found and v_req.status='completed' then
    return jsonb_build_object('state','completed','diamonds',v_req.reward_diamonds::text);
  end if;
  if found and v_req.status='reserved' and v_req.created_at>clock_timestamp()-interval '2 minutes' then
    return jsonb_build_object('state','in_progress');
  end if;

  -- Recover abandoned reservations on a retry. This is bounded to the user's
  -- current UTC day and is safe to repeat under the per-user advisory lock.
  update public.chat_reward_requests set status='released'
    where user_id=p_user_id and utc_date=p_utc_date and status='reserved'
      and created_at<=clock_timestamp()-interval '2 minutes';
  update public.subscription_reward_allocations set status='released'
    where user_id=p_user_id and utc_date=p_utc_date and status='reserved'
      and assigned_at<=clock_timestamp()-interval '2 minutes';
  if v_req.user_id is not null and v_req.status='reserved' then
    update public.subscription_reward_allocations set status='released'
      where chat_request_id=p_chat_request_id and status='reserved';
  end if;

  select effective_at into strict v_cutover from public.subscription_reward_policy_activation where singleton;
  select coalesce((select max(reset_at) from public.admin_chat_quota_resets
    where user_id=p_user_id and utc_date=p_utc_date),
    date_trunc('day',clock_timestamp() at time zone 'UTC') at time zone 'UTC') into v_reset;

  if clock_timestamp()<v_cutover then
    select coalesce(sum(daily_chat_limit_snapshot),0)::integer into v_limit
      from public.user_subscriptions where user_id=p_user_id and status='active'
        and activated_at<=clock_timestamp() and expires_at>clock_timestamp();
    if v_limit=0 then
      select daily_chat_limit into v_limit from public.membership_plans where id='free' and enabled;
    end if;
  else
    select (select f.daily_chat_slots from public.membership_reward_policy_eligible_versions f
      where f.plan_id='free' and f.effective_at<=clock_timestamp()
      order by f.effective_at desc,f.id desc limit 1)
      +coalesce(sum(r.daily_chat_slots),0)::integer into v_limit
    from public.user_subscriptions s join lateral (
      select daily_chat_slots from public.membership_reward_policy_eligible_versions p
      where p.plan_id=s.plan_id and p.effective_at<=clock_timestamp()
      order by p.effective_at desc,p.id desc limit 1
    ) r on true
    where s.user_id=p_user_id and s.status='active'
      and s.activated_at<=clock_timestamp() and s.expires_at>clock_timestamp();
  end if;

  select count(*)::integer into v_used from public.chat_reward_requests
    where user_id=p_user_id and utc_date=p_utc_date and created_at>=v_reset
      and status in ('reserved','completed') and chat_request_id<>p_chat_request_id;
  if coalesce(v_limit,0)<=0 then raise exception 'Chat is unavailable for this account'; end if;
  -- Return a normal result so stale-reservation cleanup above commits even
  -- when the user has reached the daily limit. Raising here would roll it back.
  if v_used>=v_limit then
    return jsonb_build_object('state','limit_reached','claimed',false,
      'dailyLimit',v_limit,'used',v_used);
  end if;

  if v_req.user_id is not null then
    update public.chat_reward_requests set status='reserved',utc_date=p_utc_date,
      reward_diamonds=0,free_reward=false,created_at=clock_timestamp(),completed_at=null
      where user_id=p_user_id and chat_request_id=p_chat_request_id;
  else
    insert into public.chat_reward_requests(user_id,chat_request_id,utc_date)
      values(p_user_id,p_chat_request_id,p_utc_date);
  end if;

  -- A missing reward allocation is valid: complete_eligible_chat_reward records
  -- the chat with zero Diamonds while preserving the chat allowance.
  if clock_timestamp()>=v_cutover then
    perform public.assign_subscription_reward_bucket(p_user_id,p_chat_request_id,p_utc_date);
  end if;
  return jsonb_build_object('state','reserved','claimed',true,
    'dailyLimit',v_limit,'used',v_used+1);
end $$;
revoke all on function public.reserve_eligible_chat_request(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.reserve_eligible_chat_request(uuid,uuid,date) to service_role;
