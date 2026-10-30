-- All chat rewards are now minted server-side after a completed AI response.
-- Pending rows also provide an atomic daily quota reservation.
create table if not exists public.chat_reward_requests (
  user_id uuid not null references auth.users(id) on delete restrict,
  chat_request_id uuid not null,
  utc_date date not null,
  status text not null default 'reserved' check (status in ('reserved','completed','released')),
  reward_diamonds bigint not null default 0 check (reward_diamonds >= 0),
  free_reward boolean not null default false,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  primary key (user_id, chat_request_id),
  check ((status = 'completed') = (completed_at is not null))
);
create index if not exists chat_reward_requests_daily_usage
  on public.chat_reward_requests(user_id, utc_date, created_at)
  where status in ('reserved','completed');
revoke insert, update, delete on public.diamond_wallets, public.chat_reward_ledger,
  public.daily_chat_usage, public.user_subscriptions from anon, authenticated;
grant select on public.diamond_wallets, public.chat_reward_ledger,
  public.daily_chat_usage, public.user_subscriptions to authenticated;
alter table public.chat_reward_requests enable row level security;
revoke all on public.chat_reward_requests from public, anon, authenticated;
grant select, insert, update on public.chat_reward_requests to service_role;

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
  if found and v_existing.status='completed' then
    return jsonb_build_object('state','completed','diamonds',v_existing.reward_diamonds::text);
  elsif found and v_existing.status='reserved' then
    return jsonb_build_object('state','reserved');
  end if;

  select coalesce(sum(p.daily_chat_limit),0)::integer into v_limit
    from public.user_subscriptions s join public.membership_plans p on p.id=s.plan_id and p.enabled
    where s.user_id=p_user_id and s.status='active' and s.activated_at<=now() and s.expires_at>now();
  if v_limit=0 then
    select daily_chat_limit into v_limit from public.membership_plans where id='free' and enabled;
  end if;
  if coalesce(v_limit,0)<=0 then raise exception 'Chat is unavailable for this account'; end if;
  select coalesce((select max(reset_at) from public.admin_chat_quota_resets
    where user_id=p_user_id and utc_date=p_utc_date), date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')
    into v_reset_at;
  select count(*)::integer into v_used from public.chat_reward_requests
    where user_id=p_user_id and utc_date=p_utc_date and created_at>=v_reset_at and status in ('reserved','completed');
  if v_used>=v_limit then raise exception 'Daily chat limit reached'; end if;

  if v_existing_found then
    update public.chat_reward_requests set status='reserved',utc_date=p_utc_date,reward_diamonds=0,
      free_reward=false,created_at=now(),completed_at=null
      where user_id=p_user_id and chat_request_id=p_chat_request_id;
  else
    insert into public.chat_reward_requests(user_id,chat_request_id,utc_date)
      values(p_user_id,p_chat_request_id,p_utc_date);
  end if;
  return jsonb_build_object('state','reserved','dailyLimit',v_limit,'used',v_used+1);
end $$;
revoke all on function public.reserve_eligible_chat_request(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.reserve_eligible_chat_request(uuid,uuid,date) to service_role;

create or replace function public.complete_eligible_chat_reward(
  p_user_id uuid, p_chat_request_id uuid, p_completed_at timestamptz
) returns bigint language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_request public.chat_reward_requests%rowtype;
  v_has_paid boolean;
  v_reward bigint := 0;
  v_earned bigint := 0;
  v_rate integer;
  v_cap integer;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_completed_at is null or p_completed_at>now()+interval '1 minute' then raise exception 'Invalid completion time'; end if;
  perform pg_advisory_xact_lock(hashtextextended('chat-reward:' || p_user_id::text, 0));
  select * into v_request from public.chat_reward_requests
    where user_id=p_user_id and chat_request_id=p_chat_request_id for update;
  if not found then raise exception 'Chat quota reservation required'; end if;
  if v_request.status='completed' then return v_request.reward_diamonds; end if;
  if v_request.status<>'reserved' or v_request.utc_date<>(p_completed_at at time zone 'UTC')::date then
    raise exception 'Valid pending chat reservation required';
  end if;

  select exists(select 1 from public.user_subscriptions s
    where s.user_id=p_user_id and s.status='active' and s.activated_at<=p_completed_at and s.expires_at>p_completed_at)
    into v_has_paid;
  if v_has_paid then
    v_reward:=public.credit_stacked_chat_reward(p_user_id,p_chat_request_id,p_completed_at);
  else
    select diamonds_per_chat,monthly_diamond_cap into v_rate,v_cap
      from public.membership_plans where id='free' and enabled;
    if v_rate is null or v_cap is null then raise exception 'Free chat rewards are unavailable'; end if;
    select coalesce(sum(reward_diamonds),0) into v_earned from public.chat_reward_requests
      where user_id=p_user_id and free_reward and status='completed'
        and completed_at>p_completed_at-interval '30 days';
    v_reward:=least(v_rate::bigint,greatest(0,v_cap::bigint-v_earned));
    if v_reward>0 then
      insert into public.diamond_wallets(user_id,available_diamonds) values(p_user_id,v_reward)
      on conflict(user_id) do update set available_diamonds=public.diamond_wallets.available_diamonds+excluded.available_diamonds,updated_at=now();
    end if;
  end if;
  update public.chat_reward_requests set status='completed',reward_diamonds=v_reward,
    free_reward=not v_has_paid,completed_at=p_completed_at
    where user_id=p_user_id and chat_request_id=p_chat_request_id;
  insert into public.daily_chat_usage(user_id,utc_date,completed_chats)
    values(p_user_id,v_request.utc_date,1)
    on conflict(user_id,utc_date) do update set completed_chats=public.daily_chat_usage.completed_chats+1,updated_at=now();
  return v_reward;
end $$;
revoke all on function public.complete_eligible_chat_reward(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.complete_eligible_chat_reward(uuid,uuid,timestamptz) to service_role;

create or replace function public.release_eligible_chat_request(p_user_id uuid,p_chat_request_id uuid)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  update public.chat_reward_requests set status='released'
    where user_id=p_user_id and chat_request_id=p_chat_request_id and status='reserved';
end $$;
revoke all on function public.release_eligible_chat_request(uuid,uuid) from public,anon,authenticated;
grant execute on function public.release_eligible_chat_request(uuid,uuid) to service_role;

create or replace function public.get_authoritative_chat_entitlements(p_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  v_subscriptions jsonb;
  v_count integer;
  v_daily_limit integer;
  v_eligible_rate integer;
  v_daily_chats integer;
  v_reset_at timestamptz;
  v_free_earned bigint;
  v_free_cap integer;
  v_free_rate integer;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null then raise exception 'User is required'; end if;
  select count(*)::integer,coalesce(sum(p.daily_chat_limit),0)::integer,
    coalesce(sum(least(p.diamonds_per_chat,greatest(0,p.monthly_diamond_cap-s.earned_diamonds))),0)::integer,
    coalesce(jsonb_agg(jsonb_build_object(
      'id',s.id,'planId',s.plan_id,'planName',p.name,'activatedAt',s.activated_at,
      'expiresAt',s.expires_at,'earnedDiamonds',s.earned_diamonds,
      'dailyChatLimit',p.daily_chat_limit,'diamondsPerEligibleChat',p.diamonds_per_chat,
      'monthlyDiamondCap',p.monthly_diamond_cap,
      'remainingDiamondCapacity',greatest(0,p.monthly_diamond_cap-s.earned_diamonds),
      'eligibleDiamondRate',least(p.diamonds_per_chat,greatest(0,p.monthly_diamond_cap-s.earned_diamonds))
    ) order by s.activated_at), '[]'::jsonb)
    into v_count,v_daily_limit,v_eligible_rate,v_subscriptions
    from public.user_subscriptions s join public.membership_plans p on p.id=s.plan_id and p.enabled
    where s.user_id=p_user_id and s.status='active' and s.activated_at<=now() and s.expires_at>now();
  if v_count=0 then
    select daily_chat_limit,diamonds_per_chat,monthly_diamond_cap
      into v_daily_limit,v_free_rate,v_free_cap from public.membership_plans where id='free' and enabled;
    select coalesce(sum(reward_diamonds),0) into v_free_earned from public.chat_reward_requests
      where user_id=p_user_id and free_reward and status='completed' and completed_at>now()-interval '30 days';
    v_eligible_rate:=least(v_free_rate::bigint,greatest(0,v_free_cap::bigint-v_free_earned))::integer;
  end if;
  select coalesce((select max(reset_at) from public.admin_chat_quota_resets
    where user_id=p_user_id and utc_date=(now() at time zone 'UTC')::date),
    date_trunc('day',now() at time zone 'UTC') at time zone 'UTC') into v_reset_at;
  select count(*)::integer into v_daily_chats from public.chat_reward_requests
    where user_id=p_user_id and utc_date=(now() at time zone 'UTC')::date
      and created_at>=v_reset_at and status in ('reserved','completed');
  return jsonb_build_object('activeSubscriptions',v_subscriptions,'activeSubscriptionCount',v_count,
    'dailyChatLimit',coalesce(v_daily_limit,0),'eligibleDiamondsPerChat',coalesce(v_eligible_rate,0),
    'isFreeFallback',v_count=0,'dailyChats',v_daily_chats,'dailyResetAt',v_reset_at);
end $$;
revoke all on function public.get_authoritative_chat_entitlements(uuid) from public,anon,authenticated;
grant execute on function public.get_authoritative_chat_entitlements(uuid) to service_role;
