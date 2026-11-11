import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import assert from 'node:assert/strict';

if (process.env.FREE_POLICY_TEST_TARGET !== 'disposable-local-postgres') throw new Error('Set FREE_POLICY_TEST_TARGET=disposable-local-postgres. Only /tmp/free-policy-pg is permitted.');
const socket = '/tmp/free-policy-pg', user = userInfo().username;
const env = { PATH: process.env.PATH, HOME: process.env.HOME, PGCONNECT_TIMEOUT: '3' };
let database = 'postgres';
const args = () => ['-X', '-qAt', '-h', socket, '-p', '55479', '-U', user, '-d', database, '-v', 'ON_ERROR_STOP=1'];
const claims = `set request.jwt.claims='{"role":"service_role"}';`;
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const json = value => `${q(JSON.stringify(value))}::jsonb`;
function sql(query) {
  const result = spawnSync('/usr/bin/psql', [...args(), '-c', claims, '-c', query], { env, encoding: 'utf8', timeout: 30000 });
  if (result.error) throw result.error;
  if (result.status) throw new Error(result.stderr);
  return result.stdout.trim();
}
function file(path) { return sql(readFileSync(path, 'utf8')); }
function parallel(query) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/psql', [...args(), '-c', claims, '-c', query], { env });
    let out = '', error = '';
    child.stdout.on('data', data => out += data); child.stderr.on('data', data => error += data);
    child.on('error', reject); child.on('close', code => resolve({ ok: code === 0, out: out.trim(), error }));
  });
}
function rejects(query, pattern) { assert.throws(() => sql(query), pattern); }
assert.equal(sql('show data_directory'), '/tmp/free-policy-pg/data');
assert.equal(sql('show listen_addresses'), '');
const name = `free_policy_${randomUUID().replaceAll('-', '')}`;
sql(`create database ${name}`); database = name;
let checks = 0;
const pass = message => { console.log(`PASS: ${message}`); checks++; };
try {
  file('tests/sql/free_reward_policy_bootstrap.sql');
  const referral = readFileSync('supabase/migrations/202610300002_referrals.sql', 'utf8');
  sql(referral.slice(referral.indexOf('create or replace function public.record_eligible_chat_earning('), referral.indexOf('\n\ncreate or replace function public.settle_referral_rewards')));
  file('supabase/migrations/202611010008_subscription_reward_policy.sql');
  const before = sql('select jsonb_agg(jsonb_build_array(plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap,effective_at) order by id) from membership_reward_policy_versions');
  const cutoff = sql('select effective_at from subscription_reward_policy_activation');
  const admin = randomUUID(), other = randomUUID(), protectedUser = randomUUID();
  sql(`insert into auth.users(id) values(${q(admin)}),(${q(other)}),(${q(protectedUser)}); insert into admin_staff_roles values(${q(admin)},'super_admin'); insert into diamond_wallets values(${q(protectedUser)},900,100,30,now()); insert into withdrawals(user_id,amount,status) values(${q(protectedUser)},100,'pending');`);
  sql(`insert into user_subscriptions(user_id,plan_id,status,activated_at,expires_at,earned_diamonds,price_usdc_cents,daily_chat_limit_snapshot,diamonds_per_chat_snapshot,monthly_diamond_cap_snapshot) values(${q(protectedUser)},'starter','expired',clock_timestamp()-interval '60 days',clock_timestamp()-interval '30 days',123,300,19,1,570); insert into chat_reward_requests(user_id,chat_request_id,utc_date,status,reward_diamonds,free_reward,created_at,completed_at) values(${q(protectedUser)},${q(randomUUID())},current_date-45,'completed',5,true,clock_timestamp()-interval '45 days',clock_timestamp()-interval '45 days')`);
  const protectedSnapshot=()=>sql(`select jsonb_build_array((select to_jsonb(w) from diamond_wallets w where user_id=${q(protectedUser)}),(select jsonb_agg(to_jsonb(w)) from withdrawals w),(select jsonb_agg(to_jsonb(s)) from user_subscriptions s where user_id=${q(protectedUser)}),(select jsonb_agg(to_jsonb(c)) from chat_reward_requests c where user_id=${q(protectedUser)}))`);
  const financialSnapshot=protectedSnapshot();
  file('supabase/migrations/202611110002_configurable_free_reward_policy.sql');
  assert.equal(protectedSnapshot(),financialSnapshot);
  assert.equal(sql('select jsonb_agg(jsonb_build_array(plan_id,daily_chat_slots,daily_diamond_budget,thirty_day_diamond_cap,effective_at) order by id) from membership_reward_policy_versions'), before);
  assert.equal(sql('select effective_at from subscription_reward_policy_activation'), cutoff);
  assert.equal(sql('select count(*) from membership_reward_policy_schedules'), '0');
  pass('migration installs capability without scheduling, activation, or changing reward values');
  assert.equal(sql(`with cases as (
    select slots,budget,used,remaining from generate_series(1,8) slots cross join generate_series(1,30) budget
      cross join lateral generate_series(0,slots) used cross join generate_series(0,30) remaining
  ) select count(*) from cases c where reward_slots_remaining(slots,budget,used,remaining)<>(
    select count(*) from (select cost,coalesce(sum(cost) over(order by ordinal rows between unbounded preceding and 1 preceding),0) previous
      from (select ordinal,budget/slots+case when ordinal<=mod(budget,slots) then 1 else 0 end cost
        from generate_series(used+1,slots) ordinal) distribution) expanded where previous<remaining and cost>0
  )`),'0');
  pass('remaining slot counts match independent quotient/remainder expansion across 40,920 bucket states');
  const state = () => JSON.parse(sql(`select admin_reward_policy_state(${q(admin)})`));
  const activeRows = () => state().rewardPolicies.filter(row => row.lifecycle === 'active');
  const drafts = rows => rows.map(row => ({ planId: row.plan_id, dailyChatSlots: row.daily_chat_slots, dailyDiamondBudget: row.daily_diamond_budget, thirtyDayDiamondCap: row.thirty_day_diamond_cap }));
  const base = rows => Object.fromEntries(rows.map(row => [row.plan_id, String(row.id)]));
  const date = days => sql(`select (date_trunc('day',clock_timestamp() at time zone 'UTC')+interval '${days} days') at time zone 'UTC'`);
  const publish = (rows, values, when = date(3), id = randomUUID(), actor = admin) => `select admin_publish_subscription_reward_policy(${q(actor)},${json(values)},'Reviewed Free policy change',${q(when)},${json(base(rows))},${q(id)})`;
  const sentinelRows = state().rewardPolicies;
  rejects(publish(sentinelRows, drafts(sentinelRows)), /Initial reward policy must be active/);
  rejects(`select admin_schedule_initial_reward_policy_activation(${q(admin)},${q(date(1))},'Initial policy review')`, /at least one full day/);
  sql(`select admin_schedule_initial_reward_policy_activation(${q(admin)},${q(date(2))},'Initial policy review')`);
  assert.equal(state().policies.some(row => row.effective_at <= state().serverTime), false);
  assert.equal(sql("select count(*) from admin_audit_logs where action_type='reward_policy_initial_scheduled'"), '1');
  // Simulated DB clock advancement, only inside this disposable test database.
  sql(`alter table subscription_reward_policy_activation disable trigger reward_policy_activation_immutable; update subscription_reward_policy_activation set effective_at=${q(date(-5))}; alter table subscription_reward_policy_activation enable trigger reward_policy_activation_immutable; alter table membership_reward_policy_versions disable trigger membership_reward_policy_immutable; update membership_reward_policy_versions set effective_at=${q(date(-5))} where effective_at<>subscription_reward_activation_sentinel(); alter table membership_reward_policy_versions enable trigger membership_reward_policy_immutable;`);
  pass('inactive compatibility, explicit initial scheduling, UTC lead time, and initial audit');
  let rows = activeRows();
  const addUser = () => { const id = randomUUID(); sql(`insert into auth.users values(${q(id)}); insert into diamond_wallets(user_id,available_diamonds) values(${q(id)},1000)`); return id; };
  const entitlements = id => JSON.parse(sql(`select get_authoritative_chat_entitlements(${q(id)})`));
  const reserve = (id, request = randomUUID()) => { sql(`select reserve_eligible_chat_request(${q(id)},${q(request)},(clock_timestamp() at time zone 'UTC')::date)`); return request; };
  const complete = (id, request) => sql(`select complete_eligible_chat_reward(${q(id)},${q(request)},clock_timestamp())`);
  const earn = (id, count) => { for (let i = 0; i < count; i++) complete(id, reserve(id)); };
  const partialUser = addUser(); earn(partialUser, 3);
  const oldUser = addUser(); earn(oldUser, 10);
  assert.equal(entitlements(oldUser).dailyChatLimit, 10); assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(oldUser)}`), '1010');
  rejects(`select reserve_eligible_chat_request(${q(oldUser)},${q(randomUUID())},(clock_timestamp() at time zone 'UTC')::date)`, /Reward capacity exhausted/);
  const values = drafts(rows).map(row => row.planId === 'free' ? { ...row, dailyChatSlots: 7, dailyDiamondBudget: 7, thirtyDayDiamondCap: 210 } : row);
  rejects(publish(rows, values, date(-1)), /UTC midnight/);
  rejects(publish(rows, values, sql(`select ${q(date(3))}::timestamptz+interval '1 hour'`)), /UTC midnight/);
  rejects(publish(rows, values.map(row => row.planId === 'free' ? { ...row, dailyChatSlots: 0 } : row)), /Invalid reward policy/);
  rejects(publish(rows, values.map(row => row.planId === 'basic' ? { ...row, dailyDiamondBudget: 23, thirtyDayDiamondCap: 690 } : row)), /Paid reward buckets/);
  rejects(publish(rows, values, date(3), randomUUID(), other), /Super admin/);
  const staleRows = rows.map(row => ({ ...row, id: row.id + 100000 }));
  rejects(publish(staleRows, values), /Stale reward policy/);
  const publicationId = randomUUID();
  const publication = await Promise.all([parallel(publish(rows, values, date(3), publicationId)), parallel(publish(rows, values, date(3)))]);
  assert.equal(publication.filter(result => result.ok).length, 1);
  const schedule = state().schedules.find(row => row.lifecycle === 'scheduled');
  assert.equal(sql(`select count(*) from membership_reward_policy_versions where schedule_id=${q(schedule.id)}`), '6');
  assert.equal(entitlements(addUser()).dailyChatLimit, 10);
  const boundaryUser = addUser();
  assert.equal(sql(`select slots from subscription_reward_buckets(${q(boundaryUser)},${q(schedule.effective_at)}::timestamptz::date,'00000000-0000-0000-0000-000000000000',${q(schedule.effective_at)}::timestamptz-interval '1 microsecond') where bucket_type='free'`),'10');
  assert.equal(sql(`select slots from subscription_reward_buckets(${q(boundaryUser)},${q(schedule.effective_at)}::timestamptz::date,'00000000-0000-0000-0000-000000000000',${q(schedule.effective_at)}) where bucket_type='free'`),'7');
  pass('Free 10 before activation, unchanged paid values, stale forms, concurrent publication, and atomic six-tier scheduling');
  const saved = JSON.parse(sql(`select policies from membership_reward_policy_schedules where id=${q(schedule.id)}`));
  const savedExpected = JSON.parse(sql(`select expected_versions from membership_reward_policy_schedules where id=${q(schedule.id)}`));
  const retry = `select admin_publish_subscription_reward_policy(${q(admin)},${json(saved)},'Reviewed Free policy change',${q(schedule.effective_at)},${json(savedExpected)},${q(schedule.id)})`;
  assert.equal(JSON.parse(sql(retry)).duplicate, true);
  assert.equal(sql("select count(*) from admin_audit_logs where action_type='reward_policy_scheduled'"), '1');
  sql(`select admin_cancel_subscription_reward_policy(${q(admin)},${q(schedule.id)},'Cancel reviewed schedule'); select admin_cancel_subscription_reward_policy(${q(admin)},${q(schedule.id)},'Cancel reviewed schedule')`);
  assert.equal(sql(`select count(*) from membership_reward_policy_versions where schedule_id=${q(schedule.id)}`), '6');
  assert.equal(sql("select count(*) from admin_audit_logs where action_type='reward_policy_cancelled'"), '1');
  assert.equal(sql(`select slots from subscription_reward_buckets(${q(oldUser)},(clock_timestamp() at time zone 'UTC')::date,'00000000-0000-0000-0000-000000000000',${q(date(4))}) where bucket_type='free'`), '10');
  rejects(`update membership_plans set price_usdc=1 where id='free'`, /free_price_zero/);
  rejects(`select admin_publish_membership_plan_version(${q(admin)},'free',0,7,1,210,'Unscheduled bypass')`, /scheduled reward policy/);
  rejects(`select admin_publish_membership_plan_version(${q(admin)},'basic',5,11,2,660,'Change via prices')`, /cannot change reward settings/);
  rejects(`update membership_reward_policy_versions set daily_chat_slots=8 where plan_id='free'`, /immutable/);
  rejects(`set role authenticated; select admin_reward_policy_state(${q(admin)})`, /permission denied/);
  for(const table of ['membership_reward_policy_schedules','membership_reward_policy_cancellations','reward_policy_activation_audits','membership_reward_policy_eligible_versions','subscription_reward_allocations']) {
    rejects(`set role authenticated; select * from ${table}`, /permission denied/);
  }
  assert.equal(sql(`set role service_role; select (get_authoritative_chat_entitlements(${q(oldUser)})->>'policyActive')::boolean`),'t');
  rejects(`set role service_role; insert into membership_reward_policy_schedules(id,effective_at,created_by,change_reason,expected_versions,policies) values(${q(randomUUID())},${q(date(3))},${q(admin)},'Bypass attempt','{}','[]')`, /permission denied/);
  pass('idempotent retries, immutable cancellation history, cancelled selection exclusion, and role/grant protection');
  const reductionId = randomUUID(); sql(publish(rows, values, date(4), reductionId));
  sql(`alter table membership_reward_policy_versions disable trigger membership_reward_policy_immutable; alter table membership_reward_policy_schedules disable trigger reward_schedule_immutable; update membership_reward_policy_versions set effective_at=${q(date(0))} where schedule_id=${q(reductionId)}; update membership_reward_policy_schedules set effective_at=${q(date(0))} where id=${q(reductionId)}; alter table membership_reward_policy_versions enable trigger membership_reward_policy_immutable; alter table membership_reward_policy_schedules enable trigger reward_schedule_immutable;`);
  const newUser = addUser(); assert.equal(entitlements(newUser).dailyChatLimit, 7); assert.equal(entitlements(newUser).freeRemainingThirtyDayCapacity, 210);
  earn(newUser, 7); assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(newUser)}`), '1007');
  assert.equal(entitlements(oldUser).remainingRewardSlots, 0);
  assert.equal(entitlements(partialUser).remainingRewardSlots,4); earn(partialUser,4);
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(partialUser)}`),'1007');
  sql('select record_reward_policy_activations(); select record_reward_policy_activations()');
  assert.equal(sql(`select count(*) from reward_policy_activation_audits where effective_at=${q(date(0))}`), '1');
  rejects(`select admin_cancel_subscription_reward_policy(${q(admin)},${q(reductionId)},'Cancel active change')`, /active policy cannot/);
  pass('Free 7/7/210 after DB-time activation, consumed daily slots retained, and one activation audit');
  for (const earned of [50, 209, 210, 211, 300]) {
    const id = addUser();
    sql(`insert into chat_reward_requests(user_id,chat_request_id,utc_date,status,reward_diamonds,free_reward,created_at,completed_at) values(${q(id)},${q(randomUUID())},current_date-2,'completed',${earned},true,clock_timestamp()-interval '6 days',clock_timestamp()-interval '2 days')`);
    const remaining = entitlements(id);
    assert.equal(remaining.freeRemainingThirtyDayCapacity, Math.max(0, 210 - earned));
    if (earned < 210) { earn(id, Math.min(7,210-earned)); assert.equal(entitlements(id).remainingRewardSlots, 0); }
    else { assert.equal(remaining.freeRollingCapReached, true); assert.ok(remaining.freeNextEligibleAt); }
    rejects(`select reserve_eligible_chat_request(${q(id)},${q(randomUUID())},(clock_timestamp() at time zone 'UTC')::date)`, earned === 50 ? /Reward capacity exhausted/ : /Free rolling reward cap reached/);
  }
  const stacked = addUser();
  for (const tier of ['starter','basic','pro']) sql(`insert into user_subscriptions(user_id,plan_id,status,activated_at,expires_at) values(${q(stacked)},${q(tier)},'active',clock_timestamp()-interval '1 day',clock_timestamp()+interval '29 days')`);
  assert.equal(entitlements(stacked).dailyChatLimit, 56); earn(stacked, 56);
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(stacked)}`), '1124');
  assert.equal(sql(`select count(*) from subscription_reward_allocations where user_id=${q(stacked)} and bucket_type='free'`), '7');
  assert.equal(entitlements(stacked).remainingRewardSlots, 0);
  pass('rolling history below/equal/above 210, shared Free once across three paid plans, exact budgets and interleaving');
  const paid = addUser();
  sql(`insert into chat_reward_requests(user_id,chat_request_id,utc_date,status,reward_diamonds,free_reward,created_at,completed_at) values(${q(paid)},${q(randomUUID())},current_date-2,'completed',210,true,clock_timestamp()-interval '6 days',clock_timestamp()-interval '2 days'); insert into user_subscriptions(user_id,plan_id,status,activated_at,expires_at) values(${q(paid)},'basic','active',clock_timestamp()-interval '1 day',clock_timestamp()+interval '29 days'); insert into referral_relationships values(${q(admin)},${q(paid)},'active')`);
  assert.equal(entitlements(paid).remainingRewardSlots, 11); earn(paid, 11);
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(paid)}`), '1022');
  assert.equal(sql(`select sum(eligible_source_diamonds) from referral_commission_events where referred_user_id=${q(paid)}`), '22');
  assert.equal(sql(`select count(*) from subscription_reward_allocations where user_id=${q(paid)} and bucket_type='free'`), '0');
  const expired = addUser();
  sql(`insert into user_subscriptions(user_id,plan_id,status,activated_at,expires_at) values(${q(expired)},'basic','active',clock_timestamp()-interval '31 days',clock_timestamp()-interval '1 day')`);
  assert.equal(entitlements(expired).dailyChatLimit, 7);
  pass('paid rewards stay independently available above the Free cap, actual-earning referrals, expired paid buckets excluded');
  const concurrent = addUser(), requests = Array.from({ length: 14 }, () => randomUUID());
  const reservations = await Promise.all(requests.map(id => parallel(`select reserve_eligible_chat_request(${q(concurrent)},${q(id)},(clock_timestamp() at time zone 'UTC')::date)`)));
  assert.equal(reservations.filter(result => result.ok).length, 7);
  const accepted = requests.filter((_, index) => reservations[index].ok);
  const completions = await Promise.all(accepted.flatMap(id => [1,2].map(() => parallel(`select complete_eligible_chat_reward(${q(concurrent)},${q(id)},clock_timestamp())`))));
  assert.ok(completions.every(result => result.ok));
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(concurrent)}`), '1007');
  assert.equal(sql(`select count(*) from eligible_chat_earning_events where user_id=${q(concurrent)}`), '7');
  pass('14 concurrent requests admit exactly 7; duplicate concurrent completions mint once');
  const retryUser = addUser(), pending = reserve(retryUser);
  sql(`select release_eligible_chat_request(${q(retryUser)},${q(pending)})`); reserve(retryUser, pending); complete(retryUser, pending);
  assert.equal(sql(`select count(*) from subscription_reward_allocations where user_id=${q(retryUser)}`), '1');
  const staleUser = addUser(); const staleRequest = reserve(staleUser);
  sql(`update subscription_reward_allocations set assigned_at=clock_timestamp()-interval '3 minutes' where chat_request_id=${q(staleRequest)}; update chat_reward_requests set created_at=clock_timestamp()-interval '3 minutes' where chat_request_id=${q(staleRequest)}`);
  assert.equal(entitlements(staleUser).remainingRewardSlots,7);
  reserve(staleUser,staleRequest); complete(staleUser,staleRequest);
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(staleUser)}`),'1001');
  const midnight = randomUUID();
  sql(`insert into chat_reward_requests(user_id,chat_request_id,utc_date) values(${q(retryUser)},${q(midnight)},(clock_timestamp() at time zone 'UTC')::date-1)`);
  rejects(`select complete_eligible_chat_reward(${q(retryUser)},${q(midnight)},clock_timestamp())`, /Valid pending chat reservation/);
  sql(`select release_eligible_chat_request(${q(retryUser)},${q(midnight)})`); reserve(retryUser, midnight); complete(retryUser, midnight);
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(retryUser)}`), '1002');
  pass('released allocations retry safely and crossing UTC midnight cannot credit the old-day reservation');
  rows = activeRows();
  sql("create function reject_policy_audit() returns trigger language plpgsql as $$ begin if new.action_type='reward_policy_scheduled' then raise exception 'Simulated audit failure'; end if; return new; end $$; create trigger reject_policy_audit before insert on admin_audit_logs for each row execute function reject_policy_audit()");
  const countBefore = sql('select count(*) from membership_reward_policy_versions');
  rejects(publish(rows, drafts(rows), date(6)), /Simulated audit failure/);
  assert.equal(sql('select count(*) from membership_reward_policy_versions'), countBefore);
  assert.equal(sql(`select count(*) from membership_reward_policy_schedules where effective_at=${q(date(6))}`), '0');
  sql('drop trigger reject_policy_audit on admin_audit_logs');
  assert.equal(protectedSnapshot(), financialSnapshot);
  pass('audit failure rolls publication back atomically; protected balances, reserves, burns and withdrawals remain identical');
  console.log(`All ${checks} isolated PostgreSQL scenario groups passed.`);
} finally {
  database = 'postgres'; sql(`drop database ${name} with (force)`);
}
