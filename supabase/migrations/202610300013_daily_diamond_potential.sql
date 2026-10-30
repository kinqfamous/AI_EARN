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
  v_daily_diamond_potential bigint := 0;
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
    v_daily_diamond_potential:=least(greatest(0,v_free_cap::bigint-v_free_earned),v_eligible_rate::bigint*v_daily_limit);
  else
    select coalesce(sum(least(
      greatest(0,p.monthly_diamond_cap-s.earned_diamonds)::bigint,
      least(p.diamonds_per_chat,greatest(0,p.monthly_diamond_cap-s.earned_diamonds))::bigint*v_daily_limit
    )),0)::bigint into v_daily_diamond_potential
    from public.user_subscriptions s join public.membership_plans p on p.id=s.plan_id and p.enabled
    where s.user_id=p_user_id and s.status='active' and s.activated_at<=now() and s.expires_at>now();
  end if;

  select coalesce((select max(reset_at) from public.admin_chat_quota_resets
    where user_id=p_user_id and utc_date=(now() at time zone 'UTC')::date),
    date_trunc('day',now() at time zone 'UTC') at time zone 'UTC') into v_reset_at;
  select count(*)::integer into v_daily_chats from public.chat_reward_requests
    where user_id=p_user_id and utc_date=(now() at time zone 'UTC')::date
      and created_at>=v_reset_at and status in ('reserved','completed');
  return jsonb_build_object('activeSubscriptions',v_subscriptions,'activeSubscriptionCount',v_count,
    'dailyChatLimit',coalesce(v_daily_limit,0),'eligibleDiamondsPerChat',coalesce(v_eligible_rate,0),
    'dailyDiamondPotential',coalesce(v_daily_diamond_potential,0)::text,
    'isFreeFallback',v_count=0,'dailyChats',v_daily_chats,'dailyResetAt',v_reset_at);
end $$;
revoke all on function public.get_authoritative_chat_entitlements(uuid) from public,anon,authenticated;
grant execute on function public.get_authoritative_chat_entitlements(uuid) to service_role;
