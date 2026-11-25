import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import assert from 'node:assert/strict';

if (process.env.STAKE_SPIN_TEST_TARGET !== 'disposable-local-postgres') {
  throw new Error('Opt in with STAKE_SPIN_TEST_TARGET=disposable-local-postgres. Only the test socket in /tmp/aiearn-spin-pg is accepted.');
}
const socket = '/tmp/aiearn-spin-pg';
const environment = { PATH: process.env.PATH, PGCONNECT_TIMEOUT: '3' };
const claims = 'set request.jwt.claims=\'{"role":"service_role"}\';';
const migrationPath = 'supabase/migrations/';
const user = userInfo().username;
let database = 'postgres';
const args = () => ['-X','-qAt','-h',socket,'-p','55483','-U',user,'-d',database,'-v','ON_ERROR_STOP=1','-c',claims];

function sql(input) {
  const run = spawnSync('psql', [...args(), '-f', '-'], { input, env: environment, encoding: 'utf8', timeout: 180000 });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(run.stderr.trim());
  return run.stdout.trim();
}

function file(path) {
  try { return sql(readFileSync(path, 'utf8')); }
  catch (error) { throw new Error(path + '\n' + error.message); }
}
function parallelSql(input) {
  return new Promise((resolve, reject) => {
    const proc = spawn('psql', [...args(), '-f', '-'], { env: environment });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', data => { stdout += data; });
    proc.stderr.on('data', data => { stderr += data; });
    proc.on('error', reject);
    proc.on('close', code => resolve({ ok: code === 0, stdout: stdout.trim(), stderr }));
    proc.stdin.end(input);
  });
}

assert.equal(sql('show data_directory'), socket+'/data');
assert.equal(sql('show listen_addresses'), '');
const target = 'stake_spin_'+randomUUID().replaceAll('-', '');
sql('create database '+target);
database = target;

try {
  file('tests/sql/free_reward_policy_bootstrap.sql');
  file('tests/sql/stake_diamond_spin_bootstrap.sql');
  const referral = readFileSync(migrationPath+'202610300002_referrals.sql','utf8');
  sql(referral.slice(referral.indexOf('create or replace function public.record_eligible_chat_earning('),
    referral.indexOf('\n\ncreate or replace function public.settle_referral_rewards')));

  for (const fileName of [
    '202611010008_subscription_reward_policy.sql',
    '202611100001_diamond_flip.sql',
    '202611100002_diamond_flip_configurable_fees.sql',
    '202611100003_diamond_flip_staging_availability.sql',
    '202611100004_diamond_flip_shared_database_access.sql',
    '202611100005_diamond_flip_three_state_launch.sql',
    '202611100006_diamond_flip_ui_terms_and_global_stats.sql',
    '202611110002_configurable_free_reward_policy.sql',
    '202611110005_released_reward_capacity.sql',
    '202611110007_diamond_flip_audit_remediation.sql',
  ]) file(migrationPath+fileName);
  file('tests/sql/stake_diamond_spin_legacy_before.sql');
  for (const fileName of [
    '202611210001_stake_foundations.sql',
    '202611210002_diamond_spin_reels.sql',
    '202611210003_stake_diamond_flip.sql',
    '202611210004_diamond_spin_settlement.sql',
    '202611210005_diamond_spin_chat_and_burn.sql',
    '202611210006_diamond_spin_promotions.sql',
  ]) file(migrationPath+fileName);
  file('tests/sql/stake_diamond_spin_financial.sql');
  console.log('PASS legacy financial records, shared funding, paid and complimentary settlement, reservation, cooldown, and conservation');
  file('tests/sql/diamond_spin_rewards.sql');
  console.log('PASS Gold deferral and renewal, UTC Crown quota, fee carry, promotion availability, batch grants, audit, and RPC grants');

  file('tests/sql/diamond_spin_fractional_before.sql');
  const fractionalMigration = migrationPath+'202611210007_diamond_spin_fractional_accounting.sql';
  sql('update game_private.diamond_spin_fee_carry set remainder=0');
  assert.throws(()=>file(fractionalMigration),/Existing Diamond Spin history requires reconciliation/);
  assert.equal(sql("select to_regclass('game_private.diamond_spin_fraction_sequence') is null"),'t');
  sql('update game_private.diamond_spin_fee_carry set remainder=5');
  file(fractionalMigration);
  file('tests/sql/diamond_spin_fractional.sql');
  console.log('PASS exact fractional accounting, legacy cutover, property sweep, proportional PNL, and independent reconciliation');

  const provider = '11111111-1111-4111-8111-111111111111';
  const admin = '33333333-3333-4333-8333-333333333333';
  const accounts = Array.from({length:21}, () => randomUUID());
  sql(`
    insert into auth.users(id,email,email_confirmed_at)
      select id,id::text||'@example.test',now() from unnest(array[${accounts.map(id => `'${id}'`).join(',')}]::uuid[]) ids(id);
    insert into diamond_wallets(user_id,available_diamonds)
      select id,1000 from auth.users where email like '%@example.test' on conflict do nothing;
    select stake_manage('${provider}','${randomUUID()}','general','deposit',true,2000);
    select stake_manage('${provider}','${randomUUID()}','diamond_spin','deposit',true,2000);
    update game_private.stake_games set general_enabled=true;
    update game_private.diamond_spin_settings set state='active';
    select diamond_spin_accept_terms(id) from auth.users;
  `);
  const promoId = sql(`select diamond_spin_admin('${admin}','${randomUUID()}','promotion',
    jsonb_build_object('title','Concurrency','description','First ten verified users','capacity',10,
      'spins',1,'denomination',50,'startsAt',now()-interval '1 minute','endsAt',now()+interval '1 day'))->>'id'`);
  const claimsResult = await Promise.all(accounts.map(id => parallelSql(`select diamond_spin_claim_promotion('${id}','${promoId}',true)`)));
  assert.ok(claimsResult.every(result => result.ok), JSON.stringify(claimsResult.filter(result => !result.ok)));
  assert.equal(claimsResult.filter(result => JSON.parse(result.stdout).ok).length,10);
  assert.equal(sql(`select count(*) from game_private.diamond_spin_entitlements where source_id='${promoId}'`), '10');
  assert.equal(sql(`select claimed from game_private.diamond_spin_promotions where id='${promoId}'`), '10');
  const [account] = accounts;
  const key = randomUUID();
  const spins = await Promise.all(Array.from({length:6}, () => parallelSql(
    `select diamond_spin_play('${account}','${key}',10,null,true)`
  )));
  assert.ok(spins.every(result => result.ok), JSON.stringify(spins.filter(result => !result.ok)));
  assert.equal(new Set(spins.map(result => result.stdout)).size,1);
  assert.equal(sql(`select count(*) from game_private.diamond_spin_results where request_id='${key}'`),'1');
  const token = JSON.parse(sql(`select to_jsonb(e) from game_private.diamond_spin_entitlements e
    where source_id='${promoId}' and user_id<>'${account}' limit 1`));
  const redemptions = await Promise.all(Array.from({length:4}, () => parallelSql(
    `select diamond_spin_play('${token.user_id}','${randomUUID()}',null,'${token.id}',true)`
  )));
  assert.equal(redemptions.filter(result => result.ok).length,1);
  assert.equal(sql(`select count(*) from game_private.diamond_spin_results where entitlement_id='${token.id}'`),'1');

  // Admission starts with a fresh shared account and two independent database connections.
  // At most one of these reservations can fit its game allocation and the aggregate General exposure.
  const generalRisk = await Promise.all([
    parallelSql(`select (game_private.stake_reserve('diamond_flip','${randomUUID()}',900,0,0)).general_risk`),
    parallelSql(`select (game_private.stake_reserve('diamond_spin','${randomUUID()}',900,null,null)).general_risk`),
  ]);
  assert.ok(generalRisk.some(result => result.ok),JSON.stringify(generalRisk));
  assert.equal(sql('select exposure<=equity/2 from game_private.stake_pools where id=\'general\''),'t');
  assert.equal(sql(`select sum(game_private.stake_general_allocation(id)) <=
    (select equity from game_private.stake_pools where id='general') from game_private.stake_games`),'t');
  console.log('PASS concurrent first-ten claims, duplicate paid settlement, complimentary redemption, and shared exposure bounds');

  const fractionalUser = accounts.find(id => id !== account && id !== token.user_id);
  const fractionalKeys = [randomUUID(),randomUUID()];
  const fractionalTokens = [randomUUID(),randomUUID()];
  const originalGrid = sql("select pg_get_functiondef('game_private.diamond_spin_grid(integer)'::regprocedure)");
  const fractionalSql = (key,id) => `select diamond_spin_play('${fractionalUser}','${key}',null,'${id}',true)`;
  const accountState = () => JSON.parse(sql(`select jsonb_build_array(
    to_jsonb(w),(select jsonb_agg(to_jsonb(p) order by p.id) from game_private.stake_pools p),
    (select jsonb_agg(to_jsonb(e) order by e.id) from game_private.diamond_spin_entitlements e where e.user_id=w.user_id),
    (select count(*) from game_private.diamond_spin_results where user_id=w.user_id))
    from public.diamond_wallets w where user_id='${fractionalUser}'`));
  try {
    sql(`
      create or replace function game_private.diamond_spin_grid(p_version integer)
      returns smallint[] language sql volatile strict as $$
        select array[1,1,1,2,3,5,2,4,5,3,2,3,5,4,1]::smallint[]
      $$;
      insert into game_private.diamond_spin_entitlements(id,user_id,kind,denomination,source,source_id,ordinal)
      select id,'${fractionalUser}','free',10,'admin',gen_random_uuid(),1
      from unnest(array['${fractionalTokens.join("','")}']::uuid[]) u(id);
    `);
    const offers = await Promise.all(fractionalKeys.map((key,i) => parallelSql(fractionalSql(key,fractionalTokens[i]))));
    assert.equal(offers.filter(offer=>offer.ok).length,1);
    const first = JSON.parse(offers.find(offer=>offer.ok).stdout);
    assert.equal(first.credit,'13');
    const secondIndex = offers.findIndex(offer=>!offer.ok);
    assert.match(offers[secondIndex].stderr,/Please wait before your next spin/);
    sql(`update game_private.diamond_spin_results set created_at=clock_timestamp()-interval '2 seconds'
      where request_id='${first.requestId}'`);
    // Fail after the wallet and pools were updated, then verify the entire transaction rolled back.
    const beforeFault = accountState();
    if (process.env.STAKE_SPIN_TEST_RESTART === '1') {
      const restarted = spawnSync('pg_ctl', [
        '-D', socket+'/data', '-l', socket+'/postgres.log', '-m', 'fast', '-w', 'restart',
      ], { env: { ...environment, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH }, encoding: 'utf8', timeout: 30000 });
      assert.equal(restarted.status,0,restarted.stderr || restarted.error?.message);
      assert.equal(sql('show listen_addresses'),'');
      assert.deepEqual(accountState(),beforeFault);
      assert.equal(sql(`select diamond_spin_snapshot('${fractionalUser}')->>'pendingPlayerTenths'`),'5');
      console.log('PASS committed fractional ownership survives a PostgreSQL restart');
    }
    sql(`
      create function game_private.test_fail_spin_journal() returns trigger language plpgsql as $$
      begin raise exception 'Injected journal failure'; end $$;
      create trigger test_fail_spin_journal before insert on game_private.diamond_spin_ledger
      for each row execute function game_private.test_fail_spin_journal();
    `);
    const second = fractionalSql(fractionalKeys[secondIndex],fractionalTokens[secondIndex]);
    assert.throws(()=>sql(second),/Injected journal failure/);
    assert.deepEqual(accountState(),beforeFault);
    sql('drop trigger test_fail_spin_journal on game_private.diamond_spin_ledger');
    const recovered = JSON.parse(sql(second));
    assert.equal(recovered.credit,'14');
    assert.equal(recovered.fee,'2');
    assert.deepEqual(JSON.parse(sql(second)),recovered);
    const audit = JSON.parse(sql(`select diamond_spin_financial_audit('${fractionalUser}')`));
    assert.equal(audit.ok,true);
    assert.equal(audit.complimentaryWalletCredits,'27');
    assert.equal(audit.complimentaryBurned,'3');
    assert.equal(audit.escrowDiamonds,'0');
    console.log('PASS simultaneous fractional submissions, transaction rollback, persisted carry, and replay after recovery');
  } finally {
    sql(originalGrid);
  }

  const consolidationSql = readFileSync(migrationPath+'202611210009_universal_stake_pool.sql','utf8');
  const equityBeforeFailedCutover = sql("select equity from game_private.stake_pools where id='general'");
  const failedCutover = spawnSync('psql', [...args(), '-f', '-'], {
    input: `begin; update game_private.stake_pools set equity=equity+1 where id='general';\n${consolidationSql}`,
    env: environment, encoding: 'utf8', timeout: 180000,
  });
  assert.notEqual(failedCutover.status,0,'A source reconciliation failure must stop the cutover');
  assert.match(failedCutover.stderr,/Source Stake or Diamond Flip accounting does not reconcile/);
  assert.equal(sql("select equity from game_private.stake_pools where id='general'"),equityBeforeFailedCutover);
  assert.equal(sql("select to_regclass('game_private.stake_consolidation_runs') is null"),'t');
  assert.equal(sql('select game_private.stake_reconciled()'),'t');

  file('tests/sql/universal_stake_before.sql');
  sql(consolidationSql);
  assert.equal(sql("select has_function_privilege('service_role','public.diamond_flip_finalize(uuid)','execute')"),'f');
  file(migrationPath+'202611250001_diamond_flip_round_recovery.sql');
  file('tests/sql/diamond_flip_round_recovery.sql');
  console.log('PASS Diamond Flip settlement grants, ownership, recovery replay, and Stake reconciliation');
  file('tests/sql/universal_stake_consolidation.sql');
  sql(`
    create function public.mask_public_username(p_username text) returns text
      language plpgsql immutable strict set search_path=pg_catalog as $$
      declare l integer := char_length(p_username);
      begin
        if l<=2 then return repeat('*',l); end if;
        if l<=5 then return left(p_username,1)||'***'; end if;
        return left(p_username,2)||'***'||right(p_username,2);
      end $$;
    insert into public.profiles(user_id,username)
    select distinct user_id,'PrivateName'||right(user_id::text,2) from public.diamond_flip_flips where status='completed'
    on conflict(user_id) do nothing;
    insert into public.profiles(user_id,username)
    select distinct user_id,'SpinPrivate'||right(user_id::text,2) from game_private.diamond_spin_results
    on conflict(user_id) do nothing;
  `);
  file('supabase/migrations/202611230001_stake_game_results_pagination.sql');
  file('supabase/migrations/202611230002_stake_history_pagination.sql');
  assert.equal(sql("select to_regprocedure('public.stake_game_results_page(timestamptz,text,uuid)') is not null"),'t');
  const gameHistoryState = () => sql(`select jsonb_build_array(
    (select jsonb_agg(to_jsonb(p) order by p.id) from game_private.stake_pools p),
    (select count(*) from game_private.stake_ledger),
    (select count(*) from public.diamond_flip_ledger),
    (select count(*) from game_private.diamond_spin_ledger),
    (select count(*) from public.diamond_flip_flips),
    (select count(*) from game_private.diamond_spin_results),
    (select coalesce(sum(available_diamonds),0) from public.diamond_wallets))`);
  const beforeHistoryRead = gameHistoryState();
  const historyPages = [];
  let historyCursor = null;
  let historyHasMore = true;
  while (historyHasMore) {
    const call = historyCursor
      ? `select public.stake_game_results_page('${historyCursor.completedAt}','${historyCursor.game}','${historyCursor.id}')`
      : 'select public.stake_game_results_page(null,null,null)';
    const page = JSON.parse(sql(call));
    assert.ok(page.results.length <= 10);
    historyPages.push(...page.results);
    historyHasMore = page.hasMore;
    historyCursor = page.nextCursor;
    assert.ok(!historyHasMore || historyCursor, 'a page with more results must return a cursor');
  }
  const resultKeys = historyPages.map(row => `${row.game}:${row.id}`);
  assert.equal(new Set(resultKeys).size, resultKeys.length, 'cursor pages must not repeat games');
  for (let index=1; index<historyPages.length; index++) {
    const previous=historyPages[index-1], current=historyPages[index];
    assert.ok(previous.completedAt > current.completedAt || previous.completedAt === current.completedAt &&
      (previous.game > current.game || previous.game === current.game && previous.id > current.id), 'results must use stable descending tuple order');
  }
  assert.ok(historyPages.every(row => row.username && !('user_id' in row) && !('email' in row) && !('wallet' in row)));
  const fullNames = sql(`select coalesce(jsonb_agg(username),'[]') from public.profiles`);
  assert.ok(historyPages.every(row => !fullNames.includes(row.username)),'full fixture usernames must not appear in results');
  const emptyHistory = JSON.parse(sql("select public.stake_game_results_page('1900-01-01T00:00:00Z','diamond_flip','00000000-0000-4000-8000-000000000000')"));
  assert.deepEqual(emptyHistory.results,[]);
  assert.equal(emptyHistory.hasMore,false);
  const stakeHistoryUser = accounts[0];
  const historyBefore = gameHistoryState();
  const stakeHistory = JSON.parse(sql(`select public.stake_history_page('${stakeHistoryUser}',null,null,null)`));
  assert.ok(stakeHistory.records.length <= 10);
  assert.ok(stakeHistory.records.every(row => row.source === 'stake' || row.source === 'flip'));
  assert.equal(gameHistoryState(),historyBefore,'personal history reads must not change accounting or settlement records');
  assert.equal(gameHistoryState(),beforeHistoryRead,'the read-only history RPC must not change financial or settlement records');
  console.log(`PASS paginated masked game history, ${historyPages.length} completed pool-affecting games, empty cursor page, paginated personal stake history, and read-only accounting invariance`);
  const sharedRiskRace = await Promise.all(['diamond_flip','diamond_spin'].map(game => parallelSql(`
    select (game_private.stake_reserve('${game}','${randomUUID()}',
      greatest(1,(select equity/2-exposure from game_private.stake_pools where id='general')),null,null)).id`)));
  assert.ok(sharedRiskRace.some(result => result.ok), JSON.stringify(sharedRiskRace));
  assert.equal(sql("select exposure<=equity/2 from game_private.stake_pools where id='general'"),'t');
  console.log('PASS universal Stake cutover, preserved Flip cooldown, one-pool ownership, unified PNL, risk cap, fee carry, and idempotent operations');

  const chatUser = randomUUID();
  sql(`
    select admin_schedule_initial_reward_policy_activation('${admin}',
      ((clock_timestamp() at time zone 'UTC')::date+3)::timestamp at time zone 'UTC','Activate fixture chat policy');
    alter table subscription_reward_policy_activation disable trigger reward_policy_activation_immutable;
    update subscription_reward_policy_activation set effective_at=((clock_timestamp() at time zone 'UTC')::date-10)::timestamp at time zone 'UTC';
    alter table subscription_reward_policy_activation enable trigger reward_policy_activation_immutable;
    alter table membership_reward_policy_versions disable trigger membership_reward_policy_immutable;
    update membership_reward_policy_versions set effective_at=((clock_timestamp() at time zone 'UTC')::date-10)::timestamp at time zone 'UTC'
      where effective_at<>subscription_reward_activation_sentinel();
    alter table membership_reward_policy_versions enable trigger membership_reward_policy_immutable;
    insert into auth.users(id,email,email_confirmed_at) values('${chatUser}','chat-fixture@example.test',now());
  `);
  const readAllowance = () => JSON.parse(sql(`select get_authoritative_chat_entitlements('${chatUser}')`));
  const freeAllowance = readAllowance();
  assert.equal(freeAllowance.dailyChatLimit, freeAllowance.freeDailyChatLimit);
  assert.ok(freeAllowance.remainingRewardSlots > 0);
  const regularSlots = freeAllowance.remainingRewardSlots;
  const requests = Array.from({length:regularSlots + 3}, () => randomUUID());
  const reserve = requestId => `select reserve_eligible_chat_request('${chatUser}','${requestId}',(now() at time zone 'UTC')::date)`;
  const complete = requestId => `select complete_eligible_chat_reward('${chatUser}','${requestId}',clock_timestamp())`;
  const reservations = await Promise.all(requests.map(reserve).map(parallelSql));
  const accepted = requests.filter((_, index) => reservations[index].ok);
  assert.equal(accepted.length, regularSlots);
  assert.equal(readAllowance().remainingRewardSlots, 0);
  const completionRace = await Promise.all([parallelSql(complete(accepted[0])), parallelSql(complete(accepted[0]))]);
  assert.ok(completionRace.every(result => result.ok && Number(result.stdout) > 0));
  assert.equal(completionRace[0].stdout, completionRace[1].stdout, 'retries report the committed credit');
  for (const requestId of accepted.slice(1)) sql(complete(requestId));
  const wallet = sql(`select available_diamonds from diamond_wallets where user_id='${chatUser}'`);
  assert.equal(Number(wallet), freeAllowance.dailyDiamondPotential);
  assert.equal(Number(sql(`select count(*) from eligible_chat_earning_events where user_id='${chatUser}'`)), regularSlots);
  assert.equal(JSON.parse(sql(reserve(accepted[0]))).state, 'completed');
  assert.throws(() => sql(reserve(randomUUID())), /Reward capacity exhausted/);
  const addPlan = tier => sql(`insert into user_subscriptions(user_id,plan_id,status,activated_at,expires_at,
      price_usdc_cents,daily_chat_limit_snapshot,diamonds_per_chat_snapshot,monthly_diamond_cap_snapshot)
    select '${chatUser}',id,'active',clock_timestamp(),clock_timestamp()+interval '1 day',
      price_usdc*100,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap from membership_plans where id='${tier}'`);
  let paidCredits = 0;
  for (const [index, tier] of ['starter','basic'].entries()) {
    addPlan(tier);
    const allowance = readAllowance();
    assert.equal(allowance.activeSubscriptions.length, index + 1);
    assert.equal(allowance.dailyChatLimit, freeAllowance.freeDailyChatLimit +
      allowance.activeSubscriptions.reduce((total, subscription) => total + subscription.dailyChatLimit, 0));
    assert.ok(allowance.activeSubscriptions.every(subscription => !Object.hasOwn(subscription, 'eligibleDiamondRate')));
    assert.ok(allowance.remainingRewardSlots > 0, 'an activated paid plan restores capacity even after the Free bucket is exhausted');
    const requestId = randomUUID();
    assert.equal(JSON.parse(sql(reserve(requestId))).claimed, true);
    const allocation = JSON.parse(sql(`select to_jsonb(a) from subscription_reward_allocations a where chat_request_id='${requestId}'`));
    assert.equal(allocation.bucket_type, 'paid');
    const credited = Number(sql(complete(requestId)));
    assert.equal(credited, allocation.diamonds);
    paidCredits += credited;
  }
  assert.equal(Number(sql(`select available_diamonds from diamond_wallets where user_id='${chatUser}'`)), Number(wallet) + paidCredits);
  sql(`update user_subscriptions set status='expired' where user_id='${chatUser}'`);
  assert.equal(readAllowance().dailyChatLimit, freeAllowance.freeDailyChatLimit);
  assert.equal(readAllowance().remainingRewardSlots, 0);
  assert.throws(() => sql(`select reserve_eligible_chat_request('${chatUser}','${randomUUID()}',(now() at time zone 'UTC')::date-1)`), /Invalid chat request/);
  console.log('PASS Free and combined paid allowance, activation and expiry, UTC enforcement, concurrent capacity, and exactly-once Diamond settlement');

  if (process.env.STAKE_SPIN_PROBABILITY === '1') {
    console.log('Probability simulation (500,000 independent PostgreSQL draws)');
    console.log('samples|none|regular|special|rare|D3|D4|D5|moon|crown|boost|gold|overlaps|initial payout|mean children|pool cost|player RTP');
    console.log(file('tests/sql/diamond_spin_probability.sql'));
  }
} finally {
  database = 'postgres';
  sql('drop database '+target);
}
