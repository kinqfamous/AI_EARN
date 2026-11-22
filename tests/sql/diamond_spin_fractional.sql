begin;
create or replace function game_private.diamond_spin_grid(p_version integer)
returns smallint[] language sql volatile strict as $$
  select string_to_array(current_setting('test.spin_grid'),',')::smallint[]
$$;

do $$
declare
  old_user uuid := '77777777-7777-4777-8777-777777777777';
  player uuid := '22222222-2222-4222-8222-222222222222';
  other_user uuid := gen_random_uuid();
  provider uuid := '11111111-1111-4111-8111-111111111111';
  req uuid;
  token uuid;
  recent jsonb;
  exact record;
  example record;
  p_fee smallint := 0;
  p_reward smallint := 0;
  gross_total bigint := 0;
  credits bigint := 0;
  burns bigint := 0;
  escrow bigint := 0;
  gross bigint;
  wager bigint;
  stake_part bigint;
  before_balance bigint;
  before_burn bigint;
  minted numeric;
  old_receipt public.test_fractional_opening%rowtype;
begin
  select * into strict old_receipt from public.test_fractional_opening;
  assert old_receipt.receipt->>'player_credit'='14';
  assert old_receipt.receipt->>'fee'='1';
  assert (select to_jsonb(r)-array['accounting_version','fraction_sequence','player_tenths_before','player_tenths_after']
    =old_receipt.receipt from game_private.diamond_spin_results r where r.id=old_receipt.spin_id);
  assert (select player_tenths=-5 and fee_tenths=5 from game_private.diamond_spin_fraction_position(old_user));
  assert (public.diamond_spin_financial_audit()->>'ok')::boolean;
  assert (public.diamond_spin_financial_audit(old_user)->>'legacyAdvanceTenths')='5';
  assert not has_function_privilege('authenticated','public.diamond_spin_financial_audit(uuid)','execute');
  assert not has_function_privilege('service_role','game_private.diamond_spin_split_payout(bigint,smallint,smallint)','execute');
  assert not has_table_privilege('authenticated','game_private.diamond_spin_results','update');

  select sum(available_diamonds::numeric+reserved_diamonds+burned_diamonds) into minted from public.diamond_wallets;
  minted := minted+(select sum(equity::numeric+protected+pending) from game_private.stake_pools)
    +(select equity::numeric+claimable+withdrawals from public.diamond_flip_pool);
  insert into public.admin_reward_adjustments values(minted,'support_compensation');
  insert into auth.users(id,email,email_confirmed_at) values(other_user,'other-spin@example.test',now());
  insert into public.diamond_wallets(user_id) values(other_user);
  perform public.stake_manage(provider,gen_random_uuid(),'general','deposit',true,1000);
  update game_private.stake_games set general_enabled=true;
  perform public.diamond_spin_accept_terms(player);
  perform public.diamond_spin_accept_terms(other_user);

  -- Verify the prescribed values and the whole backing for every reachable carry pair.
  for example in select * from (values
    (15,0,0,13,1,5,5,1),(15,5,5,14,2,0,0,-1),
    (20,0,0,18,2,0,0,0),(40,0,0,36,4,0,0,0),(0,5,5,0,0,5,5,0),
    (15,-5,5,13,2,0,0,0),(20,-5,5,17,2,5,5,1),
    (4000000000000::bigint,5,5,3600000000000::bigint,400000000000::bigint,5,5,0)
  ) v(g,p,f,c,b,ap,af,e) loop
    select * into strict exact from game_private.diamond_spin_split_payout(example.g,example.p::smallint,example.f::smallint);
    assert (exact.credit,exact.burn,exact.player_tenths,exact.fee_tenths,exact.escrow_delta)
      =(example.c,example.b,example.ap,example.af,example.e);
  end loop;

  -- Deterministic property sweep across denomination and payout tier.
  for i in 1..10000 loop
    wager := i*10;
    gross := case i%4 when 0 then 0 when 1 then wager*3/2 when 2 then wager*2 else wager*4 end;
    select * into strict exact from game_private.diamond_spin_split_payout(gross,p_reward,p_fee);
    gross_total := gross_total+gross;
    credits := credits+exact.credit;
    burns := burns+exact.burn;
    escrow := escrow+exact.escrow_delta;
    p_reward := exact.player_tenths;
    p_fee := exact.fee_tenths;
    assert gross_total*9=credits*10+p_reward and gross_total=burns*10+p_fee;
    assert escrow*10=p_reward+p_fee and escrow in (0,1);
  end loop;

  for example in select * from (values (70,50),(60,40),(1,1),(1,99),(100,0),(0,100)) v(g,i) loop
    for amount in -400..400 loop
      stake_part:=game_private.stake_funding_split(amount,example.g,example.i);
      assert stake_part+ (amount-stake_part)=amount;
      assert abs(stake_part::numeric*(example.g+example.i)-amount::numeric*example.g)*2<=example.g+example.i;
      assert stake_part= -game_private.stake_funding_split(-amount,example.g,example.i);
    end loop;
  end loop;

  perform set_config('test.spin_grid','1,1,1,2,3,5,2,4,5,3,2,3,5,4,1',true);
  insert into game_private.diamond_spin_entitlements(user_id,kind,denomination,source,source_id,ordinal)
    values(player,'free',10,'admin',gen_random_uuid(),1) returning id into token;
  req := gen_random_uuid();
  recent := public.diamond_spin_play(player,req,null,token,true);
  assert recent->>'credit'='13' and recent->>'fee'='1';
  assert recent->'fractional'->>'feeTenths'='15' and recent->'fractional'->>'netTenths'='135';
  assert recent=public.diamond_spin_play(player,req,null,token,false);
  begin
    perform public.diamond_spin_play(player,req,10,token,true);
    raise exception 'Expected conflicting replay rejection';
  exception when raise_exception then assert SQLERRM='Idempotency key conflict',SQLERRM;
  end;
  begin
    perform public.diamond_spin_play(other_user,gen_random_uuid(),null,token,true);
    raise exception 'Expected foreign entitlement rejection';
  exception when raise_exception then assert SQLERRM='Spin entitlement unavailable',SQLERRM;
  end;
  assert recent=public.diamond_spin_snapshot(player,req)->'result';
  assert public.diamond_spin_snapshot(other_user,req)->'result'='null'::jsonb;
  assert public.diamond_spin_snapshot(other_user)->>'pendingPlayerTenths'='0';
  assert public.diamond_spin_snapshot(player)->>'pendingPlayerTenths'='5';
  assert public.diamond_spin_financial_audit(player)->>'escrowDiamonds'='1';
  assert public.get_public_roadmap_supply()->>'status'='verified';
  assert (public.get_public_diamond_totals()->>'diamondSpinDiamondsBurned')='2';

  -- Making a paid spin on a later day leaves the saved fractions alone.
  update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '1 day' where request_id=req;
  req := gen_random_uuid();
  recent := public.diamond_spin_play(player,req,10,null,true);
  assert recent->>'credit'='15' and recent->>'fee'='1';
  assert (select player_tenths=5 and fee_tenths=5 from game_private.diamond_spin_fraction_position(player));
  update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '2 seconds' where request_id=req;

  for example in select * from (values ('boost','respin',14,2),('promotion','free',13,1)) v(source,kind,credit,burn) loop
    insert into game_private.diamond_spin_entitlements(user_id,kind,denomination,source,source_id,ordinal)
      values(player,example.kind,10,example.source,gen_random_uuid(),1) returning id into token;
    req := gen_random_uuid();
    recent := public.diamond_spin_play(player,req,null,token,true);
    assert (recent->>'credit')::bigint=example.credit and (recent->>'fee')::bigint=example.burn;
    update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '2 seconds' where request_id=req;
  end loop;

  -- Integer winnings and zero winnings leave already-backed halves intact.
  for example in select * from (values
      ('1,1,1,1,3,5,2,4,5,3,2,3,5,4,1',18,2),
      ('1,1,1,1,1,5,2,4,5,3,2,3,5,4,1',36,4),
      ('1,2,3,4,5,3,4,5,1,2,5,1,2,3,4',0,0)
    ) v(grid,credit,burn) loop
    perform set_config('test.spin_grid',example.grid,true);
    insert into game_private.diamond_spin_entitlements(user_id,kind,denomination,source,source_id,ordinal)
      values(player,'free',10,'admin',gen_random_uuid(),1) returning id into token;
    req:=gen_random_uuid();
    recent := public.diamond_spin_play(player,req,null,token,true);
    assert (recent->>'credit')::bigint=example.credit and (recent->>'fee')::bigint=example.burn;
    assert (select player_tenths=5 and fee_tenths=5 from game_private.diamond_spin_fraction_position(player));
    update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '2 seconds' where request_id=req;
  end loop;
  perform set_config('test.spin_grid','1,1,1,2,3,5,2,4,5,3,2,3,5,4,1',true);

  -- Reject a malformed service-role wager and enforce numeric bounds before drawing.
  begin
    perform public.diamond_spin_play(player,gen_random_uuid(),1000000000010,null,true);
    raise exception 'Expected invalid denomination';
  exception when raise_exception then assert SQLERRM='Invalid Diamond Spin wager',SQLERRM;
  end;
  begin
    update public.diamond_wallets set available_diamonds=9223372036854775807 where user_id=player;
    perform public.diamond_spin_play(player,gen_random_uuid(),10,null,true);
    raise exception 'Expected overflow rejection';
  exception when raise_exception then assert SQLERRM='Diamond wallet limit reached',SQLERRM;
  end;

  -- Legacy carry is reconciled without any wallet reversal or historical write.
  update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '2 seconds' where id=old_receipt.spin_id;
  insert into game_private.diamond_spin_entitlements(user_id,kind,denomination,source,source_id,ordinal)
    values(old_user,'free',10,'moon',gen_random_uuid(),1) returning id into token;
  recent := public.diamond_spin_play(old_user,gen_random_uuid(),null,token,true);
  assert recent->>'credit'='13' and recent->>'fee'='2';
  assert public.diamond_spin_financial_audit(old_user)->>'complimentaryWalletCredits'='27';
  assert public.diamond_spin_financial_audit(old_user)->>'complimentaryBurned'='3';
  assert public.diamond_spin_financial_audit(old_user)->>'legacyAdvanceTenths'='0';

  insert into game_private.diamond_spin_entitlements(user_id,kind,denomination,source,source_id,ordinal)
    values(player,'free',1000000000000,'admin',gen_random_uuid(),1) returning id into token;
  select available_diamonds,burned_diamonds into before_balance,before_burn from public.diamond_wallets where user_id=player;
  begin
    perform public.diamond_spin_play(player,gen_random_uuid(),null,token,true);
    raise exception 'Expected liquidity rejection';
  exception when raise_exception then assert SQLERRM='Not Enough Liquidity',SQLERRM;
  end;
  assert (select redeemed_at is null from game_private.diamond_spin_entitlements where id=token);
  assert (select available_diamonds=before_balance and burned_diamonds=before_burn from public.diamond_wallets where user_id=player);
  assert (public.diamond_spin_financial_audit()->>'ok')::boolean;
  assert public.get_public_roadmap_supply()->>'status'='verified';

  -- A privileged fault injection verifies the audit can detect a missing receipt.
  delete from game_private.diamond_spin_ledger where spin_id=(recent->>'id')::uuid;
  assert not (public.diamond_spin_financial_audit(old_user)->>'ok')::boolean;
  assert public.diamond_spin_financial_audit(old_user)->'anomalies'->0->'issues' ? 'wallet_or_burn_receipt';
end
$$;
rollback;
