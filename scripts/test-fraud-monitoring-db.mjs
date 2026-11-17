// Disposable, in-memory PostgreSQL only. Never reads .env or connects to a remote database.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const modulePath = process.env.FRAUD_PGLITE_MODULE || '@electric-sql/pglite';
const resolved = require.resolve(modulePath);
const { PGlite } = await import(pathToFileURL(resolved).href);
const { pgcrypto } = await import(new URL('./contrib/pgcrypto.js', pathToFileURL(resolved)).href);
const db = new PGlite({ extensions: { pgcrypto } });
const identifier = value => `"${String(value).replaceAll('"', '""')}"`;
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const sql = async statement => (await db.query(statement)).rows;
const scalar = async statement => Object.values((await sql(statement))[0])[0];
const service = `set request.jwt.claims='{"role":"service_role"}'`;
const actor = randomUUID(), user = randomUUID(), moderator = randomUUID();
let checks = 0;
const pass = label => { checks++; console.log('PASS:', label); };
try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema extensions; create extension pgcrypto with schema extensions;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,created_at timestamptz default now(),last_sign_in_at timestamptz,raw_user_meta_data jsonb default '{}',encrypted_password text);
    create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
    create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
    grant usage on schema public,auth,extensions to anon,authenticated,service_role;
    grant all on all tables in schema auth to service_role;
    alter default privileges in schema public grant all on tables to service_role;
    alter default privileges in schema public grant all on sequences to service_role;
    ${service};`);
  const migration = '202611170001_fraud_monitoring_only.sql';
  for (const name of readdirSync('supabase/migrations').filter(f => f.endsWith('.sql') && f < migration).sort()) {
    try { await db.exec(readFileSync(`supabase/migrations/${name}`, 'utf8')); }
    catch (e) { throw new Error(`Baseline migration ${name}: ${e.message}`); }
  }
  pass('entire prior migration chain installs on disposable PostgreSQL with Auth fixture');
  await db.exec(`insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
   (${q(actor)},'admin@example.invalid',now(),'{"username":"fraud_admin","terms_version":"2026-10-30","terms_accepted":true}'),
   (${q(user)},'user@example.invalid',now(),'{"username":"fraud_user","terms_version":"2026-10-30","terms_accepted":true}'),
   (${q(moderator)},'mod@example.invalid',now(),'{"username":"fraud_mod","terms_version":"2026-10-30","terms_accepted":true}');
   insert into admin_staff_roles(user_id,role,assigned_by) values(${q(actor)},'super_admin',null),(${q(moderator)},'moderator',${q(actor)});
   insert into diamond_wallets(user_id,available_diamonds) values(${q(user)},10000) on conflict(user_id) do update set available_diamonds=10000;`);
  const activity = async () => {
    await db.exec('begin; reset role;');
    const campaign = randomUUID(), requirement = randomUUID(), entitlement = randomUUID(), round = randomUUID();
    try {
      // Fixtures enable only independently authorized activities, identical in every run.
      await db.exec(`update withdrawal_settings set withdrawals_enabled=true where id=1;
       update diamond_flip_config set state='active',audience='everyone' where id=1;
       update prediction_config set enabled=true where id=1;
       insert into prediction_rounds(id,status,entry_cost,max_user_diamonds,max_pool,fee_bps,audience,number_min,number_max,terms_version,opens_at,closes_at,seed_commitment)
       values(${q(round)},'open',10,30,1000,1000,'everyone',0,9,'2026-11-08',now()-interval '1 minute',now()+interval '1 hour',repeat('a',64));
       insert into earning_campaigns(id,kind,title,description,creator_id,mint_actor,max_per_user,status)
        values(${q(campaign)},'task','Regression task','Authorized regression task',${q(actor)},${q(actor)},10,'open');
       insert into earning_requirements(id,campaign_id,position,title,type,reward) values(${q(requirement)},${q(campaign)},0,'Approved work','custom_manual',10);
       insert into earning_participations(campaign_id,user_id) values(${q(campaign)},${q(user)});
       insert into earning_entitlements(id,campaign_id,requirement_id,user_id,amount,source_key,qualified_at)
        values(${q(entitlement)},${q(campaign)},${q(requirement)},${q(user)},10,'regression',now());
       insert into referral_relationships(referrer_user_id,referred_user_id,referral_code_used) values(${q(user)},${q(moderator)},'fixture');
       set local role service_role; ${service};`);
      const requestId = randomUUID();
      const restricted = await scalar(`select admin_user_is_restricted(${q(user)})`);
      const entitlements = await scalar(`select get_authoritative_chat_entitlements(${q(user)})`);
      delete entitlements.serverTime;
      const reserved = await scalar(`select reserve_eligible_chat_request(${q(user)},${q(requestId)},(clock_timestamp() at time zone 'UTC')::date)`);
      const minted = await scalar(`select complete_eligible_chat_reward(${q(user)},${q(requestId)},clock_timestamp())`);
      // Existing daily allowance still rejects only after the existing cap, independently of risk.
      for (let i=1;i<entitlements.dailyChatLimit;i++) {
        const id=randomUUID();
        await sql(`select reserve_eligible_chat_request(${q(user)},${q(id)},(clock_timestamp() at time zone 'UTC')::date)`);
        await sql(`select complete_eligible_chat_reward(${q(user)},${q(id)},clock_timestamp())`);
      }
      await db.exec('savepoint daily_cap');
      await assert.rejects(sql(`select reserve_eligible_chat_request(${q(user)},${q(randomUUID())},(clock_timestamp() at time zone 'UTC')::date)`), /limit/i);
      await db.exec('rollback to daily_cap');
      // Normal verified deposit processing activates the captured subscription.
      const intent = await scalar(`select to_jsonb(create_usdc_payment_intent_with_promotion(${q(user)},'starter',repeat('2',32),repeat('3',32),30,${q(randomUUID())},null))`);
      const deposit = await scalar(`select record_verified_usdc_payment(repeat('5',88),${intent.amount_usdc_base_units},repeat('3',32),1,now())`);
      const subscription = await scalar(`select count(*)::int from user_subscriptions where user_id=${q(user)} and status='active'`);
      await sql(`select record_eligible_chat_earning(${q(moderator)},${q(randomUUID())},100,'fixture',now()-interval '2 days')`);
      await sql(`select settle_referral_rewards((now() at time zone 'UTC')::date-1)`);
      await db.exec(`set local role authenticated; set local request.jwt.claims=${q(JSON.stringify({role:'authenticated',sub:user}))}`);
      const referral = await scalar('select claim_referral_rewards()');
      await db.exec(`set local role service_role; ${service}`);
      const task = await scalar(`select earning_command(${q(user)},'claim',${q(entitlement)},'{}')`);
      await sql(`select diamond_flip_accept_terms(${q(user)},(select terms_version from diamond_flip_config where id=1))`);
      const flip = await scalar(`select diamond_flip_prepare(${q(user)},true)`);
      await sql(`select prediction_accept_terms(${q(user)},'2026-11-08')`);
      await sql(`select prediction_enter(${q(user)},${q(round)},array[3],array[${q(randomUUID())}::uuid])`);
      const predictionEntries = await scalar(`select count(*)::int from prediction_entries where user_id=${q(user)}`);
      const withdrawalId = await scalar(`select submit_withdrawal(${q(user)},repeat('2',32),repeat('3',32),100,${q(randomUUID())})`);
      const withdrawal = await scalar(`select jsonb_build_array(status,requested_diamonds) from withdrawals where id=${q(withdrawalId)}`);
      const wallet = await scalar(`select jsonb_build_array(available_diamonds,reserved_diamonds) from diamond_wallets where user_id=${q(user)}`);
      const accountStatus = await scalar(`select count(*)::int from account_enforcement_events where target_user_id=${q(user)}`);
      return { restricted, accountStatus, entitlements, reservationState: reserved.state, minted, deposit, subscription,
        referral, taskClaimed: task.saved, flipPrepared: Boolean(flip.commitment), predictionEntries, withdrawal, wallet };
    } finally { await db.exec('rollback'); }
  };
  const baselineActivity = await activity();
  assert.equal(baselineActivity.deposit,'approved'); assert.equal(baselineActivity.subscription,1);
  assert.equal(baselineActivity.taskClaimed,true); assert.equal(baselineActivity.flipPrepared,true);
  assert.equal(baselineActivity.predictionEntries,1); assert.equal(baselineActivity.referral.diamonds,'10');
  pass('authorized chat, daily limit, subscription deposit, referral claim, task claim, both games and withdrawal succeed before installing monitoring');
  const definitions = () => sql(`select p.oid,pg_get_functiondef(p.oid) definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','campaign_private','game_private') and p.prokind='f' and p.proname not like 'fraud_%' order by p.oid`);
  const triggers = () => sql(`select oid,pg_get_triggerdef(oid) definition from pg_trigger where not tgisinternal order by oid`);
  const financialSnapshot = () => scalar(`select jsonb_build_object('wallets',(select jsonb_agg(to_jsonb(w)) from diamond_wallets w),
   'subscriptions',(select jsonb_agg(to_jsonb(s)) from user_subscriptions s),'enforcement',(select jsonb_agg(to_jsonb(e)) from account_enforcement_events e),
   'withdrawals',(select jsonb_agg(to_jsonb(w)) from withdrawals w),'limits',(select jsonb_agg(to_jsonb(p)) from membership_plans p))`);
  const beforeDefinitions = await definitions(), beforeTriggers = await triggers(), beforeFinancial = await financialSnapshot();
  // Reproduce hosted migrations: CREATEROLE does not imply superuser or SET
  // access to newly created roles. Only source table ownership/grant authority
  // and schema creation privileges needed by this migration are provided.
  await db.exec(`create role fraud_migration_runner nologin noinherit createrole;
   grant create on database ${identifier(await scalar('select current_database()'))} to fraud_migration_runner;
   grant usage,create on schema public to fraud_migration_runner with grant option;
   grant usage on schema auth to fraud_migration_runner with grant option;
   grant execute on function auth.jwt() to fraud_migration_runner with grant option;`);
  for (const table of ['auth.users','public.admin_staff_roles','public.withdrawals','public.eligible_chat_earning_events',
    'public.referral_relationships','public.referral_reward_ledger','public.crypto_payments','public.earning_entitlements',
    'public.earning_claims','public.diamond_flip_flips','public.prediction_entries']) {
    await db.exec(`alter table ${table} owner to fraud_migration_runner`);
  }
  await db.exec('set role fraud_migration_runner');
  assert.equal(await scalar('select rolsuper from pg_roles where rolname=current_user'),false);
  await db.exec(readFileSync(`supabase/migrations/${migration}`, 'utf8'));
  const membershipCheck = Number(await scalar('show server_version_num')) >= 160000 ? 'SET' : 'MEMBER';
  assert.equal(await scalar(`select pg_has_role(current_user,'aiearn_fraud_monitor',${q(membershipCheck)})`),false);
  await db.exec('reset role');
  // Hosted Auth schemas may be unavailable to custom roles even though the
  // original migration's GRANT emitted only a warning. Reproduce the live error.
  await db.exec('set role fraud_migration_runner; revoke usage on schema auth from aiearn_fraud_monitor; reset role; set role service_role;');
  await assert.rejects(sql(`select fraud_dashboard(${q(actor)},null)`),/permission denied for schema auth/);
  await db.exec('reset role; set role fraud_migration_runner;');
  await db.exec(readFileSync('supabase/migrations/202611170002_fraud_monitoring_auth_boundary.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/202611170003_fraud_inspect_all_users.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/202611170004_fraud_case_risk_pagination.sql','utf8'));
  assert.equal(await scalar(`select pg_has_role(current_user,'aiearn_fraud_monitor',${q(membershipCheck)})`),false);
  assert.equal(await scalar(`select count(*)::int from fraud_account_batch(${q(actor)},null,25)`),3);
  assert.equal(await scalar(`select count(*)::int from fraud_account_batch(${q(actor)},${q(user)},25)`),
    await scalar(`select count(*)::int from auth.users where id>${q(user)}`));
  await assert.rejects(sql(`select * from fraud_account_batch(${q(moderator)},null,25)`),/Primary administrator required/);
  await assert.rejects(sql(`select * from fraud_account_batch(${q(actor)},null,100)`),/Invalid account batch size/);
  for (const role of ['anon','authenticated']) {
    await db.exec(`set role ${role}`);
    await assert.rejects(sql(`select * from fraud_account_batch(${q(actor)},null,25)`),/permission denied/);
    await db.exec('reset role');
  }
  pass('primary-admin account enumeration is cursor-paged, capped, and inaccessible to browser roles');
  await db.exec('reset role');
  assert.equal(await scalar(`select has_schema_privilege('aiearn_fraud_monitor','auth','usage')`),false);
  assert.equal(await scalar(`select pg_get_userbyid(proowner) from pg_proc where oid='fraud_private.sample_activity(uuid,uuid)'::regprocedure`),'fraud_migration_runner');
  for(const role of ['anon','authenticated','service_role']) assert.equal(await scalar(`select has_function_privilege(${q(role)},'fraud_private.sample_activity(uuid,uuid)','execute')`),false);
  pass('hosted Auth permission failure is reproduced and follow-up installs without granting Auth schema access to the monitor');
  const monitoringRpcs = await sql(`select p.oid,pg_get_userbyid(p.proowner) owner from pg_proc p
   join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in
   ('fraud_sample_activity','fraud_save_assessment','fraud_review_case','fraud_dashboard','fraud_dashboard_page','fraud_notification_counts','fraud_assign_case')`);
  assert.equal(monitoringRpcs.length,7);
  for (const rpc of monitoringRpcs) {
    assert.equal(rpc.owner,'aiearn_fraud_monitor');
    for (const role of ['anon','authenticated']) assert.equal(await scalar(`select has_function_privilege(${q(role)},${rpc.oid},'execute')`),false);
    assert.equal(await scalar(`select has_function_privilege('service_role',${rpc.oid},'execute')`),true);
  }
  assert.equal(await scalar(`select pg_has_role('aiearn_fraud_monitor','fraud_migration_runner','MEMBER')`),false);
  pass('non-superuser CREATEROLE migration installs and removes temporary SET ROLE access');
  assert.deepEqual(await definitions(), beforeDefinitions);
  assert.deepEqual(await triggers(), beforeTriggers);
  assert.deepEqual(await financialSnapshot(), beforeFinancial);
  pass('monitoring migration changes no existing functions, triggers, account state, balances, eligibility, withdrawals or limits');
  for (const table of ['diamond_wallets','user_subscriptions','account_enforcement_events','withdrawals','chat_reward_requests','daily_chat_usage','referral_reward_ledger','earning_claims','diamond_flip_flips','prediction_entries','crypto_payments']) {
    for (const privilege of ['INSERT','UPDATE','DELETE','TRUNCATE']) assert.equal(await scalar(`select has_table_privilege('aiearn_fraud_monitor','public.${table}',${q(privilege)})`), false, `${table}: ${privilege}`);
  }
  assert.equal(await scalar(`select rolsuper or rolbypassrls or rolcreaterole or rolcanlogin from pg_roles where rolname='aiearn_fraud_monitor'`), false);
  for (const name of ['admin_enforce_account','admin_adjust_diamonds','submit_withdrawal','reserve_eligible_chat_request','complete_eligible_chat_reward','claim_referral_rewards','earning_command','prediction_enter','diamond_flip_prepare','record_verified_usdc_payment']) {
    const permissions = await sql(`select has_function_privilege('aiearn_fraud_monitor',p.oid,'execute') allowed from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=${q(name)}`);
    assert.ok(permissions.length > 0, name);
    assert.ok(permissions.every(p => !p.allowed), `monitoring role must not invoke ${name}`);
  }
  for (const privilege of ['UPDATE','DELETE','TRUNCATE']) assert.equal(await scalar(`select has_table_privilege('aiearn_fraud_monitor','fraud_private.audit',${q(privilege)})`), false);
  pass('monitoring role has no operational write privileges, bypass RLS, login or role escalation');
  const assessment = { mode: 'monitoring_only', score: 100, severity: 'critical', findings: [{ rule: 'fixture', family: 'fixture', points: 100, sourceIds: [], accountIds: [user], explanation: 'Critical isolation regression fixture' }], accountIds: [user], sampledAt: new Date().toISOString(), truncated: true };
  const save = () => `select fraud_save_assessment(${q(actor)},${q(user)},${q(JSON.stringify(assessment))}::jsonb,'[]'::jsonb,repeat('a',64))`;
  for (const role of ['anon','authenticated']) {
    await db.exec(`set role ${role}`);
    await assert.rejects(sql('select * from fraud_private.cases'), /permission denied/);
    await assert.rejects(sql(save()), /permission denied/);
    await db.exec('reset role');
  }
  await db.exec(`set role service_role; set request.jwt.claims='{"role":"authenticated"}'`);
  await assert.rejects(sql(save()), /Service role required/);
  await db.exec(service);
  await assert.rejects(sql(`select fraud_sample_activity(${q(user)},${q(moderator)})`), /Authorized staff required/);
  pass('browser roles cannot access monitoring storage or RPCs; database independently checks staff authority');
  const saved = await scalar(save());
  const pageZero = await scalar(`select fraud_dashboard_page(${q(actor)},0)`);
  assert.equal(pageZero.page,0); assert.equal(pageZero.pageSize,20); assert.equal(pageZero.totalCases,1);
  assert.equal(pageZero.cases[0].score,100);
  assert.deepEqual((await scalar(`select fraud_dashboard_page(${q(actor)},1)`)).cases,[]);
  await assert.rejects(sql(`select fraud_dashboard_page(${q(moderator)},-1)`),/Invalid dashboard page/);
  pass('dashboard returns 20-case risk-descending pages and rejects invalid page indices');
  assert.deepEqual(await financialSnapshot(), beforeFinancial);
  assert.equal((await scalar(save())).changed, false);
  assert.equal(await scalar(`select fraud_notification_counts(${q(actor)})`), 1);
  await sql(`select fraud_dashboard(${q(actor)},${q(saved.caseId)})`);
  assert.equal(await scalar(`select fraud_notification_counts(${q(actor)})`), 0);
  assert.equal(await scalar(`select fraud_notification_counts(${q(moderator)})`), 0);
  assert.deepEqual((await scalar(`select fraud_dashboard(${q(moderator)},null)`)).cases, []);
  await assert.rejects(sql(`select fraud_dashboard(${q(moderator)},${q(saved.caseId)})`), /Assigned investigator required/);
  await assert.rejects(sql(`select fraud_review_case(${q(moderator)},${q(saved.caseId)},'dismissed','Unauthorized case review',1)`), /Assigned investigator required/);
  await assert.rejects(sql(`select fraud_assign_case(${q(moderator)},${q(saved.caseId)},${q(moderator)},'Attempted self assignment',1)`), /Authorized staff required/);
  await sql(`select fraud_assign_case(${q(actor)},${q(saved.caseId)},${q(moderator)},'Authorized investigative assignment',1)`);
  assert.equal(await scalar(`select fraud_notification_counts(${q(moderator)})`), 1);
  await sql(`select fraud_review_case(${q(moderator)},${q(saved.caseId)},'dismissed','Legitimate shared household wallet',2)`);
  await assert.rejects(sql(`select fraud_review_case(${q(moderator)},${q(saved.caseId)},'resolved','Stale reviewer decision',2)`), /Version conflict/);
  assert.deepEqual(await financialSnapshot(), beforeFinancial);
  pass('100/100 finding, deduplicated alerts, independent unread markers and false-positive dismissal never change operational records');
  const sample = await scalar(`select fraud_sample_activity(${q(user)},${q(actor)})`);
  assert.equal(sample.userId, user); assert.equal(sample.truncated, true);
  assert.equal(sample.accounts.length, 1); assert.equal(sample.events.length, 0);
  pass('bounded source reader works under the least-privilege monitoring role');
  await db.exec(`begin; reset role;
   update withdrawal_settings set withdrawals_enabled=true where id=1;
   insert into diamond_wallets(user_id,available_diamonds) values(${q(actor)},10000),(${q(moderator)},10000)
    on conflict(user_id) do update set available_diamonds=10000;
   ${service};
   select submit_withdrawal(${q(user)},repeat('2',32),repeat('3',32),100,${q(randomUUID())});
   select submit_withdrawal(${q(actor)},repeat('2',32),repeat('3',32),100,${q(randomUUID())});
   select submit_withdrawal(${q(actor)},repeat('4',32),repeat('5',32),100,${q(randomUUID())});
   select submit_withdrawal(${q(moderator)},repeat('4',32),repeat('5',32),100,${q(randomUUID())});
   select submit_withdrawal(${q(moderator)},repeat('2',32),repeat('3',32),100,${q(randomUUID())});
   update withdrawals set submitted_at=now()-interval '31 days' where user_id=${q(moderator)} and destination_wallet=repeat('2',32);
   set local role service_role;`);
  try {
    const linked = await scalar(`select fraud_sample_activity(${q(user)},${q(actor)})`);
    assert.deepEqual(linked.accounts.map(a=>a.userId).sort(), [user,actor].sort());
    assert.equal(linked.events.length,1);
    assert.equal(linked.events[0].category,'withdrawal');
    assert.equal(JSON.stringify(linked).includes('destination_wallet'),false);
    assert.equal(JSON.stringify(linked).includes('requested_diamonds'),false);
    const payload=assessment;
    await sql(`select fraud_save_assessment(${q(actor)},${q(user)},${q(JSON.stringify(payload))}::jsonb,${q(JSON.stringify(linked.events))}::jsonb,repeat('a',64))`);
    await sql(`select fraud_save_assessment(${q(actor)},${q(user)},${q(JSON.stringify(payload))}::jsonb,${q(JSON.stringify(linked.events))}::jsonb,repeat('a',64))`);
    await db.exec('reset role');
    assert.equal(await scalar('select count(*)::int from fraud_private.events'),1);
  } finally { await db.exec('rollback'); }
  pass('real source collection excludes stale and transitive associations, keeps restricted fields private and deduplicates event retries');
  const withCritical = await activity();
  assert.deepEqual(withCritical, baselineActivity);
  pass('100/100 critical score preserves every baseline activity result, daily allowance and available/reserved balance');
  await db.exec('reset role');
  await db.exec('alter schema fraud_private rename to fraud_monitoring_outage');
  await db.exec('set role service_role');
  const outage = await activity();
  assert.deepEqual(outage, withCritical);
  assert.equal(outage.restricted, false); assert.ok(outage.minted > 0);
  pass('all activity and wallet outcomes match during monitoring schema outage');
  await db.exec('reset role');
  await db.exec('alter schema fraud_monitoring_outage rename to fraud_private');
  pass('all database isolation assertions completed; external Supabase Auth, Solana and browser behavior require staging verification');
  console.log(`${checks} PostgreSQL checks passed.`);
} catch (error) { console.error(error.message, error.where || ''); process.exitCode = 1; } finally { await db.close(); }
