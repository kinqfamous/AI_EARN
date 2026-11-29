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
    'public.profiles','public.chat_messages','public.earning_submissions','public.social_task_submissions','public.payment_intents','public.referral_relationships','public.referral_reward_ledger','public.crypto_payments','public.earning_entitlements',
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
  await db.exec('set role fraud_migration_runner');
  await db.exec(readFileSync('supabase/migrations/202611200001_event_driven_fraud_monitoring.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/202611200002_independent_fraud_rules.sql','utf8'));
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
  const observe = (subject, network, windowHours = 168) =>
    scalar(`select fraud_process_activity(${q(subject)},${q(network)},${windowHours})`);
  const network = 'b'.repeat(64), otherNetwork = 'c'.repeat(64);
  const newRpcs = ['fraud_process_activity(uuid,text,integer)','fraud_record_attempt(uuid,text,text,jsonb)','fraud_record_committed_signal(text,uuid[])','fraud_independent_page(uuid,integer)','fraud_shared_ip_page(uuid,integer)','fraud_case_details(uuid,uuid,integer)','fraud_compare_accounts(uuid,uuid,uuid)'];
  await db.exec('reset role');
  for (const role of ['anon','authenticated']) {
    for (const rpc of newRpcs) assert.equal(await scalar(`select has_function_privilege(${q(role)},${q(rpc)},'execute')`),false);
    assert.equal(await scalar(`select has_table_privilege(${q(role)},'fraud_private.network_observations','select')`),false);
  }
  assert.equal(await scalar(`select has_table_privilege('service_role','fraud_private.network_observations','select')`),false);
  assert.equal(await scalar(`select has_function_privilege('service_role','fraud_private.read_activity(uuid)','execute')`),false);
  await db.exec("set role service_role; set request.jwt.claims='{}';");
  await assert.rejects(observe(user,network),/Service role required/);
  await db.exec(`begin; ${service};`);
  try {
    const dashboard = () => scalar(`select fraud_dashboard_page(${q(actor)},0)`);
    const notice = () => scalar(`select fraud_notification_counts(${q(actor)})`);
    const sharedCase = async () => (await dashboard()).cases.find(c => c.user_id === null);
    await observe(user,network); await observe(user,network); await observe(actor,otherNetwork);
    assert.equal(await sharedCase(),undefined);
    // Household or public carrier usage requires only independently authenticated traffic.
    await observe(actor,network);
    const finding = await sharedCase();
    assert.equal(finding.score,0); assert.equal(finding.severity,'low');
    const sharedPage = await scalar(`select fraud_shared_ip_page(${q(actor)},0)`);
    assert.deepEqual(sharedPage.cases.map(c=>c.id),[finding.id]);
    await observe(user,'x'.repeat(64));
    assert.equal((await dashboard()).health.shared_ip.lastErrorCode,'P0001');
    assert.equal(await notice(),1);
    await observe(actor,network); await observe(user,network);
    assert.equal(await notice(),1); assert.equal((await sharedCase()).id,finding.id);

    const getDetails = (staff = actor) => scalar(`select fraud_case_details(${q(staff)},${q(finding.id)},0)`);
    await db.exec('savepoint denied_detail');
    await assert.rejects(getDetails(moderator),/Assigned investigator required/);
    await db.exec('rollback to denied_detail');
    assert.equal((await scalar(`select fraud_dashboard_page(${q(moderator)},0)`)).health,null);
    const details = await getDetails();
    assert.equal(await notice(),0);
    assert.equal(details.sharedIp.accountCount,2);
    assert.deepEqual(details.sharedIp.accounts.map(a=>a.username).sort(),['fraud_admin','fraud_user']);
    assert.deepEqual(details.sharedIp.accounts.map(a=>a.userId).sort(),[actor,user].sort());
    assert.ok(details.sharedIp.accounts.every(a=>a.firstEventId && a.latestEventId));
    assert.ok(details.sharedIp.lastNearTimeAt);
    assert.equal(JSON.stringify(details).includes(network),false);

    const compare = (staff = actor) => scalar(`select fraud_compare_accounts(${q(staff)},${q(user)},${q(actor)})`);
    await db.exec('savepoint denied_comparison');
    await assert.rejects(compare(moderator),/Authorized staff required/);
    await db.exec('rollback to denied_comparison');
    assert.equal((await compare()).networkMatches.length,1);
    assert.equal((await compare()).withdrawalMatches.length,0);
    await sql(`select fraud_review_case(${q(actor)},${q(finding.id)},'dismissed','Legitimate household shared network',1)`);
    await observe(user,network); await observe(actor,network);
    assert.equal((await sharedCase()).status,'dismissed');
    assert.equal(await notice(),0);
    await observe(moderator,network);
    assert.equal((await sharedCase()).status,'open');
    assert.equal((await sharedCase()).id,finding.id);
    assert.equal((await sharedCase()).version,3);
    assert.equal(await notice(),1);
    assert.equal((await getDetails()).sharedIp.accountCount,3);
    assert.equal((await dashboard()).health.shared_ip.findings,2);

    // Age a fixture without waiting. The old alert disappears before storage cleanup.
    await db.exec(`reset role;
      update fraud_private.network_groups set visible_until=now()-interval '1 hour',last_seen=now()-interval '31 days' where network_key=${q(network)};
      update fraud_private.network_observations set last_seen=now()-interval '31 days' where network_key=${q(network)};
      set local role service_role;`);
    assert.equal(await sharedCase(),undefined);
    assert.deepEqual(await getDetails(),{});
    assert.equal(await notice(),0);
    const historical = 'd'.repeat(64);
    await observe(user,historical,24);
    await db.exec(`reset role;
      update fraud_private.network_groups set episode_started_at=now()-interval '1 hour',last_seen=now()-interval '1 hour' where network_key=${q(historical)};
      update fraud_private.network_observations set first_seen=now()-interval '1 hour',last_seen=now()-interval '1 hour' where network_key=${q(historical)};
      set local role service_role;`);
    await observe(actor,historical,24);
    const historicalCase = await sharedCase();
    const history = await scalar(`select fraud_case_details(${q(actor)},${q(historicalCase.id)},0)`);
    assert.equal(history.sharedIp.lastNearTimeAt,null);
    assert.equal(history.sharedIp.accountCount,2);
    await db.exec('reset role');
    assert.equal(await scalar(`select count(*)::int from fraud_private.network_observations where network_key=${q(network)}`),0);
    assert.deepEqual(await financialSnapshot(), beforeFinancial);
    pass('automatic Shared IP cases, low confidence, names and reference access, deduplication, dismissal, reopening, retention, and historical classification');
  } finally { await db.exec('rollback'); }
  await db.exec(service);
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
    await sql(`select fraud_record_committed_signal('withdrawal_submitted',array[${q(linked.events[0].sourceId)}::uuid])`);
    await sql(`select fraud_process_activity(${q(user)},null,168)`);
    const dashboard = await scalar(`select fraud_dashboard_page(${q(actor)},0)`);
    assert.equal(dashboard.cases.filter(c=>c.rule==='shared_solana_destination_v1').length,1);
    assert.equal(dashboard.cases.find(c=>c.rule==='shared_solana_destination_v1').score,0);
    assert.equal(dashboard.unreadAlerts,1);
    assert.equal(dashboard.health.activity.findings,1);
    pass('withdrawal association alone automatically creates one informational case and notification');
    const payload=assessment;
    await sql(`select fraud_save_assessment(${q(actor)},${q(user)},${q(JSON.stringify(payload))}::jsonb,${q(JSON.stringify(linked.events))}::jsonb,repeat('a',64))`);
    await sql(`select fraud_save_assessment(${q(actor)},${q(user)},${q(JSON.stringify(payload))}::jsonb,${q(JSON.stringify(linked.events))}::jsonb,repeat('a',64))`);
    await db.exec('reset role');
    assert.equal(await scalar(`select count(*)::int from fraud_private.events where user_id=${q(user)}`),1);
  } finally { await db.exec('rollback'); }
  pass('real source collection excludes stale and transitive associations, keeps restricted fields private and deduplicates event retries');
  const attempt = (type,ref,context={},subject=moderator) =>
    sql(`select fraud_record_attempt(${q(subject)},${q(type)},${q(ref)},${q(JSON.stringify(context))}::jsonb)`);
  await assert.rejects(attempt('device',randomUUID()),/Invalid monitoring attempt/);
  const processSubject = (subject=user) => sql(`select fraud_process_activity(${q(subject)},null,168)`);
  const isolatedRule = async (rule, confidence, setup, observeRule) => {
    await db.exec('begin; reset role;');
    try {
      await setup();
      await db.exec(`set local role service_role; ${service};`);
      await observeRule();
      await observeRule();
      const page = await scalar(`select fraud_dashboard_page(${q(actor)},0)`);
      const independent = page.cases.filter(row=>row.kind==='rule');
      assert.deepEqual(independent.map(row=>row.rule),[rule], JSON.stringify(page.health));
      assert.equal(page.cases.some(row=>row.kind==='shared_ip'),false);
      assert.equal(page.unreadAlerts,1);
      assert.equal((await scalar(`select fraud_notification_counts(${q(actor)})`)),1);
      const detail = await scalar(`select fraud_case_details(${q(actor)},${q(independent[0].id)},0)`);
      assert.equal(detail.case.assessment.confidence,confidence);
      assert.deepEqual((await scalar(`select fraud_independent_page(${q(actor)},0)`)).cases.map(row=>row.rule),[rule]);
      assert.ok(detail.case.assessment.accountIds.length > 0);
      assert.ok(detail.case.assessment.findings[0].sourceIds.length > 0);
      assert.ok(detail.case.assessment.sampledAt);
      assert.equal('rule_key' in detail.case,false);
      assert.equal((await scalar(`select fraud_notification_counts(${q(actor)})`)),0);
      await db.exec('reset role');
      assert.equal(await scalar(`select count(*)::int from fraud_private.alerts where case_id=${q(independent[0].id)}`),1);
      pass(`${rule} independently creates one ${confidence.toLowerCase()} confidence finding with source evidence`);
    } finally { await db.exec('rollback'); }
  };

  await isolatedRule('rewarded_conversation_cadence_v1','Low',async () => {
    await sql(`insert into eligible_chat_earning_events(user_id,chat_request_id,eligible_diamonds,reward_reference,earned_at)
      select ${q(user)},gen_random_uuid(),1,'cadence fixture',date_trunc('day',now())-d*interval '1 day'+interval '10 hours'+s*interval '2 seconds'
      from generate_series(1,3) d cross join generate_series(0,6) s`);
  }, () => processSubject());

  await isolatedRule('referral_activation_burst_v1','Low',async () => {
    for (const i of [1,2,3]) {
      const id = randomUUID();
      await sql(`insert into auth.users(id,email,email_confirmed_at,created_at,raw_user_meta_data) values(${q(id)},${q(`fixture-${i}@example.invalid`)},now(),
       date_bin('10 minutes',now(),'2000-01-01 UTC'::timestamptz)-interval '30 minutes',
       ${q(JSON.stringify({ username: `invite_fixture_${i}`, terms_version: '2026-10-30', terms_accepted: true }))})`);
      await sql(`insert into referral_relationships(referrer_user_id,referred_user_id,referral_code_used,attributed_at)
       values(${q(user)},${q(id)},'fixture',date_bin('10 minutes',now(),'2000-01-01 UTC'::timestamptz)-interval '20 minutes'+${i}*interval '1 minute')`);
      await sql(`insert into eligible_chat_earning_events(user_id,chat_request_id,eligible_diamonds,reward_reference,earned_at)
       values(${q(id)},gen_random_uuid(),1,'referral fixture',date_bin('10 minutes',now(),'2000-01-01 UTC'::timestamptz)-interval '15 minutes')`);
    }
  }, () => processSubject());

  const reward = randomUUID(), conversation = randomUUID();
  await isolatedRule('chat_reward_replay_v1','High',async () => {
    await sql(`insert into eligible_chat_earning_events(user_id,chat_request_id,eligible_diamonds,reward_reference,earned_at)
     values(${q(user)},${q(reward)},1,'replay fixture',now())`);
  }, async () => {
    await attempt('reward_replay',reward,{conversationId:conversation},user);
    await attempt('reward_replay',reward,{conversationId:conversation});
  });

  const campaign = randomUUID(), requirement = randomUUID(), entitlement = randomUUID();
  const setupCampaign = async () => {
    await sql(`insert into earning_campaigns(id,kind,title,description,creator_id,mint_actor,max_per_user,status)
     values(${q(campaign)},'task','Proof fixture','Authorized synthetic task',${q(actor)},${q(actor)},10,'open')`);
    await sql(`insert into earning_requirements(id,campaign_id,position,title,type,reward)
     values(${q(requirement)},${q(campaign)},0,'Record evidence','custom_manual',10)`);
    await sql(`insert into earning_participations(campaign_id,user_id) values(${q(campaign)},${q(user)})`);
  };
  const proof = 'https://x.com/fixture/status/123456';
  await isolatedRule('campaign_proof_reuse_v1','Moderate',async () => {
    await setupCampaign();
    await sql(`insert into earning_submissions(campaign_id,requirement_id,user_id,proof,proof_key)
     values(${q(campaign)},${q(requirement)},${q(user)},${q(JSON.stringify({x_post_url:proof}))}::jsonb,'x:123456')`);
  }, async () => {
    await attempt('task_proof',campaign,{xPostUrl:proof},user);
    await attempt('task_proof',campaign,{xPostUrl:proof});
  });

  await isolatedRule('social_post_reuse_v1','Moderate',async () => {
    await sql(`insert into social_task_submissions(task_id,user_id,post_id,post_url,x_username,confirmed_follow,confirmed_post,reward_diamonds)
     values('x_follow_promote',${q(user)},'123456',${q(proof)},'fixture',true,true,10)`);
  }, () => attempt('social_proof','x_follow_promote',{postId:'123456'}));

  await isolatedRule('foreign_reward_entitlement_v1','High',async () => {
    await setupCampaign();
    await sql(`insert into earning_entitlements(id,campaign_id,requirement_id,user_id,amount,source_key,qualified_at)
     values(${q(entitlement)},${q(campaign)},${q(requirement)},${q(user)},10,'eligibility fixture',now())`);
  }, () => attempt('foreign_entitlement',entitlement));

  await isolatedRule('diamond_flip_settlement_stalled_v1','Moderate',async () => {
    await sql(`insert into diamond_flip_flips(user_id,status,commitment,client_seed,choice,wager,fee,net_wager,accepted_at,attempts,last_attempt_at,fee_bps)
     values(${q(user)},'accepted',repeat('a',64),repeat('b',64),'heads',10,1,9,now()-interval '1 hour',3,now()-interval '30 seconds',1000)`);
  }, () => sql("select fraud_record_committed_signal('game_retry','{}'::uuid[])"));

  const round = randomUUID(), wagerKey = randomUUID();
  await isolatedRule('prediction_wager_key_conflict_v1','Moderate',async () => {
    await sql(`insert into prediction_rounds(id,status,entry_cost,max_user_diamonds,max_pool,fee_bps,audience,number_min,number_max,terms_version,opens_at,closes_at,seed_commitment)
     values(${q(round)},'open',10,30,1000,1000,'everyone',0,9,'2026-11-08',now()-interval '1 minute',now()+interval '1 hour',repeat('a',64))`);
    await sql(`insert into prediction_entries(round_id,user_id,idempotency_key,number,stake) values(${q(round)},${q(user)},${q(wagerKey)},2,10)`);
  }, async () => {
    await attempt('prediction_wager',round,{entries:[{key:wagerKey,number:2}]},user);
    await attempt('prediction_wager',round,{entries:[{key:wagerKey,number:3}]},user);
  });

  const sourceIntent = randomUUID(), attemptedIntent = randomUUID(), invoiceKey = randomUUID(), signature = '5'.repeat(88);
  const setupInvoices = async () => {
    await sql(`insert into payment_intents(id,idempotency_key,user_id,plan_id,amount_usdc_base_units,receiving_wallet,receiving_token_account,status,expires_at)
     values(${q(sourceIntent)},${q(invoiceKey)},${q(user)},'starter',3000000,repeat('2',32),repeat('3',32),'approved',now()+interval '1 hour'),
      (${q(attemptedIntent)},gen_random_uuid(),${q(moderator)},'starter',3000001,repeat('2',32),repeat('3',32),'pending',now()+interval '1 hour')`);
  };
  await isolatedRule('cross_account_payment_signature_v1','High',async () => {
    await setupInvoices();
    await sql(`insert into crypto_payments(signature,intent_id,user_id,amount_usdc_base_units,receiving_token_account,slot,status)
     values(${q(signature)},${q(sourceIntent)},${q(user)},3000000,repeat('3',32),123,'approved')`);
  }, async () => {
    await attempt('payment_signature',sourceIntent,{signature},user);
    await attempt('payment_signature',attemptedIntent,{signature});
  });
  await isolatedRule('payment_invoice_key_conflict_v1','Moderate',setupInvoices,
    () => attempt('payment_invoice_key',invoiceKey,{planId:'starter'}));

  let withdrawalFixture;
  await isolatedRule('withdrawal_reconciliation_v1','Moderate',async () => {
    await db.exec(`update withdrawal_settings set withdrawals_enabled=true where id=1; ${service};`);
    withdrawalFixture = await scalar(`select submit_withdrawal(${q(user)},repeat('2',32),repeat('3',32),100,${q(randomUUID())})`);
    await sql(`update withdrawals set status='reconciliation_required' where id=${q(withdrawalFixture)}`);
  }, () => sql(`select fraud_record_committed_signal('withdrawal_outcome',array[${q(withdrawalFixture)}::uuid])`));

  assert.deepEqual(await financialSnapshot(), beforeFinancial);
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
  const inspectQuietAccount = async (patched) => {
    await db.exec('begin; reset role;');
    try {
      await sql(`insert into eligible_chat_earning_events(user_id,chat_request_id,eligible_diamonds,reward_reference,earned_at)
        select ${q(user)},gen_random_uuid(),1,'manual cadence fixture',date_trunc('day',now())-d*interval '1 day'+interval '10 hours'+s*interval '2 seconds'
        from generate_series(1,3) d cross join generate_series(0,6) s`);
      await db.exec(`set local role service_role; ${service};`);
      const before = await scalar(`select fraud_dashboard_page(${q(actor)},0)`);
      const sample = await scalar(`select fraud_sample_activity(${q(user)},${q(actor)})`);
      assert.equal(sample.accounts.length,1,'the account has no shared withdrawal destination');
      const assessment = { mode:'monitoring_only', score:0, severity:'low', findings:[], accountIds:[user], sampledAt:sample.sampledAt };
      const inspect = () => scalar(`select fraud_save_assessment(${q(actor)},${q(user)},${q(JSON.stringify(assessment))}::jsonb,
        ${q(JSON.stringify(sample.events))}::jsonb,repeat('b',64))`);
      const saved = await inspect();
      const findings = await scalar(`select fraud_independent_page(${q(actor)},0)`);
      if (!patched) {
        assert.equal(saved.rules,undefined);
        assert.equal(findings.totalCases,0,'old explicit inspection skipped independent committed rules');
        return;
      }
      assert.deepEqual({ ...saved.rules, latestEvent: undefined }, { evaluated:6, matches:1, alerts:1, errors:[], latestEvent:undefined });
      assert.deepEqual(findings.cases.map(row=>row.rule),['rewarded_conversation_cadence_v1']);
      assert.equal(findings.unreadAlerts,before.unreadAlerts+1);
      assert.deepEqual(findings.health,before.health,'manual inspection must not count as automatic monitoring');
      const repeated = await inspect();
      assert.equal(repeated.rules.matches,1);
      assert.equal(repeated.rules.alerts,0);
      await processSubject();
      const automatic = await scalar(`select fraud_independent_page(${q(actor)},0)`);
      assert.equal(automatic.totalCases,1);
      assert.equal(automatic.unreadAlerts,findings.unreadAlerts);
      assert.ok(automatic.health.activity.evaluatedEvents > (before.health.activity?.evaluatedEvents ?? 0));
    } finally { await db.exec('rollback'); }
  };
  await inspectQuietAccount(false);
  await db.exec('set role fraud_migration_runner');
  await db.exec(readFileSync('supabase/migrations/202611270003_fraud_rule_inspection.sql','utf8'));
  await db.exec('reset role');
  for (const role of ['anon','authenticated','service_role']) {
    assert.equal(await scalar(`select has_function_privilege(${q(role)},'fraud_private.evaluate_committed_rules(uuid)','execute')`),false);
  }
  await inspectQuietAccount(true);
  await db.exec('begin; reset role;');
  try {
    const asynchronous = randomUUID(), unrelated = randomUUID(), unequal = randomUUID();
    for (const [id, label] of [[asynchronous,'asynchronous'],[unrelated,'unrelated'],[unequal,'unequal']]) {
      await sql(`insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
        values(${q(id)},${q(label+'@example.invalid')},now(),${q(JSON.stringify({username:label+'_fixture', terms_version:'2026-10-30', terms_accepted:true}))})`);
    }
    await sql(`insert into referral_relationships(referrer_user_id,referred_user_id,referral_code_used,attributed_at)
      select ${q(actor)},referred,'fixture',now()-interval '35 days'
      from unnest(array[${q(user)},${q(moderator)},${q(asynchronous)},${q(unequal)}]::uuid[]) referred`);
    await sql(`insert into eligible_chat_earning_events(user_id,chat_request_id,eligible_diamonds,reward_reference,earned_at)
      select a.id,gen_random_uuid(),10+s+a.reward_offset,'coordination fixture',
       (date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')-d*interval '1 day'+interval '10 hours'
       +s*interval '5 minutes'+a.delay*interval '1 second'
      from (values (${q(user)}::uuid,0,0),(${q(moderator)}::uuid,2,0),(${q(asynchronous)}::uuid,120,0),(${q(unrelated)}::uuid,0,0),
       (${q(unequal)}::uuid,0,50)) a(id,delay,reward_offset)
      cross join generate_series(1,3) d cross join generate_series(0,2) s`);
    await db.exec(`set local role service_role; ${service};`);
    const result = await scalar(save());
    assert.equal(result.rules.alerts,1);
    assert.deepEqual(result.rules.errors,[]);
    const page = await scalar(`select fraud_independent_page(${q(actor)},0)`);
    assert.equal(page.totalCases,1);
    assert.equal(page.cases[0].rule,'coordinated_referral_rewards_v1');
    const details = await scalar(`select fraud_case_details(${q(actor)},${q(page.cases[0].id)},0)`);
    assert.deepEqual(details.case.assessment.accountIds.sort(),[user,moderator].sort());
    assert.equal(details.case.assessment.findings[0].sourceIds.length,20);
    await processSubject(moderator);
    assert.equal((await scalar(`select fraud_independent_page(${q(actor)},0)`)).totalCases,1,'both accounts resolve to one case');
    await processSubject(asynchronous);
    await processSubject(unrelated);
    await processSubject(unequal);
    assert.equal((await scalar(`select fraud_independent_page(${q(actor)},0)`)).totalCases,1,'shared referrer or timing alone produces no case');
  } finally { await db.exec('rollback'); }
  pass('same-referrer accounts with synchronized equal rewards form one case; either signal alone is insufficient');
  assert.deepEqual(await financialSnapshot(), beforeFinancial);
  pass('manual inspection recovers a missed cadence finding without a shared destination or heartbeat, deduplicates alerts and preserves financial state');
  pass('all database isolation assertions completed; external Supabase Auth, Solana and browser behavior require staging verification');
  console.log(`${checks} PostgreSQL checks passed.`);
} catch (error) { console.error(error.message, error.where || ''); process.exitCode = 1; } finally { await db.close(); }
