begin;
set local request.jwt.claims='{"role":"service_role"}';

do $$
declare before_state public.test_legacy_state%rowtype;
begin
  select * into strict before_state from public.test_legacy_state;
  assert before_state.positions=(select jsonb_agg(to_jsonb(p)) from public.diamond_flip_positions p);
  assert before_state.pool=(select to_jsonb(p) from public.diamond_flip_pool p);
  assert before_state.withdrawals=(select jsonb_agg(to_jsonb(w)) from public.diamond_flip_withdrawals w);
  assert before_state.flips=(select jsonb_agg(to_jsonb(f)-'independent_exposure') from public.diamond_flip_flips f);
  assert before_state.ledger=(select jsonb_agg(to_jsonb(l)-'general_delta' order by l.id) from public.diamond_flip_ledger l);
  assert (select count(*)=0 from game_private.stake_positions);
  assert game_private.diamond_flip_reconciled_deep();
  perform public.diamond_flip_finalize((select id from public.diamond_flip_flips where status='accepted'));
  assert (select exposure=0 from public.diamond_flip_pool);
  assert game_private.diamond_flip_reconciled();
end
$$;

-- Deterministic outcome fixtures replace the random function only within this rolled-back test.
create or replace function game_private.diamond_spin_grid(p_version integer)
returns smallint[] language sql volatile strict as $$
  select string_to_array(current_setting('test.spin_grid'),',')::smallint[]
$$;

do $$
declare
  provider uuid := '11111111-1111-4111-8111-111111111111';
  trader uuid := '22222222-2222-4222-8222-222222222222';
  administrator uuid := '33333333-3333-4333-8333-333333333333';
  req uuid;
  token uuid;
  result jsonb;
  retry jsonb;
  before_balance bigint;
  before_burn bigint;
  deposit_id uuid := gen_random_uuid();
  unstake_id uuid := gen_random_uuid();
  flip_id uuid;
  saved_eligible timestamptz;
  flip_funding game_private.stake_fundings%rowtype;
  total_before numeric;
  protected_before bigint;
  claim_id uuid := gen_random_uuid();
begin
  assert not has_function_privilege('anon','public.diamond_spin_play(uuid,uuid,bigint,uuid,boolean)','EXECUTE');
  assert not has_function_privilege('authenticated','public.stake_manage(uuid,uuid,text,text,boolean,bigint,boolean,bigint,uuid)','EXECUTE');
  assert not has_function_privilege('service_role','game_private.diamond_spin_grid(integer)','EXECUTE');
  assert not has_table_privilege('service_role','game_private.diamond_spin_results','INSERT');

  assert game_private.diamond_spin_matches(array[1,2,3,4,5,2,1,4,5,3,4,5,1,2,3]::smallint[]) = array[0,0,0,0,0]::smallint[];
  assert game_private.diamond_spin_matches(array[1,2,3,4,5,1,3,4,5,2,1,5,2,3,4]::smallint[]) = array[3,0,0,0,0]::smallint[];
  assert game_private.diamond_spin_matches(array[1,1,1,2,3,4,1,1,1,5,5,4,2,3,4]::smallint[]) = array[3,0,0,0,0]::smallint[];
  assert game_private.diamond_spin_matches(array[1,1,1,2,3,1,1,1,1,5,3,3,3,3,3]::smallint[]) = array[4,0,5,0,0]::smallint[];
  assert game_private.diamond_spin_matches(array[1,1,1,1,1,2,2,2,2,2,2,2,2,2,2]::smallint[]) = array[5,5,0,0,0]::smallint[];

  perform public.stake_manage(provider,deposit_id,'general','deposit',true,3000,true);
  perform public.stake_manage(provider,deposit_id,'general','deposit',false,3000,true);
  assert (select count(*)=1 from game_private.stake_operations where id=deposit_id);
  perform public.stake_manage(provider,gen_random_uuid(),'diamond_spin','deposit',true,3000,false);
  update game_private.stake_games set general_enabled=true;
  update game_private.diamond_spin_settings set state='active';
  perform public.diamond_spin_accept_terms(trader);
  begin
    perform public.diamond_spin_play(trader,gen_random_uuid(),15,null,true);
    raise exception 'Expected INVALID WAGER';
  exception when raise_exception then
    assert SQLERRM='Invalid Diamond Spin wager',SQLERRM;
  end;
  begin
    perform public.diamond_spin_play(trader,gen_random_uuid(),10000,null,true);
    raise exception 'Expected LIQUIDITY rejection';
  exception when raise_exception then
    assert SQLERRM='Not Enough Liquidity',SQLERRM;
  end;

  flip_id := (public.diamond_flip_prepare(administrator,true)->>'id')::uuid;
  perform public.diamond_flip_accept(administrator,flip_id,100,'heads',repeat('ac',32),true);
  select * into strict flip_funding from game_private.stake_fundings where game_id='diamond_flip' and id=flip_id;
  assert flip_funding.general_contribution>0 and flip_funding.independent_contribution>0;
  assert flip_funding.general_risk+flip_funding.independent_risk=90;
  assert flip_funding.general_risk=game_private.stake_funding_split(90,flip_funding.general_contribution,flip_funding.independent_contribution);
  begin
    perform public.stake_manage(provider,gen_random_uuid(),'general','withdraw',true,10);
    raise exception 'Expected outstanding wager guard';
  exception when raise_exception then assert SQLERRM='Outstanding games must settle before this change',SQLERRM;
  end;
  perform public.diamond_flip_finalize(flip_id);
  perform public.diamond_flip_finalize(flip_id);
  assert game_private.diamond_flip_reconciled_deep();
  assert (public.diamond_flip_reconciliation(administrator)->>'aggregateMatches')::boolean;
  assert (public.diamond_flip_reconciliation(administrator)->>'gameLedgerConserved')::boolean;
  select * into strict flip_funding from game_private.stake_fundings where game_id='diamond_flip' and id=flip_id;
  assert abs(flip_funding.general_pnl)=flip_funding.general_risk;
  assert abs(flip_funding.independent_pnl)=flip_funding.independent_risk;

  -- Reproduce the reported 126-Diamond starting balance with a 10-Diamond
  -- wager and the existing 150% total-payout tier. The paid wager fee is a
  -- separate burn; it must not be subtracted from the gross wallet credit.
  update public.diamond_wallets set available_diamonds=126 where user_id=trader;
  select sum(available_diamonds::numeric+reserved_diamonds+burned_diamonds) into total_before from public.diamond_wallets;
  total_before := total_before+(select sum(equity::numeric+protected+pending) from game_private.stake_pools)
    +(select equity::numeric+claimable+withdrawals from public.diamond_flip_pool);
  select available_diamonds,burned_diamonds into before_balance,before_burn from public.diamond_wallets where user_id=trader;
  perform set_config('test.spin_grid','1,1,1,2,3,5,2,4,5,3,2,3,5,4,1',true);
  req := gen_random_uuid();
  result := public.diamond_spin_play(trader,req,10,null,true);
  retry := public.diamond_spin_play(trader,req,10,null,false);
  assert result=retry;
  assert result->>'gross'='15' and result->>'fee'='1' and result->>'credit'='15';
  assert (select available_diamonds=131 and burned_diamonds=before_burn+1
    from public.diamond_wallets where user_id=trader);
  assert (select wallet_delta=5 and burned=1 and general_pnl+independent_pnl=-6
    from game_private.diamond_spin_ledger where spin_id=(result->>'id')::uuid);

  -- Advance only the cooldown fixture; no client timestamp can request an early spin.
  update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '2 seconds' where request_id=req;
  select available_diamonds,burned_diamonds into before_balance,before_burn
    from public.diamond_wallets where user_id=trader;
  perform set_config('test.spin_grid','1,1,1,2,3,1,1,1,1,5,3,3,3,3,3',true);
  req := gen_random_uuid();
  result := public.diamond_spin_play(trader,req,100,null,true);
  retry := public.diamond_spin_play(trader,req,100,null,false);
  assert result=retry;
  assert result->>'gross'='200' and result->>'fee'='10' and result->>'credit'='200';
  assert (select available_diamonds=before_balance+100 and burned_diamonds=before_burn+10
    from public.diamond_wallets where user_id=trader);
  assert (select sum(chats)=5 from game_private.diamond_spin_crown_rewards where user_id=trader);
  assert (select general_pnl+independent_pnl=-110 from game_private.diamond_spin_ledger where spin_id=(result->>'id')::uuid);
  assert (public.diamond_spin_snapshot(trader,req)->'result')=result;

  -- Advance only the cooldown fixture; no client timestamp can request an early spin.
  update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '2 seconds' where request_id=req;
  perform set_config('test.spin_grid','1,1,1,1,1,2,2,2,2,2,4,4,4,4,4',true);
  req := gen_random_uuid();
  result := public.diamond_spin_play(trader,req,100,null,true);
  assert result->>'gross'='400';
  assert (select count(*)=1 from game_private.diamond_spin_entitlements where source_id=(result->>'id')::uuid and source='moon');
  assert (select count(*)=2 from game_private.diamond_spin_entitlements where source_id=(result->>'id')::uuid and source='boost');
  select id into strict token from game_private.diamond_spin_entitlements where source_id=(result->>'id')::uuid and source='moon';
  update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '2 seconds' where request_id=req;
  perform set_config('test.spin_grid','1,1,1,2,3,5,2,4,5,3,2,2,2,2,2',true);
  result := public.diamond_spin_play(trader,gen_random_uuid(),null,token,true);
  assert result->>'gross'='150' and result->>'credit'='135' and result->>'fee'='15';
  assert (select pnl=-150 from game_private.diamond_spin_results where entitlement_id=token);
  assert (select redeemed_at is not null from game_private.diamond_spin_entitlements where id=token);
  assert (select count(*)=3 from game_private.diamond_spin_entitlements where user_id=trader and redeemed_at is null);
  assert (select (available_diamonds::numeric+reserved_diamonds+burned_diamonds) is not null from public.diamond_wallets where user_id=trader);

  insert into game_private.diamond_spin_entitlements(user_id,kind,denomination,source,source_id,ordinal)
    values (trader,'free',2000,'admin',gen_random_uuid(),1) returning id into token;
  update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '2 seconds' where user_id=trader;
  begin
    perform public.diamond_spin_play(trader,gen_random_uuid(),null,token,true);
    raise exception 'Expected complimentary liquidity rejection';
  exception when raise_exception then assert SQLERRM='Not Enough Liquidity',SQLERRM;
  end;
  assert (select redeemed_at is null from game_private.diamond_spin_entitlements where id=token);

  select protected into protected_before from game_private.stake_positions where pool_id='diamond_spin' and user_id=provider;
  perform set_config('test.spin_grid','1,2,3,4,5,3,4,5,1,2,5,1,2,3,4',true);
  req := gen_random_uuid();
  result := public.diamond_spin_play(trader,req,100,null,true);
  assert result->>'gross'='0';
  assert (select protected>protected_before from game_private.stake_positions where pool_id='diamond_spin' and user_id=provider);
  select protected into protected_before from game_private.stake_positions where pool_id='diamond_spin' and user_id=provider;
  update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '2 seconds' where request_id=req;
  perform set_config('test.spin_grid','1,1,1,2,3,5,2,4,5,3,2,3,5,4,1',true);
  perform public.diamond_spin_play(trader,gen_random_uuid(),100,null,true);
  assert (select protected=protected_before from game_private.stake_positions where pool_id='diamond_spin' and user_id=provider);
  select available_diamonds,burned_diamonds into before_balance,before_burn from public.diamond_wallets where user_id=provider;
  result := public.stake_manage(provider,claim_id,'diamond_spin','claim',true,protected_before,p_revision=>0);
  assert (result->>'fee')::bigint=protected_before/10;
  assert result=public.stake_manage(provider,claim_id,'diamond_spin','claim',true,protected_before,p_revision=>0);
  assert (select available_diamonds=before_balance+protected_before-protected_before/10 and
    burned_diamonds=before_burn+protected_before/10 from public.diamond_wallets where user_id=provider);
  assert (select protected=0 and not auto_reinvest from game_private.stake_positions where pool_id='diamond_spin' and user_id=provider);

  perform public.stake_manage(provider,unstake_id,'general','withdraw',true,100);
  select eligible_at into saved_eligible from game_private.stake_unstakes where id=unstake_id;
  begin
    perform public.stake_manage(provider,gen_random_uuid(),'general','finalize',true,p_unstake=>unstake_id);
    raise exception 'Expected cooldown';
  exception when raise_exception then assert SQLERRM='24-hour unstake cooldown active',SQLERRM;
  end;
  assert (select eligible_at=saved_eligible and eligible_at-requested_at=interval '24 hours' from game_private.stake_unstakes where id=unstake_id);
  update game_private.stake_unstakes set requested_at=saved_eligible-interval '48 hours',eligible_at=saved_eligible-interval '24 hours'
    where id=unstake_id;
  select available_diamonds into before_balance from public.diamond_wallets where user_id=provider;
  perform public.stake_manage(provider,gen_random_uuid(),'general','finalize',true,p_unstake=>unstake_id);
  perform public.stake_manage(provider,gen_random_uuid(),'general','finalize',true,p_unstake=>unstake_id);
  assert (select available_diamonds=before_balance+100 from public.diamond_wallets where user_id=provider);
  assert total_before=(select sum(available_diamonds::numeric+reserved_diamonds+burned_diamonds) from public.diamond_wallets)
    +(select sum(equity::numeric+protected+pending) from game_private.stake_pools)
    +(select equity::numeric+claimable+withdrawals from public.diamond_flip_pool);
  assert (select (get_public_diamond_totals()->>'totalDiamondsBurned')::numeric =
    (select sum(burned_diamonds) from public.diamond_wallets));
  assert (select (public.stake_snapshot(provider)->'legacy'->>'pending')='100');
  assert game_private.stake_reconciled();
  insert into public.admin_reward_adjustments values (total_before,'support_compensation');
  assert public.get_public_roadmap_supply()->>'status'='verified';
  assert (public.get_public_roadmap_supply()->>'stakedLocked')::numeric =
    (select sum(equity::numeric+protected+pending) from game_private.stake_pools)
    +(select equity::numeric+claimable+withdrawals from public.diamond_flip_pool);
end
$$;
rollback;
