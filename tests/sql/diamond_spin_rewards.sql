begin;
set local request.jwt.claims='{"role":"service_role"}';

select public.admin_schedule_initial_reward_policy_activation(
  '33333333-3333-4333-8333-333333333333',
  ((clock_timestamp() at time zone 'UTC')::date+3)::timestamp at time zone 'UTC','Activate fixture chat policy');
alter table public.subscription_reward_policy_activation disable trigger reward_policy_activation_immutable;
update public.subscription_reward_policy_activation set effective_at=((clock_timestamp() at time zone 'UTC')::date-10)::timestamp at time zone 'UTC';
alter table public.subscription_reward_policy_activation enable trigger reward_policy_activation_immutable;
alter table public.membership_reward_policy_versions disable trigger membership_reward_policy_immutable;
update public.membership_reward_policy_versions set effective_at=((clock_timestamp() at time zone 'UTC')::date-10)::timestamp at time zone 'UTC'
  where effective_at<>public.subscription_reward_activation_sentinel();
alter table public.membership_reward_policy_versions enable trigger membership_reward_policy_immutable;

create or replace function game_private.diamond_spin_grid(p_version integer)
returns smallint[] language sql volatile strict as $$
  select string_to_array(current_setting('test.spin_grid'),',')::smallint[]
$$;

do $$
declare
  provider uuid := '11111111-1111-4111-8111-111111111111';
  trader uuid := '22222222-2222-4222-8222-222222222222';
  administrator uuid := '33333333-3333-4333-8333-333333333333';
  guest uuid;
  req uuid;
  token uuid;
  promo uuid;
  batch uuid := gen_random_uuid();
  result jsonb;
  gold_id uuid;
  starter uuid;
  previous_expiry timestamptz;
  expected integer;
  eligible date := (clock_timestamp() at time zone 'UTC')::date;
  wallet_burn_before bigint;
  paid_before jsonb;
  paid_after jsonb;
begin
  perform public.stake_manage(provider,gen_random_uuid(),'diamond_spin','deposit',true,3000,false);
  perform public.diamond_spin_admin(administrator,gen_random_uuid(),'settings',
    '{"state":"active","revision":"1","reason":"Fixture launch"}');
  perform public.diamond_spin_accept_terms(trader);
  insert into public.profiles(user_id,username) values(trader,'verified_player');
  assert jsonb_array_length(public.diamond_spin_admin_search(administrator,'verified_player'))=1;
  assert jsonb_array_length(public.diamond_spin_admin_search(administrator,'trader@example'))=1;
  begin
    perform public.diamond_spin_admin(trader);
    raise exception 'Expected RBAC rejection';
  exception when raise_exception then assert SQLERRM='Super administrator required',SQLERRM;
  end;

  result := public.diamond_spin_admin(administrator,batch,'grant',
    jsonb_build_object('users',jsonb_build_array(trader,provider),'denomination','10','spins','2'));
  assert result->>'granted'='4';
  perform public.diamond_spin_admin(administrator,batch,'grant',
    jsonb_build_object('users',jsonb_build_array(trader,provider),'denomination','10','spins','2'));
  assert (select count(*)=4 from game_private.diamond_spin_entitlements where source_id=batch);
  begin
    perform public.diamond_spin_admin(administrator,gen_random_uuid(),'grant',
      jsonb_build_object('users',jsonb_build_array(trader,trader),'denomination','10','spins','2'));
    raise exception 'Expected duplicate grant rejection';
  exception when raise_exception then assert SQLERRM='Duplicate grant recipients',SQLERRM;
  end;

  promo := (public.diamond_spin_admin(administrator,gen_random_uuid(),'promotion',
    jsonb_build_object('title','First ten','description','One per verified user','capacity',10,'spins',1,
      'denomination','50','startsAt',clock_timestamp()-interval '1 hour','endsAt',clock_timestamp()+interval '1 hour'))->>'id')::uuid;
  insert into fraud_private.network_groups values(repeat('e',64),clock_timestamp()-interval '1 minute',168);
  insert into fraud_private.network_observations values(repeat('e',64),trader,clock_timestamp());
  assert (public.diamond_spin_claim_promotion(trader,promo,true)->>'ok')::boolean;
  assert (public.diamond_spin_claim_promotion(trader,promo,true)->>'ok')::boolean;
  for position in 1..11 loop
    guest:=gen_random_uuid();
    insert into auth.users(id,email,email_confirmed_at) values(guest,guest::text||'@example.test',now());
    if position=1 then
      insert into fraud_private.network_observations values(repeat('e',64),guest,clock_timestamp());
    end if;
    result:=public.diamond_spin_claim_promotion(guest,promo,true);
    assert (result->>'ok')::boolean=(position<=9);
  end loop;
  assert (select claimed=10 from game_private.diamond_spin_promotions where id=promo);
  assert (select count(*)=10 from game_private.diamond_spin_entitlements where source_id=promo);
  assert (select count(*)=13 from game_private.diamond_spin_promotion_events where promotion_id=promo);
  assert (select count(*)=1 from game_private.diamond_spin_promotion_events where promotion_id=promo and outcome='shared network observed');
  perform public.diamond_spin_admin(administrator,gen_random_uuid(),'toggle',jsonb_build_object('id',promo,'enabled',false));
  assert public.diamond_spin_claim_promotion(provider,promo,true)->>'message'='Promotion unavailable';
  update game_private.diamond_spin_promotions set enabled=true,starts_at=now()-interval '3 hours',ends_at=now()-interval '2 hours' where id=promo;
  assert public.diamond_spin_claim_promotion(provider,promo,true)->>'message'='Promotion unavailable';
  assert jsonb_array_length(public.diamond_spin_promotions(trader))=0;

  perform set_config('test.spin_grid','1,1,1,2,3,5,2,4,5,3,3,3,3,3,3',true);
  select burned_diamonds into wallet_burn_before from public.diamond_wallets where user_id=trader;
  expected := 1;
  for token in select id from game_private.diamond_spin_entitlements where source_id=batch and user_id=trader order by ordinal loop
    req := gen_random_uuid();
    result := public.diamond_spin_play(trader,req,null,token,true);
    assert result->>'gross'='15' and (result->>'fee')::integer=expected and (result->>'credit')::integer=15-expected;
    assert result=public.diamond_spin_play(trader,req,null,token,true);
    update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '2 seconds' where request_id=req;
    expected := expected+1;
  end loop;
  assert (select burned_diamonds=wallet_burn_before+3 from public.diamond_wallets where user_id=trader);
  assert (select sum(chats)=10 from game_private.diamond_spin_crown_rewards where user_id=trader);
  -- Simulate the previous day and leave one current grant for the quota exercise.
  update game_private.diamond_spin_crown_rewards set utc_day=eligible-1
    where spin_id=(select spin_id from game_private.diamond_spin_crown_rewards where user_id=trader limit 1);
  assert (public.get_authoritative_chat_entitlements(trader)->>'remainingCrownBonusChats')::integer=5;
  expected := (public.get_authoritative_chat_entitlements(trader)->>'remainingRewardSlots')::integer;
  assert expected>5;
  for position in 1..expected loop
    req:=gen_random_uuid();
    perform public.reserve_eligible_chat_request(trader,req,eligible);
    assert public.complete_eligible_chat_reward(trader,req,clock_timestamp())>0;
  end loop;
  assert (select count(*)=5 from game_private.diamond_spin_crown_usage where user_id=trader and utc_day=eligible);
  assert (public.get_authoritative_chat_entitlements(trader)->>'remainingCrownBonusChats')::integer=0;
  begin
    perform public.reserve_eligible_chat_request(trader,gen_random_uuid(),eligible);
    raise exception 'Expected exhausted quotas';
  exception when raise_exception then assert SQLERRM='Reward capacity exhausted',SQLERRM;
  end;

  insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at,
      price_usdc_cents,daily_chat_limit_snapshot,diamonds_per_chat_snapshot,monthly_diamond_cap_snapshot)
    select trader,id,'active',now()-interval '1 day',now()+interval '29 days',
      price_usdc*100,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap
    from public.membership_plans where id in ('basic','pro','business');
  select jsonb_agg(to_jsonb(s) order by s.id) into paid_before from public.user_subscriptions s where user_id=trader;
  perform set_config('test.spin_grid','5,5,5,5,5,1,2,3,4,5,3,4,5,1,2',true);
  result := public.diamond_spin_play(trader,gen_random_uuid(),10,null,true);
  gold_id := (result->>'id')::uuid;
  assert result->'gold'->>'state'='pending';
  assert (select count(*)=3 from public.user_subscriptions where user_id=trader and status='active');
  assert public.diamond_spin_redeem_gold(trader,gold_id)->>'state'='pending';
  select jsonb_agg(to_jsonb(s) order by s.id) into paid_after from public.user_subscriptions s where user_id=trader;
  assert paid_before=paid_after;
  update public.user_subscriptions set status='expired' where user_id=trader and plan_id='basic';
  assert public.diamond_spin_redeem_gold(trader,gold_id)->>'state'='active';
  select id,expires_at into starter,previous_expiry
    from public.user_subscriptions where user_id=trader and plan_id='starter' and status='active';
  assert public.diamond_spin_redeem_gold(trader,gold_id)->>'state'='active';
  assert (select expires_at=previous_expiry from public.user_subscriptions where id=starter);
  update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '2 seconds' where id=gold_id;
  result := public.diamond_spin_play(trader,gen_random_uuid(),10,null,true);
  assert result->'gold'->>'state'='active';
  assert (select count(*)=1 from public.user_subscriptions where user_id=trader and plan_id='starter');
  assert (select expires_at>=previous_expiry and expires_at=activated_at+interval '720 hours' from public.user_subscriptions where id=starter);
  assert (select previous_subscription->>'id'=starter::text from game_private.diamond_spin_gold_rewards
    where spin_id=(result->>'id')::uuid and subscription_id=starter);
  assert (public.diamond_spin_admin(administrator)->'stats'->>'burned')::integer=5;
end
$$;
rollback;
