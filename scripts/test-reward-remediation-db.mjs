import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// No URLs, dotenv, production credentials, host mounts or published ports accepted.
if (process.env.REWARD_REMEDIATION_TEST_TARGET !== 'disposable-docker-postgres') throw new Error('Set REWARD_REMEDIATION_TEST_TARGET=disposable-docker-postgres');
const container = `reward-remediation-${randomUUID()}`;
const env = { PATH: process.env.PATH, HOME: process.env.HOME };
const run = (args, input) => {
  const r = spawnSync('docker', args, { input, env, encoding: 'utf8', timeout: 60000, maxBuffer: 4e6 });
  if (r.error) throw r.error;
  if (r.status) throw new Error(r.stderr);
  return r.stdout.trim();
};
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const json = value => `${q(JSON.stringify(value))}::jsonb`;
const claims = value => `set request.jwt.claims=${q(JSON.stringify(value))};`;
const service = claims({ role: 'service_role' });
const args = ['exec', '-i', container, 'psql', '-XqAt', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'];
const sql = query => run(args, service + query);
const file = path => sql(readFileSync(path, 'utf8'));
const parallel = query => new Promise((resolve, reject) => {
  const p = spawn('docker', args, { env }); let out = '', error = '';
  p.stdout.on('data', d => out += d); p.stderr.on('data', d => error += d);
  p.on('error', reject); p.on('close', code => resolve({ ok: code === 0, out: out.trim(), error }));
  p.stdin.end(service + query);
});
const rejects = (query, pattern) => assert.throws(() => sql(query), pattern);
let checks = 0;
const pass = label => { checks++; console.log(`PASS: ${label}`); };
const id = () => randomUUID();
const actor = id(), ordinary = id(), moderator = id(), protectedUser = id();
const actorClaims = (user = actor, aal = 'aal2', exp = Math.floor(Date.now()/1000)+3600) => claims({ role: 'authenticated', sub: user, aal, exp });
const asActor = query => `set role authenticated;${actorClaims()}${query};reset role;`;
const date = days => sql(`select (date_trunc('day',clock_timestamp() at time zone 'UTC')+interval '${days} days') at time zone 'UTC'`);
const addUser = () => { const user = id(); sql(`insert into auth.users(id,email_confirmed_at) values(${q(user)},now());insert into diamond_wallets(user_id,available_diamonds) values(${q(user)},0)`); return user; };
const reserve = (user, request = id()) => { sql(`select reserve_eligible_chat_request(${q(user)},${q(request)},(clock_timestamp() at time zone 'UTC')::date)`); return request; };
const complete = (user, request) => Number(sql(`select complete_eligible_chat_reward(${q(user)},${q(request)},clock_timestamp())`));
const release = (user, request) => sql(`select release_eligible_chat_request(${q(user)},${q(request)})`);
const entitlement = user => JSON.parse(sql(`select get_authoritative_chat_entitlements(${q(user)})`));
const paid = (user, tier, earned = 0) => sql(`insert into user_subscriptions(user_id,plan_id,status,activated_at,expires_at,earned_diamonds) values(${q(user)},${q(tier)},'active',clock_timestamp()-interval '1 day',clock_timestamp()+interval '29 days',${earned}) returning id`);
const earnings = (referrer, amount, days = 3) => {
  const user = addUser(), request = id();
  sql(`insert into referral_relationships(referrer_user_id,referred_user_id,referral_code_used) values(${q(referrer)},${q(user)},'fixture');select record_eligible_chat_earning(${q(user)},${q(request)},${amount},'fixture:'||${q(request)},clock_timestamp()-interval '${days} days')`);
  return request;
};
const settle = days => `select settle_referral_rewards((clock_timestamp() at time zone 'UTC')::date-${days})`;
try {
  run(['run', '--rm', '-d', '--name', container, '--network', 'none', '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16-alpine', '-c', "listen_addresses="]);
  let ready = false;
  for (let i = 0; i < 50; i++) {
    const r = spawnSync('docker', ['exec', container, 'pg_isready', '-U', 'postgres'], { env, encoding: 'utf8' });
    if (r.status === 0) { ready = true; break; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, 'disposable PostgreSQL must start');
  file('tests/sql/free_reward_policy_bootstrap.sql');
  sql(`alter table auth.users add email_confirmed_at timestamptz default now();
    create function auth.uid() returns uuid language sql stable as $$select nullif(auth.jwt()->>'sub','')::uuid$$;
    grant usage on schema auth to authenticated;
    create function admin_user_is_restricted(uuid) returns boolean language sql as $$select false$$;
    create function prevent_admin_audit_mutation() returns trigger language plpgsql as $$begin raise exception 'Immutable audit record';end$$;
    create table admin_platform_settings(setting_key text,setting_value jsonb);
    insert into admin_platform_settings values('maintenance','{"enabled":false}');
    drop table referral_commission_events,referral_relationships,eligible_chat_earning_events;
    alter table withdrawals add completed_at timestamptz,add verified_payout_signature text;
    create table withdrawal_wallet_ledger(withdrawal_id uuid,event_type text,burned_delta bigint);
    create table prediction_fee_burns(amount bigint);create table diamond_flip_ledger(burned_delta bigint);
    create table admin_reward_adjustments(adjustment_type text,diamond_delta bigint)`);
  const referrals = readFileSync('supabase/migrations/202610300002_referrals.sql', 'utf8');
  sql(referrals.slice(referrals.indexOf('create table if not exists public.referral_profiles'), referrals.indexOf('-- Create immutable, human-readable codes')));
  sql(referrals.slice(referrals.indexOf('create or replace function public.record_eligible_chat_earning('), referrals.indexOf('\n\ncreate or replace function public.settle_referral_rewards')));
  file('supabase/migrations/202611010001_referral_reward_claims.sql');
  file('supabase/migrations/202611010006_restrict_referral_claims.sql');
  file('supabase/migrations/202611010008_subscription_reward_policy.sql');
  file('supabase/migrations/202611110002_configurable_free_reward_policy.sql');
  sql(`insert into auth.users(id) values(${q(actor)}),(${q(ordinary)}),(${q(moderator)}),(${q(protectedUser)});
    insert into admin_staff_roles values(${q(actor)},'super_admin'),(${q(moderator)},'moderator');
    insert into diamond_wallets values(${q(protectedUser)},900,100,30,now());
    insert into withdrawals(user_id,amount,status) values(${q(protectedUser)},100,'pending');
    insert into user_subscriptions(user_id,plan_id,status,activated_at,expires_at,earned_diamonds,price_usdc_cents,daily_chat_limit_snapshot,diamonds_per_chat_snapshot,monthly_diamond_cap_snapshot)
      values(${q(protectedUser)},'basic','expired',now()-interval '60 days',now()-interval '30 days',123,500,16,2,960);
    insert into chat_reward_requests(user_id,chat_request_id,utc_date,status,reward_diamonds,free_reward,created_at,completed_at)
      values(${q(protectedUser)},${q(id())},current_date-45,'completed',5,true,now()-interval '45 days',now()-interval '45 days')`);
  const protectedSnapshot = () => sql(`select jsonb_build_array((select to_jsonb(w) from diamond_wallets w where user_id=${q(protectedUser)}),(select jsonb_agg(to_jsonb(w)) from withdrawals w where user_id=${q(protectedUser)}),(select jsonb_agg(to_jsonb(p) order by id) from membership_reward_policy_versions p),(select jsonb_agg(to_jsonb(s)) from membership_reward_policy_schedules s),(select to_jsonb(a) from subscription_reward_policy_activation a),(select jsonb_agg(to_jsonb(s)) from user_subscriptions s where user_id=${q(protectedUser)}),(select jsonb_agg(to_jsonb(r)) from chat_reward_requests r where user_id=${q(protectedUser)}))`);
  const before = protectedSnapshot();
  // Deterministically widen the old SELECT/UPDATE race without changing its algorithm.
  const oldReferrer = addUser(); earnings(oldReferrer, 100);
  sql(`create function pause_old_referral_update() returns trigger language plpgsql as $$begin perform pg_sleep(0.5);return new;end$$;
    create trigger pause_old_referral_update before update on referral_commission_events for each row execute function pause_old_referral_update()`);
  const oldResults = await Promise.all([parallel(settle(2)), parallel(settle(1))]);
  assert.ok(oldResults.every(r => r.ok), JSON.stringify(oldResults));
  assert.equal(sql(`select sum(diamonds) from referral_reward_ledger where referrer_user_id=${q(oldReferrer)}`), '20');
  sql('drop trigger pause_old_referral_update on referral_commission_events');
  pass('F3 reproduced on old SQL: 100 source diamonds yielded 20 commission diamonds under cross-date concurrency');
  const oldLedger = sql(`select jsonb_agg(to_jsonb(l) order by id) from referral_reward_ledger l`);
  for (const migration of ['202611110003_reward_policy_mfa.sql','202611110004_referral_settlement_sources.sql','202611110005_released_reward_capacity.sql','202611110006_historical_diamond_mint_totals.sql']) file(`supabase/migrations/${migration}`);
  assert.equal(protectedSnapshot(), before);
  assert.equal(sql(`select jsonb_agg(to_jsonb(l) order by id) from referral_reward_ledger l`), oldLedger);
  pass('all four additive migrations preserve policy/schedule, wallet/reserve/burn, pending withdrawal and existing referral ledger snapshots');

  const scheduleInitial = `select admin_schedule_initial_reward_policy_activation(${q(actor)},${q(date(3))},'Isolated reviewed initial policy')`;
  for (const user of [actor, moderator, ordinary]) for (const aal of ['aal1', 'aal2']) {
    if (user === actor && aal === 'aal2') continue;
    rejects(`set role authenticated;${actorClaims(user, aal)}${scheduleInitial}`, /MFA session required|Super admin required/);
  }
  rejects(`set role authenticated;${actorClaims(actor, 'aal2', 1)}${scheduleInitial}`, /Unexpired session/);
  rejects(`set role anon;${scheduleInitial}`, /permission denied/);
  rejects(`set role service_role;${scheduleInitial}`, /permission denied/);
  rejects(`set role authenticated;${actorClaims()}select admin_schedule_initial_reward_policy_activation_internal(${q(actor)},${q(date(3))},'Bypass attempt')`, /permission denied/);
  rejects(`set role authenticated;${actorClaims()}select reward_policy_mfa_context(${q(actor)})`, /permission denied/);
  assert.equal(sql(asActor(scheduleInitial)), date(3));
  assert.equal(sql(`set role authenticated;${actorClaims()}begin;select admin_publish_membership_plan_version(${q(actor)},'basic',5,16,2,960,'Price authorization test');select auth.jwt()->>'aal';rollback;`).split('\n').at(-1), 'aal2');
  pass('F1 actual SQL roles: MFA/actor/expiry enforcement, denied service/internal bypass, successful MFA initial scheduling and claims restoration');
  // Advance only disposable fixtures; never set a production effective date.
  sql(`alter table subscription_reward_policy_activation disable trigger reward_policy_activation_immutable;
    update subscription_reward_policy_activation set effective_at=${q(date(-5))};
    alter table subscription_reward_policy_activation enable trigger reward_policy_activation_immutable;
    alter table membership_reward_policy_versions disable trigger membership_reward_policy_immutable;
    update membership_reward_policy_versions set effective_at=${q(date(-5))} where effective_at<>subscription_reward_activation_sentinel();
    alter table membership_reward_policy_versions enable trigger membership_reward_policy_immutable`);
  const rows = JSON.parse(sql(`select (admin_reward_policy_state(${q(actor)}))->'rewardPolicies'`)).filter(r => r.lifecycle === 'active');
  const policies = rows.map(r => ({ planId:r.plan_id,dailyChatSlots:r.plan_id==='free'?7:r.daily_chat_slots,dailyDiamondBudget:r.plan_id==='free'?7:r.daily_diamond_budget,thirtyDayDiamondCap:r.plan_id==='free'?210:r.thirty_day_diamond_cap }));
  const base = Object.fromEntries(rows.map(r => [r.plan_id,String(r.id)]));
  let schedule = id();
  const publish = request => `select admin_publish_subscription_reward_policy(${q(actor)},${json(policies)},'Isolated reviewed Free change',${q(date(4))},${json(base)},${q(request)})`;
  rejects(`set role authenticated;${actorClaims(actor,'aal1')}${publish(id())}`, /MFA session required/);
  const contenders=[schedule,id()];
  const publications=await Promise.all(contenders.map(request=>parallel(asActor(publish(request)))));
  assert.equal(publications.filter(r=>r.ok).length,1,JSON.stringify(publications));
  schedule=contenders[publications.findIndex(r=>r.ok)];
  assert.equal(sql(`select count(*) from membership_reward_policy_versions where schedule_id=${q(schedule)}`),'6');
  assert.equal(entitlement(addUser()).dailyChatLimit,10);
  rejects(`set role authenticated;${actorClaims(actor,'aal1')}select admin_cancel_subscription_reward_policy(${q(actor)},${q(schedule)},'Denied cancellation')`, /MFA session required/);
  sql(asActor(`select admin_cancel_subscription_reward_policy(${q(actor)},${q(schedule)},'Isolated cancellation test')`));
  assert.equal(entitlement(addUser()).dailyChatLimit,10);
  const publicationSnapshot=sql('select jsonb_build_array((select count(*) from membership_reward_policy_versions),(select count(*) from membership_reward_policy_schedules))');
  sql(`create function reject_policy_publication_audit() returns trigger language plpgsql as $$begin if new.action_type='reward_policy_scheduled' then raise exception 'Simulated policy audit failure';end if;return new;end$$;create trigger reject_policy_publication_audit before insert on admin_audit_logs for each row execute function reject_policy_publication_audit()`);
  rejects(asActor(publish(id()).replace(q(date(4)),q(date(6)))),/Simulated policy audit failure/);
  assert.equal(sql('select jsonb_build_array((select count(*) from membership_reward_policy_versions),(select count(*) from membership_reward_policy_schedules))'),publicationSnapshot);
  sql('drop trigger reject_policy_publication_audit on admin_audit_logs');
  const activeSchedule = id(); sql(asActor(publish(activeSchedule).replace(q(date(4)),q(date(5)))));
  sql(`alter table membership_reward_policy_versions disable trigger membership_reward_policy_immutable;alter table membership_reward_policy_schedules disable trigger reward_schedule_immutable;
    update membership_reward_policy_versions set effective_at=${q(date(0))} where schedule_id=${q(activeSchedule)};
    update membership_reward_policy_schedules set effective_at=${q(date(0))} where id=${q(activeSchedule)};
    alter table membership_reward_policy_versions enable trigger membership_reward_policy_immutable;alter table membership_reward_policy_schedules enable trigger reward_schedule_immutable`);
  assert.equal(entitlement(addUser()).dailyChatLimit,7);
  pass('MFA concurrent publication/cancellation, audit-failure rollback, no early reduction, cancelled exclusion, and active 7/7/210 fixture selection');

  for (const tier of ['starter','basic','pro','business','elite']) {
    const budget = { starter:9,basic:22,pro:86,business:310,elite:660 }[tier];
    for (const pattern of ['none','first','middle','last','multiple']) {
      const user = addUser(); paid(user,tier);
      const nominal = entitlement(user).dailyChatLimit;
      sql(`do $$begin for i in 1..${nominal} loop perform reserve_eligible_chat_request(${q(user)},gen_random_uuid(),current_date);end loop;end$$`);
      const requests = JSON.parse(sql(`select jsonb_agg(chat_request_id order by created_at,chat_request_id) from chat_reward_requests where user_id=${q(user)}`));
      const allocations = JSON.parse(sql(`select jsonb_agg(to_jsonb(a) order by bucket_ordinal) from subscription_reward_allocations a where user_id=${q(user)} and bucket_type='paid'`));
      const positions = pattern==='none'?[]:pattern==='first'?[0]:pattern==='middle'?[Math.floor(allocations.length/2)]:pattern==='last'?[allocations.length-1]:[0,Math.floor(allocations.length/2),allocations.length-1];
      const released = new Set(positions.map(i=>allocations[i].chat_request_id));
      if(released.size)sql([...released].map(request=>`select release_eligible_chat_request(${q(user)},${q(request)});`).join('\n'));
      // Complete existing allocations out of order before retrying failed generation.
      sql(`do $$declare request uuid;begin foreach request in array array[${requests.filter(r=>!released.has(r)).reverse().map(q).join(',')}]::uuid[] loop perform complete_eligible_chat_reward(${q(user)},request,clock_timestamp());end loop;end$$`);
      const completedSnapshot = sql(`select jsonb_agg(to_jsonb(a) order by id) from subscription_reward_allocations a where user_id=${q(user)} and status='completed'`);
      if(released.size)sql(`do $$declare request uuid;begin foreach request in array array[${[...released].map(q).join(',')}]::uuid[] loop perform reserve_eligible_chat_request(${q(user)},request,current_date);perform complete_eligible_chat_reward(${q(user)},request,clock_timestamp());end loop;end$$`);
      assert.equal(sql(`select sum(diamonds) from chat_reward_ledger where user_id=${q(user)}`),String(budget),`${tier}/${pattern}`);
      assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(user)}`),String(budget+7));
      assert.equal(entitlement(user).remainingRewardSlots,0);
      assert.equal(sql(`select jsonb_agg(to_jsonb(a) order by id) from subscription_reward_allocations a where user_id=${q(user)} and status='completed' and chat_request_id not in (${[...released].map(q).join(',')||q('00000000-0000-0000-0000-000000000000')})`),completedSnapshot);
      assert.equal(complete(user, requests.find(r=>!released.has(r))), Number(sql(`select reward_diamonds from chat_reward_requests where user_id=${q(user)} and chat_request_id=${q(requests.find(r=>!released.has(r)))}`)));
    }
  }
  pass('F2: all five paid tiers, no/first/middle/last/multiple releases, reverse completion, same-ID retries, exact budgets and completed-row preservation');
  const concurrent = addUser(); paid(concurrent,'pro');
  const first = Array.from({length:12},()=>reserve(concurrent));
  const races = await Promise.all([...first.slice(0,6).map(r=>parallel(`select release_eligible_chat_request(${q(concurrent)},${q(r)})`)),...Array.from({length:12},()=>parallel(`select reserve_eligible_chat_request(${q(concurrent)},${q(id())},current_date)`))]);
  assert.ok(races.every(r=>r.ok),JSON.stringify(races));
  let accepted = JSON.parse(sql(`select jsonb_agg(chat_request_id) from chat_reward_requests where user_id=${q(concurrent)} and status='reserved'`));
  for(const r of accepted) complete(concurrent,r);
  while(entitlement(concurrent).remainingRewardSlots>0) complete(concurrent,reserve(concurrent));
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(concurrent)}`),'93');
  const ledgerCount = sql(`select count(*) from eligible_chat_earning_events where user_id=${q(concurrent)}`);
  const repeats = await Promise.all([1,2,3].map(()=>parallel(`select complete_eligible_chat_reward(${q(concurrent)},${q(accepted[0])},clock_timestamp())`)));
  assert.ok(repeats.every(r=>r.ok));
  assert.equal(sql(`select count(*) from eligible_chat_earning_events where user_id=${q(concurrent)}`),ledgerCount);
  rejects(`update subscription_reward_allocations set diamonds=diamonds+1 where user_id=${q(concurrent)} and status='completed'`,/Completed reward allocations are immutable/);
  pass('concurrent release/admission, partial then full usage, unique sequences, and duplicate completion mint once');
  for(const recent of [0,100,209,210,250,300]) {
    const user=addUser();
    if(recent) sql(`insert into chat_reward_requests(user_id,chat_request_id,utc_date,status,reward_diamonds,free_reward,created_at,completed_at) values(${q(user)},${q(id())},current_date-2,'completed',${recent},true,clock_timestamp()-interval '6 days',clock_timestamp()-interval '2 days')`);
    const count=Math.min(7,Math.max(0,210-recent));
    const calls=await Promise.all(Array.from({length:12},()=>parallel(`select reserve_eligible_chat_request(${q(user)},${q(id())},current_date)`)));
    assert.equal(calls.filter(r=>r.ok).length,count);
    const pending=JSON.parse(sql(`select coalesce(jsonb_agg(chat_request_id),'[]') from chat_reward_requests where user_id=${q(user)} and status='reserved'`));
    for(const r of pending)complete(user,r);
    assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(user)}`),String(count));
    if(recent>=210){paid(user,'basic');assert.equal(entitlement(user).remainingRewardSlots,11);}
  }
  const stacked=addUser();for(const tier of ['starter','basic','pro'])paid(stacked,tier);
  assert.equal(entitlement(stacked).dailyChatLimit,56);
  while(entitlement(stacked).remainingRewardSlots>0)complete(stacked,reserve(stacked));
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(stacked)}`),'124');
  rejects(`insert into user_subscriptions(user_id,plan_id,status,activated_at,expires_at) values(${q(stacked)},'elite','active',now(),now()+interval '30 days')`,/maximum of three/);
  pass('concurrent rolling cap 0/100/209/210/250/300, paid independence, three tiers plus Free once, fourth-tier rejection');
  const capped=addUser();paid(capped,'pro',2579);while(entitlement(capped).remainingRewardSlots>0)complete(capped,reserve(capped));
  assert.equal(sql(`select sum(diamonds) from chat_reward_ledger where user_id=${q(capped)}`),'1');
  const expired=addUser(), sub=paid(expired,'basic');const expRequest=reserve(expired);
  sql(`update user_subscriptions set expires_at=clock_timestamp()-interval '1 second' where id=${q(sub)}`);
  complete(expired,expRequest);assert.equal(entitlement(expired).dailyChatLimit,7);
  const midnight=id();sql(`insert into chat_reward_requests(user_id,chat_request_id,utc_date)values(${q(expired)},${q(midnight)},current_date-1)`);
  rejects(`select complete_eligible_chat_reward(${q(expired)},${q(midnight)},clock_timestamp())`,/Valid pending/);
  pass('paid period cap clamps to one, expiry reassignment excludes expired bucket, old-day completion rejected');

  const failedChat=addUser(), failedRequest=reserve(failedChat);
  sql(`create function reject_chat_earning() returns trigger language plpgsql as $$begin raise exception 'Simulated chat earning failure';end$$;create trigger reject_chat_earning before insert on eligible_chat_earning_events for each row execute function reject_chat_earning()`);
  rejects(`select complete_eligible_chat_reward(${q(failedChat)},${q(failedRequest)},clock_timestamp())`,/Simulated chat earning failure/);
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(failedChat)}`),'0');
  assert.equal(sql(`select status from subscription_reward_allocations where user_id=${q(failedChat)}`),'reserved');
  sql('drop trigger reject_chat_earning on eligible_chat_earning_events');complete(failedChat,failedRequest);
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(failedChat)}`),'1');
  pass('chat completion failure after wallet update rolls back credit/allocation/event together, then retries once');

  for(let round=0;round<4;round++) {
    const referrer=addUser();earnings(referrer,100);
    const results=await Promise.all([parallel(settle(2)),parallel(settle(1)),parallel(settle(1))]);
    assert.ok(results.every(r=>r.ok),JSON.stringify(results));
    assert.equal(sql(`select sum(diamonds) from referral_reward_ledger where referrer_user_id=${q(referrer)}`),'10');
    assert.equal(sql(`select count(*) from referral_settlement_sources s join referral_commission_events e on e.id=s.event_id where e.referrer_user_id=${q(referrer)}`),'1');
    sql(settle(1));
    assert.equal(sql(`select sum(diamonds) from referral_reward_ledger where referrer_user_id=${q(referrer)}`),'10');
    const claim=`set role authenticated;${actorClaims(referrer)}select claim_referral_rewards();reset role;`;
    sql(claim);rejects(claim,/No claimable/);
    assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(referrer)}`),'10');
  }
  const fractional=addUser();earnings(fractional,7);sql(settle(2));earnings(fractional,3,2);sql(settle(1));
  assert.equal(sql(`select sum(diamonds) from referral_reward_ledger where referrer_user_id=${q(fractional)}`),'1');
  sql(settle(2));assert.equal(sql(`select sum(diamonds) from referral_reward_ledger where referrer_user_id=${q(fractional)}`),'1');
  pass('F3 fixed: repeated cross-date/same-date workers, timeout-style retries, one source claim, one wallet claim, fractional carry and out-of-order dates');
  const rollback=addUser();earnings(rollback,100);
  sql(`create function reject_referral_ledger() returns trigger language plpgsql as $$begin raise exception 'Simulated settlement failure';end$$;create trigger reject_referral_ledger before insert on referral_reward_ledger for each row execute function reject_referral_ledger()`);
  rejects(settle(1),/Simulated settlement failure/);
  assert.equal(sql(`select count(*) from referral_settlement_sources s join referral_commission_events e on e.id=s.event_id where e.referrer_user_id=${q(rollback)}`),'0');
  assert.equal(sql(`select settlement_status from referral_commission_events where referrer_user_id=${q(rollback)}`),'pending');
  sql('drop trigger reject_referral_ledger on referral_reward_ledger');sql(settle(1));
  const walletBefore=sql(`select available_diamonds from diamond_wallets where user_id=${q(rollback)}`);
  rejects(`begin;set role authenticated;${actorClaims(rollback)}select claim_referral_rewards();select 1/0;commit;`,/division by zero/);
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(rollback)}`),walletBefore);
  sql(`set role authenticated;${actorClaims(rollback)}select claim_referral_rewards()`);
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(rollback)}`),'10');
  rejects(`set role authenticated;select * from referral_settlement_sources`,/permission denied/);
  rejects(`set role service_role;delete from referral_settlement_sources`,/permission denied/);
  rejects(`update referral_settlement_sources set claimed_at=now()`,/Immutable/);
  rejects(`insert into referral_settlement_sources select * from referral_settlement_sources limit 1`,/duplicate key/);
  pass('referral settlement failure and post-wallet-credit failure roll back; retries recover; source journal permissions/immutability enforced');

  const lifecycleReferrer=addUser(), lifecycleUser=addUser();paid(lifecycleUser,'starter');
  sql(`insert into referral_relationships(referrer_user_id,referred_user_id,referral_code_used)values(${q(lifecycleReferrer)},${q(lifecycleUser)},'fixture')`);
  const lifecycleBefore=Number(JSON.parse(sql('select get_public_diamond_totals()')).totalDiamondsMinted);
  while(entitlement(lifecycleUser).remainingRewardSlots>0)complete(lifecycleUser,reserve(lifecycleUser));
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(lifecycleUser)}`),'16');
  // Move timestamps only in disposable fixtures to model a later settlement day.
  sql(`update eligible_chat_earning_events set earned_at=clock_timestamp()-interval '3 days' where user_id=${q(lifecycleUser)};
    update referral_commission_events set earned_at=clock_timestamp()-interval '3 days' where referred_user_id=${q(lifecycleUser)}`);
  sql(settle(1));sql(`set role authenticated;${actorClaims(lifecycleReferrer)}select claim_referral_rewards()`);
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(lifecycleReferrer)}`),'1');
  assert.equal(Number(JSON.parse(sql('select get_public_diamond_totals()')).totalDiamondsMinted)-lifecycleBefore,17);
  pass('full lifecycle: 16 chat diamonds, one referral diamond plus six fractional units, wallet/ledger/mint delta 17');

  const totals=()=>JSON.parse(sql('select get_public_diamond_totals()'));
  const totalsBefore=totals(), historyUser=addUser();
  const modernFree=id(),modernPaid=id(),legacyPaid=id(),legacyFree=id();
  for(const [request,amount] of [[modernFree,7],[modernPaid,22]])sql(`select record_eligible_chat_earning(${q(historyUser)},${q(request)},${amount},'mint-fixture',clock_timestamp())`);
  sql(`insert into chat_reward_ledger(user_id,chat_request_id,subscription_id,diamonds,completed_at) values
   (${q(historyUser)},${q(modernPaid)},${q(id())},22,now()),(${q(historyUser)},${q(legacyPaid)},${q(id())},5,now()),(${q(historyUser)},${q(legacyPaid)},${q(id())},9,now());
   insert into chat_reward_requests(user_id,chat_request_id,utc_date,status,reward_diamonds,free_reward,completed_at) values
   (${q(historyUser)},${q(modernFree)},current_date,'completed',7,true,now()),(${q(historyUser)},${q(legacyPaid)},current_date,'completed',14,true,now()),(${q(historyUser)},${q(legacyFree)},current_date,'completed',3,true,now());
   insert into admin_reward_adjustments values('support_compensation',40),('calculation_correction',50),('fraud_reversal',-10);
   insert into withdrawals(id,user_id,amount,status,completed_at,verified_payout_signature)values
   ('11111111-1111-4111-8111-111111111111',${q(historyUser)},10,'completed',now(),'verified'),('22222222-2222-4222-8222-222222222222',${q(historyUser)},4,'pending',null,null),('33333333-3333-4333-8333-333333333333',${q(historyUser)},11,'completed',now(),null);
   insert into withdrawal_wallet_ledger values('11111111-1111-4111-8111-111111111111','withdrawal_burn',10),('22222222-2222-4222-8222-222222222222','withdrawal_burn',4),('33333333-3333-4333-8333-333333333333','withdrawal_burn',11);
   insert into prediction_fee_burns values(2);insert into diamond_flip_ledger values(3)`);
  assert.equal(Number(totals().totalDiamondsMinted)-Number(totalsBefore.totalDiamondsMinted),86);
  assert.equal(Number(totals().totalDiamondsBurned)-Number(totalsBefore.totalDiamondsBurned),15);
  assert.equal(sql(`select available_diamonds from diamond_wallets where user_id=${q(historyUser)}`),'0');
  pass('F4 exact mixed-source mint delta 86, deduplication, gifts, referral inclusion, burn delta 15, pending/unverified payouts excluded, no wallet mutation');
  const discrepancies=sql(`select count(*) from subscription_reward_allocations a join chat_reward_requests r using(user_id,chat_request_id) left join eligible_chat_earning_events e using(user_id,chat_request_id) where a.status='completed' and (a.diamonds<>r.reward_diamonds or e.eligible_diamonds is distinct from a.diamonds)`);
  assert.equal(discrepancies,'0');
  file('docs/sql/reward_remediation_preflight.sql');
  pass('completed reward allocations reconcile with requests and eligible earning events');
  console.log(`All ${checks} isolated PostgreSQL scenario groups passed.`);
} finally {
  // Only the random container created by this invocation can be removed.
  spawnSync('docker', ['rm', '-f', container], { env, encoding: 'utf8' });
}
