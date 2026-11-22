begin;
set local request.jwt.claims='{"role":"service_role"}';

do $$
declare run game_private.stake_consolidation_runs%rowtype; pool game_private.stake_pools%rowtype;
  legacy public.diamond_flip_withdrawals%rowtype; migrated game_private.stake_unstakes%rowtype;
  before_wallet bigint; before_burn bigint; result jsonb; provider uuid:='11111111-1111-4111-8111-111111111111';
  v_user uuid; request_id uuid; risk_before bigint; pool_value_before bigint; fee bigint; protected_amount bigint; remainder_before bigint;
  flip_id uuid; funding_row record; settled_funding game_private.stake_fundings%rowtype;
begin
  select * into strict run from game_private.stake_consolidation_runs where id=1;
  select * into strict pool from game_private.stake_pools where id='general';
  assert pool.title='Stake';
  assert pool.equity=run.source_equity;
  assert pool.protected=run.source_protected;
  assert pool.pending=run.source_pending;
  assert pool.exposure=run.source_exposure;
  assert (select count(*)=1 from game_private.stake_pools where equity<>0 or shares<>0 or exposure<>0 or protected<>0 or pending<>0);
  assert game_private.stake_reconciled();
  assert game_private.diamond_flip_reconciled_deep();
  assert pool.shares=(select sum(shares) from game_private.stake_positions where pool_id='general');
  assert abs(run.source_equity-run.ownership_value-run.rounding_residual)<0.000000000001;
  assert abs(run.rounding_residual)<0.000000000001;
  assert pool.exposure=(select coalesce(sum(general_risk+independent_risk),0) from game_private.stake_fundings where settled_at is null);
  assert pool.exposure<=pool.equity/2 or (select count(*)>0 from game_private.stake_fundings where settled_at is null);

  select * into strict legacy from public.diamond_flip_withdrawals where user_id=provider;
  assert legacy.status='migrated';
  select * into strict migrated from game_private.stake_unstakes where id=legacy.id;
  assert migrated.pool_id='general' and migrated.user_id=legacy.user_id and migrated.amount=legacy.amount;
  assert migrated.requested_at=legacy.requested_at and migrated.eligible_at=legacy.eligible_at;
  assert migrated.completed_at is null;
  assert (select fee_remainder=5000 and not auto_reinvest from game_private.stake_positions
    where pool_id='general' and user_id=provider);
  assert game_private.diamond_flip_reconciled_deep();

  -- The accepted pre-consolidation wager retains its original outcome and now
  -- releases its synthetic shared reservation when it settles.
  select id into strict flip_id from public.diamond_flip_flips where status='accepted';
  select exposure into risk_before from game_private.stake_pools where id='general';
  perform public.diamond_flip_finalize(flip_id);
  assert (select status='completed' from public.diamond_flip_flips where id=flip_id);
  assert (select settled_at is not null and independent_pnl=0 from game_private.stake_fundings
    where game_id='diamond_flip' and id=flip_id);
  assert (select exposure<risk_before from game_private.stake_pools where id='general');
  assert game_private.stake_reconciled() and game_private.diamond_flip_reconciled_deep();
  -- Earlier harness reservations have no corresponding game row; release them
  -- with zero PNL after the real accepted Flip fixture has been preserved.
  for funding_row in select game_id,id from game_private.stake_fundings where settled_at is null loop
    perform game_private.stake_settle(funding_row.game_id,funding_row.id,0);
  end loop;

  -- Retired pool writes fail. One canonical deposit and replay debit the wallet once.
  select p.user_id into strict v_user from game_private.stake_positions p where p.pool_id='general' and p.shares>0 limit 1;
  begin
    perform public.stake_manage(v_user,gen_random_uuid(),'diamond_spin','deposit',true,1,true);
    raise exception 'retired pool unexpectedly accepted a deposit';
  exception when raise_exception then assert SQLERRM='Only the universal Stake pool accepts new operations',SQLERRM;
  end;
  request_id:=gen_random_uuid();
  select w.available_diamonds into before_wallet from public.diamond_wallets w where w.user_id=v_user;
  perform public.stake_manage(v_user,request_id,'general','deposit',true,10,true);
  perform public.stake_manage(v_user,request_id,'general','deposit',false,10,true);
  assert (select w.available_diamonds=before_wallet-10 from public.diamond_wallets w where w.user_id=v_user);

  -- A new game PNL posts entirely to Stake and releases the shared reservation.
  select exposure,equity+protected into risk_before,pool_value_before from game_private.stake_pools where id='general';
  request_id:=gen_random_uuid();
  perform game_private.stake_reserve('diamond_flip',request_id,10,null,null);
  assert (select exposure=risk_before+10 from game_private.stake_pools where id='general');
  select * into settled_funding from game_private.stake_settle('diamond_flip',request_id,5);
  assert settled_funding.general_pnl=5 and settled_funding.independent_pnl=0;
  -- Manual-reinvest positions can receive part of this gain as protected Diamonds.
  assert (select equity+protected=pool_value_before+5 and exposure=risk_before
    from game_private.stake_pools where id='general'), 'Shared pool value and exposure after settlement';
  assert game_private.stake_reconciled();

  -- A valid positive game result accrues to the migrated manual-reinvest position.
  request_id:=gen_random_uuid();
  perform game_private.stake_reserve('diamond_spin',request_id,310,null,null);
  perform game_private.stake_settle('diamond_spin',request_id,90);
  select protected,fee_remainder into protected_amount,remainder_before from game_private.stake_positions
    where pool_id='general' and user_id=provider;
  assert protected_amount>0;
  select available_diamonds,burned_diamonds into before_wallet,before_burn from public.diamond_wallets where user_id=provider;
  result:=public.stake_manage(provider,gen_random_uuid(),'general','claim',true,protected_amount,p_revision=>remainder_before);
  fee:=floor((protected_amount::numeric*1000+remainder_before)/10000)::bigint;
  assert (result->>'fee')::bigint=fee;
  assert (select available_diamonds=before_wallet+protected_amount-fee and burned_diamonds=before_burn+fee
    from public.diamond_wallets where user_id=provider);
  assert game_private.stake_reconciled();

  -- New reservations cannot exceed the one aggregate 50 percent limit.
  begin
    perform game_private.stake_reserve('diamond_spin',gen_random_uuid(),9223372036854775807,null,null);
    raise exception 'over-limit reservation unexpectedly succeeded';
  exception when raise_exception then assert SQLERRM='Not Enough Liquidity',SQLERRM;
  end;
  assert (select exposure<=equity/2 or exists(select 1 from game_private.stake_fundings where settled_at is null)
    from game_private.stake_pools where id='general');

end $$;

rollback;
