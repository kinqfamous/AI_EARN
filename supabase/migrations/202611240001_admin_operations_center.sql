-- Read-only reporting support for the integrated Admin Overview.
-- This adds no financial writes and uses the same ledgers as the public supply
-- and existing administration RPCs.
begin;

create or replace function public.admin_operations_snapshot(p_since timestamptz default now() - interval '30 days')
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, auth, game_private as $$
declare
  v_now timestamptz := now();
  v_since timestamptz := greatest(coalesce(p_since, v_now - interval '30 days'), v_now - interval '90 days');
  v_summary jsonb;
  v_diamonds jsonb;
  v_subscriptions jsonb;
  v_trends jsonb;
  v_referrals jsonb;
  v_payments jsonb;
  v_withdrawals jsonb;
  v_payouts jsonb;
  v_audit jsonb;
  v_policies jsonb;
  v_withdrawal_settings jsonb;
  v_maintenance jsonb;
  v_prediction jsonb;
  v_x_task jsonb;
  v_staking jsonb;
  v_spin_staking jsonb;
  v_flip_pool jsonb;
  v_available numeric;
  v_reserved numeric;
  v_rate numeric;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;

  select jsonb_build_object(
    'registeredUsers',(select count(*)::text from auth.users),
    'newRegistrations',(select count(*)::text from auth.users where created_at >= v_since),
    'freeUsers',(select count(*)::text from auth.users u where not exists (
      select 1 from public.user_subscriptions s where s.user_id=u.id and s.status='active'
        and s.activated_at<=v_now and s.expires_at>v_now)),
    'activePaidSubscribers',(select count(distinct user_id)::text from public.user_subscriptions
      where status='active' and activated_at<=v_now and expires_at>v_now),
    'activeSubscriptions',(select count(*)::text from public.user_subscriptions
      where status='active' and activated_at<=v_now and expires_at>v_now),
    'subscriptionPurchases',(select count(*)::text from public.user_subscriptions where created_at>=v_since),
    'subscriptionExpirations',(select count(*)::text from public.user_subscriptions where expires_at>=v_since and expires_at<=v_now),
    'suspendedUsers',(select count(*)::text from (select distinct on(target_user_id) target_user_id,action,expires_at
      from public.account_enforcement_events order by target_user_id,created_at desc,id desc) e
      where e.action='suspend' and e.expires_at>v_now),
    'blockedUsers',(select count(*)::text from (select distinct on(target_user_id) target_user_id,action
      from public.account_enforcement_events order by target_user_id,created_at desc,id desc) e where e.action='block'),
    'subscriptionsByTier',coalesce((select jsonb_object_agg(plan_id, n) from (
      select plan_id,count(*)::text n from public.user_subscriptions
      where status='active' and activated_at<=v_now and expires_at>v_now group by plan_id
    ) t),'{}'::jsonb),
    'activeUsers',(select count(distinct user_id)::text from public.user_daily_activity
      where utc_date=(v_now at time zone 'UTC')::date),
    'dailyChatVolume',(select coalesce(sum(completed_chats),0)::text from public.daily_chat_usage
      where utc_date=(v_now at time zone 'UTC')::date),
    'activeChatUsers',(select count(*)::text from public.daily_chat_usage
      where utc_date=(v_now at time zone 'UTC')::date and completed_chats>0),
    'eligibleRewardedChats',(select count(*)::text from public.eligible_chat_earning_events where earned_at>=v_since),
    'eligibleChatDiamonds',(select coalesce(sum(eligible_diamonds),0)::text from public.eligible_chat_earning_events where earned_at>=v_since),
    'freeEligibleRewardedChats',(
      select count(*)::text from (
        select a.chat_request_id from public.subscription_reward_allocations a
          where a.bucket_type='free' and a.status='completed' and a.completed_at>=v_since
        union
        select r.chat_request_id from public.chat_reward_requests r
          where r.free_reward and r.status='completed' and r.completed_at>=v_since
            and not exists(select 1 from public.subscription_reward_allocations a where a.chat_request_id=r.chat_request_id)
      ) free_chats
    ),
    'freeEligibleChatDiamonds',(
      select coalesce(sum(diamonds),0)::text from (
        select a.diamonds::numeric diamonds from public.subscription_reward_allocations a
          where a.bucket_type='free' and a.status='completed' and a.completed_at>=v_since
        union all
        select r.reward_diamonds::numeric from public.chat_reward_requests r
          where r.free_reward and r.status='completed' and r.completed_at>=v_since
            and not exists(select 1 from public.subscription_reward_allocations a where a.chat_request_id=r.chat_request_id)
      ) free_rewards
    ),
    'maintenance',(select setting_value from public.admin_platform_settings where setting_key='maintenance'),
    'asOf',v_now,
    'windowSince',v_since
  ) into v_summary;
  v_subscriptions := jsonb_build_object(
    'activeUniqueUsers',v_summary->'activePaidSubscribers',
    'activeRecords',v_summary->'activeSubscriptions',
    'byTier',v_summary->'subscriptionsByTier'
  );

  v_diamonds := public.get_public_diamond_totals();
  select coalesce(sum(available_diamonds),0),coalesce(sum(reserved_diamonds),0)
    into v_available,v_reserved from public.diamond_wallets;
  select diamonds_per_usdc into v_rate from public.withdrawal_settings where id=1;
  v_rate := coalesce(v_rate,100);

  with days as (
    select gs::date as report_day from generate_series(
      date_trunc('day',v_since at time zone 'UTC'),
      date_trunc('day',v_now at time zone 'UTC'),interval '1 day') gs
  ), registrations as (
    select (created_at at time zone 'UTC')::date as report_day,count(*) n from auth.users
    where created_at >= (date_trunc('day',v_since at time zone 'UTC') at time zone 'UTC')
      and created_at < ((date_trunc('day',v_now at time zone 'UTC')+interval '1 day') at time zone 'UTC')
    group by 1
  ), activity as (
    select utc_date as report_day,count(distinct user_id) n from public.user_daily_activity
    where utc_date between date_trunc('day',v_since at time zone 'UTC')::date and (v_now at time zone 'UTC')::date
    group by utc_date
  ), chats as (
    select utc_date as report_day,sum(completed_chats) n from public.daily_chat_usage
    where utc_date between date_trunc('day',v_since at time zone 'UTC')::date and (v_now at time zone 'UTC')::date
    group by utc_date
  ), chat_mint_sources as (
    select (e.earned_at at time zone 'UTC')::date as report_day,e.eligible_diamonds::numeric diamonds
      from public.eligible_chat_earning_events e
      where e.earned_at >= (date_trunc('day',v_since at time zone 'UTC') at time zone 'UTC')
        and e.earned_at < ((date_trunc('day',v_now at time zone 'UTC')+interval '1 day') at time zone 'UTC')
    union all
    select (l.completed_at at time zone 'UTC')::date as report_day,l.diamonds::numeric
      from public.chat_reward_ledger l
      where l.completed_at >= (date_trunc('day',v_since at time zone 'UTC') at time zone 'UTC')
        and l.completed_at < ((date_trunc('day',v_now at time zone 'UTC')+interval '1 day') at time zone 'UTC')
        and not exists(select 1 from public.eligible_chat_earning_events e where e.user_id=l.user_id and e.chat_request_id=l.chat_request_id)
    union all
    select (r.completed_at at time zone 'UTC')::date as report_day,r.reward_diamonds::numeric
      from public.chat_reward_requests r
      where r.status='completed' and r.free_reward
        and r.completed_at >= (date_trunc('day',v_since at time zone 'UTC') at time zone 'UTC')
        and r.completed_at < ((date_trunc('day',v_now at time zone 'UTC')+interval '1 day') at time zone 'UTC')
        and not exists(select 1 from public.eligible_chat_earning_events e where e.user_id=r.user_id and e.chat_request_id=r.chat_request_id)
        and not exists(select 1 from public.chat_reward_ledger l where l.user_id=r.user_id and l.chat_request_id=r.chat_request_id)
  ), chat_mints as (select report_day,sum(diamonds) n from chat_mint_sources group by report_day),
  extra_mints as (
    select report_day,sum(diamonds) n from (
      select (r.created_at at time zone 'UTC')::date as report_day,r.diamonds::numeric
        from public.referral_reward_ledger r where r.event_type='REFERRAL_COMMISSION'
          and r.created_at >= (date_trunc('day',v_since at time zone 'UTC') at time zone 'UTC')
          and r.created_at < ((date_trunc('day',v_now at time zone 'UTC')+interval '1 day') at time zone 'UTC')
      union all
      select (a.created_at at time zone 'UTC')::date as report_day,a.diamond_delta::numeric
        from public.admin_reward_adjustments a where a.adjustment_type='support_compensation' and a.diamond_delta>0
          and a.created_at >= (date_trunc('day',v_since at time zone 'UTC') at time zone 'UTC')
          and a.created_at < ((date_trunc('day',v_now at time zone 'UTC')+interval '1 day') at time zone 'UTC')
    ) m group by report_day
  ), burn_sources as (
    select (w.completed_at at time zone 'UTC')::date as report_day,l.burned_delta::numeric diamonds
      from public.withdrawal_wallet_ledger l join public.withdrawals w on w.id=l.withdrawal_id
      where l.event_type='withdrawal_burn' and w.status='completed' and w.completed_at is not null
        and w.verified_payout_signature is not null
        and w.completed_at >= (date_trunc('day',v_since at time zone 'UTC') at time zone 'UTC')
        and w.completed_at < ((date_trunc('day',v_now at time zone 'UTC')+interval '1 day') at time zone 'UTC')
    union all
    select (b.created_at at time zone 'UTC')::date as report_day,b.amount::numeric from public.prediction_fee_burns b
      where b.created_at >= (date_trunc('day',v_since at time zone 'UTC') at time zone 'UTC')
        and b.created_at < ((date_trunc('day',v_now at time zone 'UTC')+interval '1 day') at time zone 'UTC')
    union all
    select (l.created_at at time zone 'UTC')::date as report_day,l.burned_delta::numeric from public.diamond_flip_ledger l
      where l.created_at >= (date_trunc('day',v_since at time zone 'UTC') at time zone 'UTC')
        and l.created_at < ((date_trunc('day',v_now at time zone 'UTC')+interval '1 day') at time zone 'UTC')
    union all
    select (r.created_at at time zone 'UTC')::date as report_day,l.burned::numeric from game_private.diamond_spin_ledger l
      join game_private.diamond_spin_results r on r.id=l.spin_id
      where r.created_at >= (date_trunc('day',v_since at time zone 'UTC') at time zone 'UTC')
        and r.created_at < ((date_trunc('day',v_now at time zone 'UTC')+interval '1 day') at time zone 'UTC')
    union all
    select (l.created_at at time zone 'UTC')::date as report_day,l.burned::numeric from game_private.stake_ledger l
      where l.created_at >= (date_trunc('day',v_since at time zone 'UTC') at time zone 'UTC')
        and l.created_at < ((date_trunc('day',v_now at time zone 'UTC')+interval '1 day') at time zone 'UTC')
    union all
    select (o.created_at at time zone 'UTC')::date as report_day,o.burned_delta::numeric from public.platform_wallet_operations o
      where o.action='burn'
        and o.created_at >= (date_trunc('day',v_since at time zone 'UTC') at time zone 'UTC')
        and o.created_at < ((date_trunc('day',v_now at time zone 'UTC')+interval '1 day') at time zone 'UTC')
  ), burns as (select report_day,sum(diamonds) n from burn_sources group by report_day)
  select coalesce(jsonb_agg(jsonb_build_object(
    'day',d.report_day,'registrations',coalesce(registrations.n,0)::text,
    'activeUsers',coalesce(activity.n,0)::text,'chats',coalesce(chats.n,0)::text,
    'minted',(coalesce(chat_mints.n,0)+coalesce(extra_mints.n,0))::text,
    'burned',coalesce(burns.n,0)::text
  ) order by d.report_day),'[]'::jsonb) into v_trends
  from days d left join registrations using(report_day) left join activity using(report_day)
    left join chats using(report_day) left join chat_mints using(report_day)
    left join extra_mints using(report_day) left join burns using(report_day);

  select jsonb_build_object(
    'attributed',(select count(*)::text from public.referral_relationships where status='active'),
    'new',(select count(*)::text from public.referral_relationships where status='active' and attributed_at>=v_since),
    'eligibleEvents',(select count(*)::text from public.referral_commission_events where earned_at>=v_since),
    'eligibleSourceDiamonds',(select coalesce(sum(eligible_source_diamonds),0)::text from public.referral_commission_events where earned_at>=v_since),
    'pendingSettlements',(select count(*)::text from public.referral_commission_events where settlement_status='pending' and earned_at>=v_since),
    'completedDiamonds',(select coalesce(sum(diamonds),0)::text from public.referral_reward_ledger r join public.referral_daily_settlements s on s.id=r.settlement_id
      where r.event_type='REFERRAL_COMMISSION' and s.status='complete' and s.processed_at>=v_since)
  ) into v_referrals;

  select jsonb_build_object(
    'pendingDeposits',(select count(*)::text from public.payment_intents where status in ('pending','verified_awaiting_approval','manual_review') and expires_at>v_now),
    'manualReviews',(select count(*)::text from public.payment_intents where status='manual_review'),
    'verifiedDeposits',(select count(*)::text from public.payment_intents where status='approved'),
    'approvedPaymentAmountBaseUnits',(select coalesce(sum(amount_usdc_base_units),0)::text from public.payment_intents where status='approved' and coalesce(reviewed_at,created_at)>=v_since)
  ) into v_payments;
  select jsonb_build_object(
    'pending',(select count(*)::text from public.withdrawals where status='pending_review'),
    'processing',(select count(*)::text from public.withdrawals where status in ('approved','payout_preparing','payout_submitted','confirming','reconciliation_required')),
    'failedOrBlocked',(select count(*)::text from public.withdrawals where status in ('failed_review_required','rejected_refund_pending')),
    'finalized',(select count(*)::text from public.withdrawals where status='completed' and completed_at is not null and verified_payout_signature is not null),
    'grossDiamondsFinalized',(select coalesce(sum(requested_diamonds),0)::text from public.withdrawals where status='completed' and completed_at is not null and verified_payout_signature is not null),
    'netUsdcFinalizedBaseUnits',(select coalesce(sum(net_usdc_base_units),0)::text from public.withdrawals where status='completed' and completed_at is not null and verified_payout_signature is not null),
    'reservedDiamonds',(select coalesce(sum(reserved_diamonds),0)::text from public.diamond_wallets)
  ) into v_withdrawals;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',w.id,'username',public.mask_public_username(coalesce(p.username,'user')),
    'diamonds',w.requested_diamonds::text,'netUsdcBaseUnits',w.net_usdc_base_units::text,
    'signatureSuffix',right(w.verified_payout_signature,8),'network',w.network_snapshot,
    'completedAt',w.completed_at,'status','verified_finalized'
  ) order by w.completed_at desc),'[]'::jsonb) into v_payouts
  from (select * from public.withdrawals where status='completed' and completed_at is not null
    and verified_payout_signature is not null order by completed_at desc limit 8) w
  left join public.profiles p on p.user_id=w.user_id;

  select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at desc),'[]'::jsonb) into v_audit from (
    select 'admin'::text kind,actor_user_id,actor_role,action_type action,target_type,target_id,reason,outcome,created_at
      from public.admin_audit_logs where created_at>=v_since
    union all
    select 'withdrawal'::text kind,actor_user_id,null::text actor_role,action,null::text target_type,withdrawal_id::text target_id,reason,new_status outcome,created_at
      from public.withdrawal_admin_audit where created_at>=v_since
    union all
    select 'payment'::text kind,actor_user_id,null::text actor_role,action,null::text target_type,left(payment_signature,6)||'…'||right(payment_signature,6) target_id,reason,null::text outcome,created_at
      from public.payment_review_audit where created_at>=v_since
  ) a order by a.created_at desc limit 20;

  select coalesce(jsonb_agg(to_jsonb(p) order by p.plan_id),'[]'::jsonb) into v_policies from (
    select distinct on (plan_id) plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap,effective_at
    from public.membership_reward_policy_eligible_versions
    where effective_at<=v_now order by plan_id,effective_at desc,id desc
  ) p;
  select to_jsonb(s) into v_withdrawal_settings from public.withdrawal_settings s where id=1;
  select setting_value into v_maintenance from public.admin_platform_settings where setting_key='maintenance';
  select to_jsonb(c) into v_prediction from public.prediction_config c where id=1;
  select jsonb_build_object('id',id,'isOpen',is_open,'rewardDiamonds',reward_diamonds,'updatedAt',updated_at)
    into v_x_task from public.social_tasks where id='x_follow_promote';
  select jsonb_build_object('equity',coalesce(sum(equity),0)::text,'exposure',coalesce(sum(exposure),0)::text,
    'pending',coalesce(sum(pending),0)::text) into v_staking from game_private.stake_pools where id='general';
  select jsonb_build_object('equity',coalesce(sum(equity),0)::text,'exposure',coalesce(sum(exposure),0)::text,
    'pending',coalesce(sum(pending),0)::text) into v_spin_staking from game_private.stake_pools where id='diamond_spin';
  select jsonb_build_object('equity',equity::text,'exposure',exposure::text,'claimable',claimable::text,'withdrawals',withdrawals::text)
    into v_flip_pool from public.diamond_flip_pool where id=1;

  return jsonb_build_object(
    'asOf',v_now,'windowSince',v_since,'summary',v_summary,'diamondTotals',v_diamonds,
    'wallets',jsonb_build_object('availableDiamonds',v_available::text,'reservedDiamonds',v_reserved::text,
      'estimatedWalletLiabilityCents',round((v_available+v_reserved)*100/v_rate)::numeric(38,0)::text,'diamondsPerUsdc',v_rate::text),
    'subscriptions',v_subscriptions,'trends',v_trends,'referrals',v_referrals,'payments',v_payments,
    'withdrawals',v_withdrawals,'verifiedPayouts',v_payouts,'audit',v_audit,
    'liveSettings',jsonb_build_object('rewardPolicies',coalesce(v_policies,'[]'::jsonb),
      'withdrawals',v_withdrawal_settings,'maintenance',v_maintenance,'predictNumber',v_prediction,'xTask',v_x_task),
    'liquidity',jsonb_build_object('universalStake',v_staking,'diamondSpinStake',v_spin_staking,'diamondFlipPool',v_flip_pool),
    'gemini',jsonb_build_object('available',false,'requests',null,'tokens',null,'cost',null,
      'reason','The repository has no durable Gemini request, token-usage, or billing table; cost is unavailable.'),
    'limitations',jsonb_build_array('Wallet liability estimate includes only available and reserved user Diamonds; stake and game-pool exposure are reported separately.','Gemini request, token, and billing totals are unavailable because no durable source exists.','Failed operational job counts are unavailable because no durable job-run history source exists.')
  );
end $$;

create or replace view public.admin_operations_audit_events with (security_invoker=true) as
  select id, 'admin'::text source, actor_user_id, actor_role, action_type,
    target_type, target_id, reason, outcome, created_at
    from public.admin_audit_logs
  union all
  select id, 'withdrawal'::text source, actor_user_id, null::text actor_role,
    action, 'withdrawal'::text target_type, withdrawal_id::text target_id,
    reason, new_status outcome, created_at
    from public.withdrawal_admin_audit
  union all
  select id, 'payment'::text source, actor_user_id, null::text actor_role,
    action, 'payment'::text target_type, payment_signature target_id,
    reason, action outcome, created_at
    from public.payment_review_audit;
revoke all on public.admin_operations_audit_events from public, anon, authenticated;
grant select on public.admin_operations_audit_events to service_role;

revoke all on function public.admin_operations_snapshot(timestamptz) from public, anon, authenticated;
grant execute on function public.admin_operations_snapshot(timestamptz) to service_role;

create or replace function public.admin_operations_users(
  p_query text default '', p_tier text default 'all', p_status text default 'all',
  p_since timestamptz default null, p_until timestamptz default null,
  p_limit integer default 50, p_offset integer default 0
) returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, auth as $$
declare v_rows jsonb; v_total bigint; v_query text:=left(btrim(coalesce(p_query,'')),100);
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_tier not in ('all','free','starter','basic','pro','business','elite') then raise exception 'Invalid tier'; end if;
  if p_status not in ('all','active','suspended','blocked') then raise exception 'Invalid status'; end if;
  p_limit:=greatest(1,least(coalesce(p_limit,50),100)); p_offset:=greatest(0,least(coalesce(p_offset,0),1000000));
  with latest_enforcement as (
    select distinct on (target_user_id) target_user_id,action,expires_at
      from public.account_enforcement_events order by target_user_id,created_at desc,id desc
  ), user_rows as (
    select u.id,u.email,u.created_at,u.last_sign_in_at,p.username,
      coalesce(e.action,'active') action,e.expires_at,
      coalesce((select string_agg(distinct s.plan_id,', ' order by s.plan_id)
        from public.user_subscriptions s where s.user_id=u.id and s.status='active'
          and s.activated_at<=now() and s.expires_at>now()),'free') tier
    from auth.users u left join public.profiles p on p.user_id=u.id
      left join latest_enforcement e on e.target_user_id=u.id
    where not exists(select 1 from public.admin_staff_roles r where r.user_id=u.id)
  ), filtered as (
    select * from user_rows u where
      (v_query='' or u.email ilike '%'||v_query||'%' or u.username ilike '%'||v_query||'%' or u.id::text=v_query)
      and (p_tier='all' or (p_tier='free' and u.tier='free') or (p_tier<>'free' and p_tier=any(string_to_array(u.tier,', '))))
      and (p_status='all' or (p_status='active' and (u.action<>'block' and not (u.action='suspend' and u.expires_at>now())))
        or (p_status='suspended' and u.action='suspend' and u.expires_at>now()) or (p_status='blocked' and u.action='block'))
      and (p_since is null or u.created_at>=p_since) and (p_until is null or u.created_at<p_until)
  ) select count(*) into v_total from filtered;
  with latest_enforcement as (
    select distinct on (target_user_id) target_user_id,action,expires_at
      from public.account_enforcement_events order by target_user_id,created_at desc,id desc
  ), user_rows as (
    select u.id,u.email,u.created_at,u.last_sign_in_at,p.username,
      coalesce(e.action,'active') action,e.expires_at,
      coalesce((select string_agg(distinct s.plan_id,', ' order by s.plan_id)
        from public.user_subscriptions s where s.user_id=u.id and s.status='active'
          and s.activated_at<=now() and s.expires_at>now()),'free') tier
    from auth.users u left join public.profiles p on p.user_id=u.id
      left join latest_enforcement e on e.target_user_id=u.id
    where not exists(select 1 from public.admin_staff_roles r where r.user_id=u.id)
  ), filtered as (
    select * from user_rows u where
      (v_query='' or u.email ilike '%'||v_query||'%' or u.username ilike '%'||v_query||'%' or u.id::text=v_query)
      and (p_tier='all' or (p_tier='free' and u.tier='free') or (p_tier<>'free' and p_tier=any(string_to_array(u.tier,', '))))
      and (p_status='all' or (p_status='active' and (u.action<>'block' and not (u.action='suspend' and u.expires_at>now())))
        or (p_status='suspended' and u.action='suspend' and u.expires_at>now()) or (p_status='blocked' and u.action='block'))
      and (p_since is null or u.created_at>=p_since) and (p_until is null or u.created_at<p_until)
  ) select coalesce(jsonb_agg(jsonb_build_object('id',id,'username',coalesce(username,'No username'),
      'emailMasked',case when email is null then null else left(email,1)||'••••@'||split_part(email,'@',2) end,
      'tier',tier,'status',case when action='block' then 'blocked' when action='suspend' and expires_at>now() then 'suspended' else 'active' end,
      'createdAt',created_at,'lastSignInAt',last_sign_in_at) order by created_at desc,id desc),'[]'::jsonb)
    into v_rows from (select * from filtered order by created_at desc,id desc limit p_limit offset p_offset) page;
  return jsonb_build_object('items',v_rows,'total',v_total::text,'pageSize',p_limit,'offset',p_offset,'hasMore',p_offset+p_limit<v_total);
end $$;
revoke all on function public.admin_operations_users(text,text,text,timestamptz,timestamptz,integer,integer) from public, anon, authenticated;
grant execute on function public.admin_operations_users(text,text,text,timestamptz,timestamptz,integer,integer) to service_role;

commit;
