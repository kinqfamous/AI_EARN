set request.jwt.claims='{"role":"service_role"}';

create function pg_temp.complete_test_withdrawal(p_withdrawal_id uuid,p_actor_id uuid)
returns text language plpgsql as $$
declare v_attempt uuid; v_result text;
begin
  perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',p_actor_id)::text,true);
  select public.review_withdrawal(p_withdrawal_id,true,'Disposable policy lifecycle test') into v_result;
  if v_result<>'approved' then raise exception 'Unexpected review result: %',v_result; end if;

  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  v_attempt:=public.prepare_withdrawal_payout(p_withdrawal_id);
  perform public.record_signed_withdrawal_payout(v_attempt,'test-signature-'||p_withdrawal_id::text,decode('01','hex'),100);
  perform public.record_withdrawal_payout_outcome(v_attempt,'verified_finalized','{"fixture":"isolated PostgreSQL lifecycle"}'::jsonb);
  v_result:=public.finalize_verified_withdrawal(p_withdrawal_id,v_attempt);
  if v_result<>'completed' then raise exception 'Unexpected payout completion result: %',v_result; end if;
  return v_result;
end $$;

create temporary table pg_temp.policy_test_fixtures(name text primary key,id uuid not null);

do $setup$
declare
  v_actor uuid;
  v_non_admin uuid:=gen_random_uuid();
  v_pre_activation_user uuid:=gen_random_uuid();
  v_no_history_user uuid:=gen_random_uuid();
  v_pending_upgrade_user uuid:=gen_random_uuid();
  v_paid_user uuid:=gen_random_uuid();
  v_spin_user uuid:=gen_random_uuid();
  v_gift_user uuid:=gen_random_uuid();
  v_revoked_gift_user uuid:=gen_random_uuid();
  v_failed_user uuid:=gen_random_uuid();
  v_stack_user uuid:=gen_random_uuid();
  v_cross_cycle_user uuid:=gen_random_uuid();
  v_key uuid;
  v_operation_id uuid;
  v_activation jsonb;
  v_activation_repeat jsonb;
  v_pre_withdrawal uuid;
  v_policy_effective timestamptz;
begin
  select user_id into v_actor from public.admin_staff_roles where role='super_admin' order by assigned_at limit 1;
  if v_actor is null then
    v_actor:=gen_random_uuid();
    insert into auth.users(id) values(v_actor);
    insert into public.admin_staff_roles(user_id,role) values(v_actor,'super_admin');
  end if;
  insert into auth.users(id) values
    (v_non_admin),(v_pre_activation_user),(v_no_history_user),(v_pending_upgrade_user),(v_paid_user),(v_spin_user),
    (v_gift_user),(v_revoked_gift_user),(v_failed_user),(v_stack_user),(v_cross_cycle_user);
  insert into public.withdrawal_admins(user_id,can_review,can_refund,can_configure)
    values(v_actor,true,true,true)
    on conflict(user_id) do update set can_review=true,can_refund=true,can_configure=true;
  insert into public.diamond_wallets(user_id,available_diamonds) values
    (v_pre_activation_user,1000),(v_no_history_user,1000),(v_pending_upgrade_user,1000),(v_paid_user,3000),(v_spin_user,3000),
    (v_gift_user,3000),(v_revoked_gift_user,1000),(v_failed_user,1000),(v_stack_user,1000),
    (v_cross_cycle_user,1000);
  update public.withdrawal_settings set withdrawals_enabled=true,payout_execution_enabled=true where id=1;

  perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',v_actor)::text,true);
  begin
    perform public.configure_free_chat_reward_policy(v_actor,true,'Unauthorized activation check',gen_random_uuid());
    raise exception 'Unauthorized policy activation unexpectedly succeeded';
  exception when others then
    if sqlerrm<>'Service role required' then raise; end if;
  end;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);

  v_key:=gen_random_uuid();
  v_pre_withdrawal:=public.submit_withdrawal(v_pre_activation_user,'11111111111111111111111111111111',
    '22222222222222222222222222222222',100,v_key);
  if (select chat_reward_policy_version_snapshot from public.withdrawals where id=v_pre_withdrawal) is not null then
    raise exception 'A pre-activation submission captured the policy version';
  end if;

  v_operation_id:=gen_random_uuid();
  v_activation:=public.configure_free_chat_reward_policy(v_actor,true,'Disposable policy lifecycle tests',v_operation_id);
  v_activation_repeat:=public.configure_free_chat_reward_policy(v_actor,true,'Disposable policy lifecycle tests',v_operation_id);
  if coalesce((v_activation->>'enabled')::boolean,false) is not true
     or coalesce((v_activation->>'duplicate')::boolean,true)
     or coalesce((v_activation_repeat->>'duplicate')::boolean,false) is not true
     or (select count(*) from public.free_chat_reward_policy_audit where operation_id=v_operation_id)<>1
     or (v_activation->>'actorUserId')::uuid<>v_actor
     or (v_activation->>'effectiveAt')::timestamptz is distinct from
        (select effective_at from public.free_chat_reward_policy_control where singleton) then
    raise exception 'Activation result, server timestamp, actor or idempotent audit result is inconsistent';
  end if;
  v_policy_effective:=(v_activation->>'effectiveAt')::timestamptz;
  if v_policy_effective is null or v_policy_effective<=
     (select submitted_at from public.withdrawals where id=v_pre_withdrawal) then
    raise exception 'The activation boundary must come from the database after the pre-activation request';
  end if;

  insert into pg_temp.policy_test_fixtures(name,id) values
    ('actor',v_actor),('non_admin',v_non_admin),('pre_activation_user',v_pre_activation_user),
    ('no_history_user',v_no_history_user),('pending_upgrade_user',v_pending_upgrade_user),
    ('paid_user',v_paid_user),('spin_user',v_spin_user),
    ('gift_user',v_gift_user),('revoked_gift_user',v_revoked_gift_user),('failed_user',v_failed_user),
    ('stack_user',v_stack_user),('cross_cycle_user',v_cross_cycle_user),('pre_withdrawal',v_pre_withdrawal);
  raise notice 'PASS: test users, pre-activation withdrawal, and future policy activation prepared';
end
$setup$;

do $test$
declare
  v_actor uuid;
  v_non_admin uuid;
  v_pre_activation_user uuid;
  v_no_history_user uuid;
  v_pending_upgrade_user uuid;
  v_paid_user uuid;
  v_spin_user uuid;
  v_gift_user uuid;
  v_revoked_gift_user uuid;
  v_failed_user uuid;
  v_stack_user uuid;
  v_cross_cycle_user uuid;
  v_pre_withdrawal uuid;
  v_withdrawal uuid;
  v_nonfree_pending uuid;
  v_chat_request uuid;
  v_intent public.payment_intents%rowtype;
  v_paid_subscription uuid;
  v_spin_id uuid:=gen_random_uuid();
  v_spin_subscription uuid;
  v_gift_key uuid:=gen_random_uuid();
  v_gift jsonb;
  v_gift_repeat jsonb;
  v_gift_id uuid;
  v_gift_subscription uuid;
  v_revoked_gift jsonb;
  v_cycle uuid;
  v_started timestamptz;
  v_operation_id uuid;
  v_policy_action jsonb;
  v_event_count integer;
  v_audit_count integer;
  v_plan text;
  v_duration integer;
  v_json jsonb;
begin
  select id into strict v_actor from pg_temp.policy_test_fixtures where name='actor';
  select id into strict v_non_admin from pg_temp.policy_test_fixtures where name='non_admin';
  select id into strict v_pre_activation_user from pg_temp.policy_test_fixtures where name='pre_activation_user';
  select id into strict v_no_history_user from pg_temp.policy_test_fixtures where name='no_history_user';
  select id into strict v_pending_upgrade_user from pg_temp.policy_test_fixtures where name='pending_upgrade_user';
  select id into strict v_paid_user from pg_temp.policy_test_fixtures where name='paid_user';
  select id into strict v_spin_user from pg_temp.policy_test_fixtures where name='spin_user';
  select id into strict v_gift_user from pg_temp.policy_test_fixtures where name='gift_user';
  select id into strict v_revoked_gift_user from pg_temp.policy_test_fixtures where name='revoked_gift_user';
  select id into strict v_failed_user from pg_temp.policy_test_fixtures where name='failed_user';
  select id into strict v_stack_user from pg_temp.policy_test_fixtures where name='stack_user';
  select id into strict v_cross_cycle_user from pg_temp.policy_test_fixtures where name='cross_cycle_user';
  select id into strict v_pre_withdrawal from pg_temp.policy_test_fixtures where name='pre_withdrawal';

  if public.free_chat_reward_is_restricted(v_no_history_user,clock_timestamp()) then
    raise exception 'A Free user without historical successful withdrawals was restricted';
  end if;
  v_json:=public.get_authoritative_chat_entitlements(v_no_history_user);
  if coalesce((v_json->>'combinedChatLimit')::integer,0)<1 then
    raise exception 'A restricted chat policy changed normal Free chat access';
  end if;

  perform pg_temp.complete_test_withdrawal(v_pre_withdrawal,v_actor);
  if exists(select 1 from public.free_chat_reward_withdrawal_events where withdrawal_id=v_pre_withdrawal) then
    raise exception 'A pre-activation pending withdrawal was reclassified after completion';
  end if;

  -- A post-activation Free request creates one event only through the real
  -- review, signed-payout, verifier-outcome, and finalization lifecycle.
  v_withdrawal:=public.submit_withdrawal(v_no_history_user,'11111111111111111111111111111111',
    '22222222222222222222222222222222',100,gen_random_uuid());
  if not coalesce((select (chat_reward_membership_snapshot->>'freeTier')::boolean
      from public.withdrawals where id=v_withdrawal),false) then
    raise exception 'The Free membership snapshot was not captured at request time';
  end if;
  perform pg_temp.complete_test_withdrawal(v_withdrawal,v_actor);
  perform public.finalize_verified_withdrawal(v_withdrawal,
    (select id from public.withdrawal_payout_attempts where withdrawal_id=v_withdrawal));
  if (select count(*) from public.free_chat_reward_withdrawal_events
      where withdrawal_id=v_withdrawal and event_type='qualifying_withdrawal')<>1 then
    raise exception 'Successful payout did not produce exactly one qualifying event';
  end if;
  if (select count(*) from public.withdrawal_wallet_ledger
      where withdrawal_id=v_withdrawal and event_type='withdrawal_burn')<>1 then
    raise exception 'Duplicate payout finalization changed the withdrawal burn ledger';
  end if;
  if not public.free_chat_reward_is_restricted(v_no_history_user,clock_timestamp()) then
    raise exception 'Qualifying successful Free withdrawal did not activate the restriction';
  end if;

  -- Membership acquired while a Free withdrawal is pending does not rewrite
  -- its request-time snapshot or suppress the policy event on finalization.
  v_withdrawal:=public.submit_withdrawal(v_pending_upgrade_user,'11111111111111111111111111111111',
    '22222222222222222222222222222222',100,gen_random_uuid());
  if not coalesce((select (chat_reward_membership_snapshot->>'freeTier')::boolean
      from public.withdrawals where id=v_withdrawal),false) then
    raise exception 'Pending-upgrade withdrawal did not capture its original Free status';
  end if;
  insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at)
    values(v_pending_upgrade_user,'starter','active',now(),now()+interval '30 days');
  perform pg_temp.complete_test_withdrawal(v_withdrawal,v_actor);
  if (select count(*) from public.free_chat_reward_withdrawal_events where withdrawal_id=v_withdrawal)<>1
     or public.free_chat_reward_is_restricted(v_pending_upgrade_user,clock_timestamp()) then
    raise exception 'Pending membership acquisition reclassified the original Free withdrawal or failed to restore eligibility';
  end if;
  v_started:=clock_timestamp()-interval '31 days';
  update public.user_subscriptions set status='expired',activated_at=v_started,
    expires_at=v_started+interval '30 days' where user_id=v_pending_upgrade_user and status='active';
  if not public.free_chat_reward_is_restricted(v_pending_upgrade_user,clock_timestamp()) then
    raise exception 'Restriction did not return after the pending-upgrade membership expired';
  end if;

  v_withdrawal:=public.submit_withdrawal(v_paid_user,'11111111111111111111111111111111',
    '22222222222222222222222222222222',100,gen_random_uuid());
  perform pg_temp.complete_test_withdrawal(v_withdrawal,v_actor);
  v_withdrawal:=public.submit_withdrawal(v_spin_user,'11111111111111111111111111111111',
    '22222222222222222222222222222222',100,gen_random_uuid());
  perform pg_temp.complete_test_withdrawal(v_withdrawal,v_actor);
  v_withdrawal:=public.submit_withdrawal(v_gift_user,'11111111111111111111111111111111',
    '22222222222222222222222222222222',100,gen_random_uuid());
  perform pg_temp.complete_test_withdrawal(v_withdrawal,v_actor);
  if not public.free_chat_reward_is_restricted(v_paid_user,clock_timestamp())
     or not public.free_chat_reward_is_restricted(v_spin_user,clock_timestamp())
     or not public.free_chat_reward_is_restricted(v_gift_user,clock_timestamp()) then
    raise exception 'Free withdrawal histories were not established for all subscription-origin tests';
  end if;

  -- The completed payout remains immutable under the ordinary refund RPC.
  perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',v_actor)::text,true);
  begin
    perform public.approve_withdrawal_refund(v_withdrawal,'Attempted unsupported completed payout reversal');
    raise exception 'Completed payout refund unexpectedly succeeded';
  exception when others then
    if sqlerrm<>'Withdrawal is not eligible for refund' then raise; end if;
  end;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  if exists(select 1 from public.withdrawals where id=v_withdrawal and status<>'completed') then
    raise exception 'Unsupported reversal changed the completed withdrawal';
  end if;
  if exists(select 1 from public.free_chat_reward_withdrawal_events where withdrawal_id=v_withdrawal
      and event_type<>'qualifying_withdrawal') then
    raise exception 'The policy created an unsupported reversal event';
  end if;

  -- A failed/rejected withdrawal follows the real review/refund RPCs and never
  -- produces a qualifying successful-withdrawal event.
  v_withdrawal:=public.submit_withdrawal(v_failed_user,'11111111111111111111111111111111',
    '22222222222222222222222222222222',100,gen_random_uuid());
  perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',v_actor)::text,true);
  perform public.review_withdrawal(v_withdrawal,false,'Disposable rejection test');
  perform public.approve_withdrawal_refund(v_withdrawal,'Disposable rejected payout refund test');
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  if exists(select 1 from public.free_chat_reward_withdrawal_events where withdrawal_id=v_withdrawal) then
    raise exception 'A rejected/refunded withdrawal was classified as successful';
  end if;

  -- A real payment-intent verification activates the purchased origin.
  select * into v_intent from public.create_usdc_payment_intent(v_paid_user,'starter',
    '11111111111111111111111111111111','22222222222222222222222222222222',30,gen_random_uuid());
  if public.record_verified_usdc_payment(repeat('S',90),v_intent.amount_usdc_base_units,
      v_intent.receiving_token_account,101,clock_timestamp())<>'approved' then
    raise exception 'The purchased membership payment fixture did not auto-approve';
  end if;
  select id into strict v_paid_subscription from public.user_subscriptions where source_payment_intent_id=v_intent.id;
  if (select membership_origin from public.user_subscriptions where id=v_paid_subscription)<>'paid_purchase' then
    raise exception 'Purchased membership origin was not preserved';
  end if;
  if public.free_chat_reward_is_restricted(v_paid_user,clock_timestamp()) then
    raise exception 'Active purchased membership did not restore chat reward eligibility';
  end if;
  v_json:=public.get_authoritative_chat_entitlements(v_paid_user);
  if coalesce((v_json->>'chatRewardRestricted')::boolean,true)
     or coalesce((v_json->>'eligibleDiamondsPerChat')::integer,0)<=0 then
    raise exception 'Active purchased membership did not restore chat rewards';
  end if;

  -- A real Diamond Spin Gold grant creates the same active entitlement row.
  insert into game_private.diamond_spin_results(
    id,request_id,user_id,wager,kind,model_version,grid,gross,player_credit,fee,pnl
  ) values(v_spin_id,gen_random_uuid(),v_spin_user,10,'paid',1,
    array[1,2,3,4,5,2,3,4,5,1,3,4,5,1,2]::smallint[],0,0,1,9);
  insert into game_private.diamond_spin_gold_rewards(spin_id,user_id) values(v_spin_id,v_spin_user);
  perform game_private.diamond_spin_grant_gold(v_spin_user,v_spin_id);
  select id into strict v_spin_subscription from public.user_subscriptions
    where user_id=v_spin_user and plan_id='starter' and membership_origin='diamond_spin';
  insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at)
    values(v_spin_user,'basic','active',now(),now()+interval '30 days');
  if (select count(distinct membership_cycle_id) from public.user_subscriptions
      where user_id=v_spin_user and status='active')<>1 then
    raise exception 'Active Spin Starter and Basic memberships did not share a stack';
  end if;
  if public.free_chat_reward_is_restricted(v_spin_user,clock_timestamp()) then
    raise exception 'Active Diamond Spin Starter did not restore chat reward eligibility';
  end if;
  v_json:=public.get_authoritative_chat_entitlements(v_spin_user);
  if coalesce((v_json->>'chatRewardRestricted')::boolean,true)
     or coalesce((v_json->>'eligibleDiamondsPerChat')::integer,0)<=0 then
    raise exception 'Active Spin Starter did not restore chat rewards';
  end if;

  -- Gift issuance is super-admin-only, idempotent, and preserves gift source.
  perform set_config('request.jwt.claims',json_build_object('role','service_role')::text,true);
  begin
    perform public.admin_issue_gifted_subscription(v_non_admin,v_gift_user,'pro','Unauthorized gift test',gen_random_uuid());
    raise exception 'Non-admin gift issuance unexpectedly succeeded';
  exception when others then
    if sqlerrm<>'Super administrator required' then raise; end if;
  end;
  v_gift:=public.admin_issue_gifted_subscription(v_actor,v_gift_user,'pro','Approved policy test gift',v_gift_key);
  v_gift_repeat:=public.admin_issue_gifted_subscription(v_actor,v_gift_user,'pro','Approved policy test gift',v_gift_key);
  if v_gift->>'giftId' is distinct from v_gift_repeat->>'giftId'
     or v_gift->>'subscriptionId' is distinct from v_gift_repeat->>'subscriptionId' then
    raise exception 'Duplicate gift issuance was not idempotent';
  end if;
  v_gift_id:=(v_gift->>'giftId')::uuid;
  v_gift_subscription:=(v_gift->>'subscriptionId')::uuid;
  if public.free_chat_reward_is_restricted(v_gift_user,clock_timestamp()) then
    raise exception 'Active gifted membership did not restore chat reward eligibility';
  end if;
  insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at)
    values(v_gift_user,'starter','active',now(),now()+interval '30 days');
  if (select count(distinct membership_cycle_id) from public.user_subscriptions
      where user_id=v_gift_user and status='active')<>1 then
    raise exception 'Active gifted and Starter memberships did not share a stack';
  end if;
  v_json:=public.get_authoritative_chat_entitlements(v_gift_user);
  if coalesce((v_json->>'chatRewardRestricted')::boolean,true)
     or coalesce((v_json->>'eligibleDiamondsPerChat')::integer,0)<=0 then
    raise exception 'Active gifted membership did not restore chat rewards';
  end if;
  if (select membership_origin from public.user_subscriptions where id=v_gift_subscription)<>'gifted'
     or (select source_gift_id from public.user_subscriptions where id=v_gift_subscription)<>v_gift_id then
    raise exception 'Gift origin or source provenance was not preserved';
  end if;
  if not exists(select 1 from public.membership_entitlement_events
      where source_kind='gift' and source_reference=v_gift_id and event_type='subscription_activated'
        and entitlement_state#>>'{gift,issuerUserId}'=v_actor::text
        and entitlement_state#>>'{gift,recipientUserId}'=v_gift_user::text) then
    raise exception 'Gift activation audit does not retain issuer and recipient';
  end if;

  -- Withdrawal snapshots are server-owned and treat all three origins equally.
  v_withdrawal:=public.submit_withdrawal(v_paid_user,'11111111111111111111111111111111',
    '22222222222222222222222222222222',100,gen_random_uuid());
  if coalesce((select (chat_reward_membership_snapshot->>'freeTier')::boolean from public.withdrawals where id=v_withdrawal),true)
     or not exists(select 1 from public.withdrawals w,
       jsonb_array_elements(w.chat_reward_membership_snapshot->'activeMemberships') as membership(value)
       where w.id=v_withdrawal and membership.value->>'origin'='paid_purchase') then
    raise exception 'Purchased membership did not prevent Free-tier withdrawal classification';
  end if;
  v_nonfree_pending:=v_withdrawal;
  v_withdrawal:=public.submit_withdrawal(v_spin_user,'11111111111111111111111111111111',
    '22222222222222222222222222222222',100,gen_random_uuid());
  if coalesce((select (chat_reward_membership_snapshot->>'freeTier')::boolean from public.withdrawals where id=v_withdrawal),true)
     or not exists(select 1 from public.withdrawals w,
       jsonb_array_elements(w.chat_reward_membership_snapshot->'activeMemberships') as membership(value)
       where w.id=v_withdrawal and membership.value->>'origin'='diamond_spin') then
    raise exception 'Spin Starter did not prevent Free-tier withdrawal classification';
  end if;
  v_withdrawal:=public.submit_withdrawal(v_gift_user,'11111111111111111111111111111111',
    '22222222222222222222222222222222',100,gen_random_uuid());
  if coalesce((select (chat_reward_membership_snapshot->>'freeTier')::boolean from public.withdrawals where id=v_withdrawal),true)
     or not exists(select 1 from public.withdrawals w,
       jsonb_array_elements(w.chat_reward_membership_snapshot->'activeMemberships') as membership(value)
       where w.id=v_withdrawal and membership.value->>'origin'='gifted') then
    raise exception 'Gifted membership did not prevent Free-tier withdrawal classification';
  end if;

  -- Active paid, Spin, and gifted origins all expire into a grant from the
  -- highest tier in their stack. No complimentary period overlaps a live plan.
  v_started:=clock_timestamp()-interval '31 days';
  update public.user_subscriptions set status='expired',activated_at=v_started,
    expires_at=v_started+interval '30 days' where user_id=v_paid_user and status='active';
  update public.user_subscriptions set status='expired',activated_at=v_started,
    expires_at=v_started+interval '30 days' where user_id=v_spin_user and status='active';
  update public.user_subscriptions set status='expired',activated_at=v_started,
    expires_at=v_started+interval '30 days' where user_id=v_gift_user and status='active';
  perform pg_temp.complete_test_withdrawal(v_nonfree_pending,v_actor);
  if exists(select 1 from public.free_chat_reward_withdrawal_events where withdrawal_id=v_nonfree_pending) then
    raise exception 'An active membership at request time was reclassified after expiring while payout was pending';
  end if;
  for v_json in select to_jsonb(c) from public.complimentary_free_plan_entitlements c
      where c.user_id in (v_paid_user,v_spin_user,v_gift_user)
  loop
    v_plan:=v_json->>'qualifying_plan_id';
    v_duration:=(v_json->>'duration_days')::integer;
    if v_plan is null or v_duration<>(case v_plan when 'starter' then 30 when 'basic' then 60
       when 'pro' then 90 when 'business' then 120 when 'elite' then 150 else -1 end) then
      raise exception 'Incorrect complimentary period for subscription stack: % days for %',v_duration,v_plan;
    end if;
  end loop;
  if (select count(*) from public.complimentary_free_plan_entitlements
      where user_id in (v_paid_user,v_spin_user,v_gift_user))<>3 then
    raise exception 'Purchased, Spin, and gifted memberships did not each receive one complimentary period';
  end if;
  if not public.free_chat_reward_is_restricted(v_paid_user,clock_timestamp())
     or not public.free_chat_reward_is_restricted(v_spin_user,clock_timestamp())
     or not public.free_chat_reward_is_restricted(v_gift_user,clock_timestamp()) then
    raise exception 'Historical Free withdrawal restriction did not return after memberships expired';
  end if;
  begin
    update public.user_subscriptions set status='active' where id=v_gift_subscription;
    raise exception 'Expired gifted subscription unexpectedly reactivated';
  exception when others then
    if sqlerrm<>'Expired or revoked gift subscriptions cannot be reactivated' then raise; end if;
  end;

  -- A revoked gift is cancelled, auditable, and cannot restore entitlement.
  v_revoked_gift:=public.admin_issue_gifted_subscription(v_actor,v_revoked_gift_user,
    'basic','Approved revoke fixture',gen_random_uuid());
  perform public.admin_revoke_gifted_subscription(v_actor,(v_revoked_gift->>'giftId')::uuid,'Approved gift revocation');
  if (select status from public.user_subscriptions where id=(v_revoked_gift->>'subscriptionId')::uuid)<>'cancelled'
     or not exists(select 1 from public.membership_entitlement_events where event_type='gift_revoked'
       and source_reference=(v_revoked_gift->>'giftId')::uuid) then
    raise exception 'Gift revocation was not recorded';
  end if;
  begin
    update public.user_subscriptions set status='active' where id=(v_revoked_gift->>'subscriptionId')::uuid;
    raise exception 'Revoked gifted subscription unexpectedly reactivated';
  exception when others then
    if sqlerrm<>'Expired or revoked gift subscriptions cannot be reactivated' then raise; end if;
  end;

  -- Highest tier wins; another active cycle blocks its complimentary grant.
  insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at) values
    (v_stack_user,'basic','active',now()-interval '1 day',now()+interval '29 days'),
    (v_stack_user,'elite','active',now()-interval '1 day',now()+interval '29 days');
  select membership_cycle_id into strict v_cycle from public.user_subscriptions
    where user_id=v_stack_user and plan_id='elite';
  v_started:=clock_timestamp()-interval '31 days';
  update public.user_subscriptions set status='expired',activated_at=v_started,
    expires_at=v_started+interval '30 days' where user_id=v_stack_user and status='active';
  if not exists(select 1 from public.complimentary_free_plan_entitlements
      where user_id=v_stack_user and membership_cycle_id=v_cycle
        and qualifying_plan_id='elite' and duration_days=150) then
    raise exception 'The highest active tier did not set the complimentary duration';
  end if;
  insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at)
    values(v_stack_user,'pro','active',now(),now()+interval '30 days');
  if not exists(select 1 from public.complimentary_free_plan_entitlements where user_id=v_stack_user
      and membership_cycle_id=v_cycle and superseded_at is not null) then
    raise exception 'New paid membership did not supersede the remaining complimentary period';
  end if;

  insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at)
    values(v_cross_cycle_user,'starter','active',v_started,v_started+interval '30 days');
  select membership_cycle_id into strict v_cycle from public.user_subscriptions
    where user_id=v_cross_cycle_user and plan_id='starter';
  insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at)
    values(v_cross_cycle_user,'basic','active',now(),now()+interval '30 days');
  if public.grant_complimentary_free_plan_for_cycle(v_cycle) is not null then
    raise exception 'An active subscription in another cycle did not block complimentary access';
  end if;

  -- Restricted chats keep the Free daily chat allowance but create no reward
  -- allocation or zero-value reward ledger entry.
  v_chat_request:=gen_random_uuid();
  v_json:=public.reserve_eligible_chat_request(v_no_history_user,v_chat_request,(clock_timestamp() at time zone 'UTC')::date);
  if v_json->>'state'<>'reserved' or not coalesce((v_json->>'chatRewardRestricted')::boolean,false) then
    raise exception 'Restricted user did not receive an access-only chat reservation';
  end if;
  if public.complete_eligible_chat_reward(v_no_history_user,v_chat_request,clock_timestamp())<>0 then
    raise exception 'Restricted chat unexpectedly earned Diamonds';
  end if;
  if exists(select 1 from public.chat_reward_ledger where user_id=v_no_history_user)
     or exists(select 1 from public.chat_reward_requests where user_id=v_no_history_user and reward_diamonds=0 and not chat_access_only) then
    raise exception 'Restricted chat created a Diamond reward or invalid zero-value reward row';
  end if;

  -- Deactivation stops future qualification while preserving historical events
  -- and restrictions already triggered by completed qualifying withdrawals.
  select count(*) into v_event_count from public.free_chat_reward_withdrawal_events;
  select count(*) into v_audit_count from public.free_chat_reward_policy_audit;
  v_operation_id:=gen_random_uuid();
  v_policy_action:=public.configure_free_chat_reward_policy(v_actor,false,
    'Disposable emergency deactivation test',v_operation_id);
  if coalesce((v_policy_action->>'enabled')::boolean,true)
     or coalesce((select enabled from public.free_chat_reward_policy_control where singleton),true)
     or (select count(*) from public.free_chat_reward_policy_audit)<>v_audit_count+1
     or (select count(*) from public.free_chat_reward_withdrawal_events)<>v_event_count
     or not public.free_chat_reward_is_restricted(v_no_history_user,clock_timestamp()) then
    raise exception 'Deactivation removed an event, failed to audit, or silently restored a triggered restriction';
  end if;
  v_withdrawal:=public.submit_withdrawal(v_no_history_user,'11111111111111111111111111111111',
    '22222222222222222222222222222222',100,gen_random_uuid());
  if (select chat_reward_policy_version_snapshot from public.withdrawals where id=v_withdrawal) is not null
     or (select count(*) from public.free_chat_reward_withdrawal_events)<>v_event_count then
    raise exception 'A withdrawal submitted while the policy was disabled was classified as qualifying';
  end if;
  v_json:=public.admin_get_free_chat_reward_policy(v_actor);
  if coalesce((v_json->>'enabled')::boolean,true)
     or v_json->'lastDeactivation'->>'actorUserId'<>v_actor::text
     or jsonb_array_length(v_json->'history')<2 then
    raise exception 'Super Admin state read did not return authoritative state and audit history';
  end if;

  raise notice 'PASS: activation control, retry idempotency, deactivation history, restriction persistence, subscription origins, payout finalization, and chat allowance';
end
$test$;

drop table pg_temp.policy_test_fixtures;
