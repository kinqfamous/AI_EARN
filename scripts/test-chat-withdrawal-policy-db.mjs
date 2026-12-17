import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migrationPaths = [
  resolve(root, 'supabase/migrations/202612160001_free_chat_withdrawal_restriction.sql'),
  resolve(root, 'supabase/migrations/202612160002_free_chat_reward_policy_admin_control.sql'),
];
const regressionPath = resolve(root, 'tests/sql/chat_withdrawal_policy_regression.sql');
const baselineUrl = process.env.AI_EARN_CHAT_POLICY_BASELINE_DATABASE_URL;
const baselineTargetVersion = '202612160001';

if (!baselineUrl) {
  throw new Error([
    'Database verification needs AI_EARN_CHAT_POLICY_BASELINE_DATABASE_URL.',
    'Point it at a local, disposable PostgreSQL database named aiearn_chat_policy_test_*',
    'whose schema was built by applying every ordered repository migration through 202612090002.',
    'The runner clones that baseline, applies both target migrations to clean and historical-data copies,',
    'runs SQL lifecycle and concurrency checks, and drops only the two clones it created.',
  ].join(' '));
}

const parsed = new URL(baselineUrl);
if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error('The test baseline must use a PostgreSQL URL.');
const host = parsed.hostname.toLowerCase();
if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
  throw new Error('Refusing non-loopback database host; production and remote databases are never test targets.');
}
const baselineName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
if (!/^aiearn_chat_policy_test_[a-z0-9_]+$/i.test(baselineName)) {
  throw new Error('The baseline database name must start with aiearn_chat_policy_test_.');
}
const username = decodeURIComponent(parsed.username);
if (!username || /service[_-]?role/i.test(username)) {
  throw new Error('Use a local database owner account, never a service-role credential.');
}

const pgEnv = {
  PATH: process.env.PATH,
  PGHOST: host,
  PGPORT: parsed.port || '5432',
  PGUSER: username,
  PGDATABASE: 'postgres',
  PGCONNECT_TIMEOUT: '5',
  PGSSLMODE: 'disable',
};
if (parsed.password) pgEnv.PGPASSWORD = decodeURIComponent(parsed.password);

function psql(database, args = []) {
  const result = spawnSync('psql', [
    '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', pgEnv.PGPORT,
    '-U', username, '-d', database, ...args,
  ], { cwd: root, env: pgEnv, encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`psql failed for disposable database ${database}:\n${result.stderr.trim()}`);
  return result.stdout.trim();
}

function startPsql(database, args = []) {
  const child = spawn('psql', [
    '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', pgEnv.PGPORT,
    '-U', username, '-d', database, ...args,
  ], { cwd: root, env: pgEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  const handle = { child, stdout: '', stderr: '', waiters: new Set() };
  child.stdout.setEncoding('utf8').on('data', chunk => {
    handle.stdout += chunk;
    for (const waiter of handle.waiters) waiter();
  });
  child.stderr.setEncoding('utf8').on('data', chunk => { handle.stderr += chunk; });
  handle.done = new Promise((resolve, reject) => child.on('close', code => {
    for (const waiter of handle.waiters) waiter();
    if (code === 0) resolve(handle.stdout.trim());
    else reject(new Error(`Concurrent psql failed for disposable database ${database}: ${handle.stderr.trim()}`));
  }));
  return handle;
}

function waitForOutput(handle, marker) {
  if (handle.stdout.includes(marker)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (handle.stdout.includes(marker)) {
        handle.waiters.delete(check);
        resolve();
      } else if (handle.child.exitCode !== null) {
        handle.waiters.delete(check);
        reject(new Error(`Concurrent psql exited before reaching ${marker}: ${handle.stderr.trim()}`));
      }
    };
    handle.waiters.add(check);
  });
}

const q = value => `'${String(value).replaceAll("'", "''")}'`;
const appliedVersions = psql(baselineName, ['-c', `
  select coalesce((select string_agg(version::text, chr(10) order by version)
    from supabase_migrations.schema_migrations), '')
`]);

const migrationFiles = readdirSync(resolve(root, 'supabase/migrations'))
  .filter(name => /^\d{12,14}_.+\.sql$/.test(name))
  .sort((a, b) => a.localeCompare(b));
const expectedVersions = migrationFiles
  .map(name => name.match(/^(\d{12,14})_/)[1])
  .filter(version => version < baselineTargetVersion);
assert.ok(expectedVersions.length > 0, 'Repository migration chain must contain pre-feature migrations.');
assert.equal(new Set(expectedVersions).size, expectedVersions.length, 'Migration versions must be unique.');
const actualVersions = appliedVersions ? appliedVersions.split('\n') : [];
const missing = expectedVersions.filter(version => !actualVersions.includes(version));
if (missing.length) {
  throw new Error(`Baseline is missing ordered repository migrations through 202612090002: ${missing.join(', ')}`);
}
const unexpected = actualVersions.filter(version => version < baselineTargetVersion && !expectedVersions.includes(version));
if (unexpected.length) {
  throw new Error(`Baseline contains migration versions outside the ordered repository chain: ${unexpected.join(', ')}`);
}
if (actualVersions.some(version => version >= baselineTargetVersion)) {
  throw new Error('Baseline must be pre-feature; the target migration or a later migration is already recorded.');
}

const baselineMetadata = psql(baselineName, ['-c', `
  select json_build_object(
    'serverVersion', current_setting('server_version_num')::integer,
    'isRecovery', pg_is_in_recovery(),
    'owner', current_user,
    'isOwner', exists(select 1 from pg_database d join pg_roles r on r.oid=d.datdba
      where d.datname=${q(baselineName)} and (r.rolname=current_user or (select rolsuper from pg_roles where rolname=current_user))),
    'otherConnections', (select count(*) from pg_stat_activity
      where datname=${q(baselineName)} and pid<>pg_backend_pid())
  )::text
`]);
const metadata = JSON.parse(baselineMetadata);
assert.ok(!metadata.isRecovery, 'A writable local PostgreSQL instance is required.');
assert.ok(metadata.isOwner, 'The test account must own the disposable baseline or be a local PostgreSQL superuser.');
assert.equal(Number(metadata.otherConnections), 0, 'The baseline must have no other connections so it can be cloned safely.');

const suffix = randomUUID().replaceAll('-', '');
const cleanDatabase = `aiearn_chat_policy_test_clean_${suffix}`;
const historicalDatabase = `aiearn_chat_policy_test_existing_${suffix}`;
const quotedDb = name => `"${name.replaceAll('"', '""')}"`;
const created = [];

function createClone(name) {
  psql('postgres', ['-c', `create database ${quotedDb(name)} template ${quotedDb(baselineName)}`]);
  created.push(name);
}

function assertPostMigrationState(database, label) {
  const state = JSON.parse(psql(database, ['-c', `
    select json_build_object(
      'disabled', (select not enabled and effective_at is null
        from public.free_chat_reward_policy_control where singleton),
      'policyControlInactive', (select not enabled from public.free_chat_reward_policy_control where singleton),
      'configureDeniedToAuthenticated', not has_function_privilege('authenticated',
        'public.configure_free_chat_reward_policy(uuid,boolean,text,uuid)', 'EXECUTE'),
      'configureAllowedToServiceRole', has_function_privilege('service_role',
        'public.configure_free_chat_reward_policy(uuid,boolean,text,uuid)', 'EXECUTE'),
      'stateReadDeniedToAuthenticated', not has_function_privilege('authenticated',
        'public.admin_get_free_chat_reward_policy(uuid)', 'EXECUTE'),
      'stateReadAllowedToServiceRole', has_function_privilege('service_role',
        'public.admin_get_free_chat_reward_policy(uuid)', 'EXECUTE'),
      'policyAuditAppendOnly', exists(select 1 from pg_trigger
        where tgrelid='public.free_chat_reward_policy_audit'::regclass
          and tgname='free_chat_reward_policy_audit_immutable' and not tgisinternal),
      'policyAuditOperationUnique', exists(select 1 from pg_indexes
        where schemaname='public' and indexname='free_chat_reward_policy_audit_operation_unique'),
      'withdrawalStatusCheck', exists(select 1 from pg_constraint c
        where c.conrelid='public.withdrawals'::regclass and c.contype='c'
          and pg_get_constraintdef(c.oid) like '%pending_review%completed%refunded%'),
      'completedPayoutCheck', exists(select 1 from pg_constraint c
        where c.conrelid='public.withdrawals'::regclass and c.contype='c'
          and pg_get_constraintdef(c.oid) like '%completed_at%verified_payout_signature%'),
      'membershipRls', (select relrowsecurity from pg_class where oid='public.membership_gift_issuances'::regclass),
      'eventRls', (select relrowsecurity from pg_class where oid='public.free_chat_reward_withdrawal_events'::regclass),
      'giftApiDeniedToAuthenticated', not has_function_privilege('authenticated',
        'public.admin_issue_gifted_subscription(uuid,uuid,text,text,uuid)', 'EXECUTE'),
      'giftApiAllowedToServiceRole', has_function_privilege('service_role',
        'public.admin_issue_gifted_subscription(uuid,uuid,text,text,uuid)', 'EXECUTE'),
      'noReversalEventType', not exists(select 1 from pg_constraint c
        where c.conrelid='public.free_chat_reward_withdrawal_events'::regclass and c.contype='c'
          and pg_get_constraintdef(c.oid) like '%withdrawal_reversed%')
    )::text
  `]));
  for (const [key, value] of Object.entries(state)) assert.equal(value, true, `${label}: ${key}`);
  console.log(`PASS: ${label} migration state, production withdrawal constraints, RLS, grants, and disabled-by-default policy`);
}

function applyMigration(database) {
  for (const migrationPath of migrationPaths) psql(database, ['-f', migrationPath]);
  const applied = psql(database, ['-c', `
    select count(*) from public.free_chat_reward_policy_control
    where singleton and not enabled and effective_at is null
  `]);
  assert.equal(applied, '1', `${database}: migration must leave the policy disabled.`);
}

async function testConcurrentPolicyDeactivation(database, label) {
  const actor = psql(database, ['-c', `select user_id from public.admin_staff_roles
    where role='super_admin' order by assigned_at limit 1`]);
  assert.match(actor, /^[0-9a-f-]{36}$/i, `${label}: policy concurrency actor`);
  const setupOperation = randomUUID();
  psql(database, ['-c', `set request.jwt.claims='{"role":"service_role"}'`, '-c',
    `select public.configure_free_chat_reward_policy(${q(actor)},true,'Concurrent activation setup',${q(setupOperation)})`]);
  const before = Number(psql(database, ['-c', `select count(*) from public.free_chat_reward_policy_audit`]));
  const reason = 'Concurrent deactivation serialization test';
  const calls = [randomUUID(), randomUUID()].map(operationId => startPsql(database, [
    '-c', `set request.jwt.claims='{"role":"service_role"}'`, '-c',
    `select public.configure_free_chat_reward_policy(${q(actor)},false,${q(reason)},${q(operationId)})`,
  ]));
  const results = await Promise.allSettled(calls.map(call => call.done));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1,
    `${label}: one concurrent deactivation must succeed`);
  const rejected = results.find(result => result.status === 'rejected');
  assert.ok(rejected && /Policy is already inactive/.test(String(rejected.reason)),
    `${label}: duplicate concurrent transition must be rejected after serialization`);
  const after = JSON.parse(psql(database, ['-c', `select json_build_object(
    'auditDelta',(select count(*) from public.free_chat_reward_policy_audit)-${before},
    'raceActions',(select count(*) from public.free_chat_reward_policy_audit where reason=${q(reason)}),
    'inactive',(select not enabled from public.free_chat_reward_policy_control where singleton)
  )::text`]));
  assert.deepEqual(after, { auditDelta: 1, raceActions: 1, inactive: true },
    `${label}: policy action history and final state after concurrent deactivation`);
  console.log(`PASS: ${label} concurrent policy transitions serialize and write one deactivation audit event`);
}

function seedExistingInstallation(database) {
  const users = Object.fromEntries(['historic', 'stack', 'basicStack', 'spinStack', 'inconsistent'].map(name => [name, randomUUID()]));
  const withdrawal = randomUUID();
  const sql = `
    insert into auth.users(id) values ${Object.values(users).map(id => `(${q(id)})`).join(',')};
    insert into public.withdrawals(
      user_id,idempotency_key,destination_wallet,destination_token_account,requested_diamonds,
      gross_usdc_base_units,fee_usdc_base_units,net_usdc_base_units,diamonds_per_usdc_snapshot,
      fee_bps_snapshot,processing_notice_hours_snapshot,network_snapshot,usdc_mint_snapshot,
      status,submitted_at,completed_at,verified_payout_signature
    ) values(
      ${q(users.historic)},${q(randomUUID())},'${'1'.repeat(32)}','${'2'.repeat(32)}',100,
      1000000,100000,900000,100,1000,24,'mainnet-beta',
      'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v','completed',
      clock_timestamp()-interval '20 days',clock_timestamp()-interval '19 days',${q(`historical-${withdrawal}`)}
    );
    insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at,earned_diamonds) values
      (${q(users.stack)},'elite','active',now()-interval '31 days',now()-interval '1 day',0),
      (${q(users.stack)},'starter','active',now()-interval '1 day',now()+interval '29 days',0),
      (${q(users.stack)},'pro','expired',now()-interval '60 days',now()-interval '30 days',0),
      (${q(users.basicStack)},'pro','active',now()-interval '31 days',now()-interval '1 day',0),
      (${q(users.basicStack)},'basic','active',now()-interval '1 day',now()+interval '29 days',0),
      (${q(users.inconsistent)},'basic','expired',now()-interval '1 day',now()+interval '29 days',0);
    with start_time as (select clock_timestamp() as at),
    spin_starter as (
      insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at,earned_diamonds)
      select ${q(users.spinStack)},'starter','active',at,at+interval '30 days',0 from start_time
      returning id,user_id,activated_at,expires_at
    ),
    spin_basic as (
      insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at,earned_diamonds)
      select ${q(users.spinStack)},'basic','active',at,at+interval '30 days',0 from start_time
      returning id
    ),
    spin_result as (
      insert into game_private.diamond_spin_results(
        request_id,user_id,wager,kind,model_version,grid,gross,player_credit,fee,pnl
      ) select gen_random_uuid(),user_id,10,'paid',1,
        array[1,2,3,4,5,2,3,4,5,1,3,4,5,1,2]::smallint[],0,0,1,9
        from spin_starter returning id,user_id
    )
    insert into game_private.diamond_spin_gold_rewards(spin_id,user_id,subscription_id,granted_at,expires_at)
      select r.id,r.user_id,s.id,s.activated_at,s.expires_at from spin_result r cross join spin_starter s;
  `;
  psql(database, ['-c', sql]);
  return users;
}

function assertHistoricalBackfill(database, users) {
  const outcomes = JSON.parse(psql(database, ['-c', `
    select json_build_object(
      'withdrawalPreserved', (select count(*)=1 from public.withdrawals
        where user_id=${q(users.historic)} and status='completed'),
      'noHistoricalPolicyEvent', not exists(select 1 from public.free_chat_reward_withdrawal_events
        where user_id=${q(users.historic)}),
      'staleEliteUnassigned', (select membership_cycle_id is null from public.user_subscriptions
        where user_id=${q(users.stack)} and plan_id='elite'),
      'currentStarterAssigned', (select membership_cycle_id is not null from public.user_subscriptions
        where user_id=${q(users.stack)} and plan_id='starter'),
      'expiredProUnassigned', (select membership_cycle_id is null from public.user_subscriptions
        where user_id=${q(users.stack)} and plan_id='pro'),
      'expiredProWithActiveBasic', (select pro.membership_cycle_id is null and basic.membership_cycle_id is not null
        from public.user_subscriptions pro join public.user_subscriptions basic using(user_id)
        where pro.user_id=${q(users.basicStack)} and pro.plan_id='pro' and basic.plan_id='basic'),
      'activeSpinOriginBackfilled', (select membership_origin='diamond_spin'
        from public.user_subscriptions where user_id=${q(users.spinStack)} and plan_id='starter'),
      'activeSpinAndBasicShareCycle', (select count(distinct membership_cycle_id)=1
        from public.user_subscriptions where user_id=${q(users.spinStack)} and status='active'),
      'inconsistentExpiredStatusUnassigned', (select membership_cycle_id is null from public.user_subscriptions
        where user_id=${q(users.inconsistent)} and plan_id='basic')
    )::text
  `]));
  for (const [key, value] of Object.entries(outcomes)) assert.equal(value, true, `existing installation: ${key}`);
  console.log('PASS: existing-install data preserved; expired and inconsistent rows do not enter current membership cycles');
}

async function testConcurrentGrantAndGift(database, label) {
  const recipient = randomUUID();
  const key = randomUUID();
  psql(database, ['-c', `
    insert into auth.users(id) values(${q(recipient)});
    insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at)
      values(${q(recipient)},'starter','active',now()-interval '1 day',now()+interval '29 days');
    update public.user_subscriptions set activated_at=now()-interval '31 days',expires_at=now()-interval '1 day'
      where user_id=${q(recipient)} and plan_id='starter';
  `]);
  const cycle = psql(database, ['-c', `select membership_cycle_id from public.user_subscriptions
    where user_id=${q(recipient)} and plan_id='starter'`]);
  const actor = psql(database, ['-c', `select user_id from public.admin_staff_roles
    where role='super_admin' order by assigned_at limit 1`]);
  assert.match(cycle, /^[0-9a-f-]{36}$/i, `${label}: concurrent fixture cycle`);
  assert.match(actor, /^[0-9a-f-]{36}$/i, `${label}: super-admin gift actor`);

  const grant = startPsql(database, [
    '-c', `set request.jwt.claims='{"role":"service_role"}'`,
    '-c', 'begin',
    '-c', `select pg_advisory_xact_lock(hashtextextended(${q(recipient)}::text,0))`,
    '-c', "select 'USER_LOCK_HELD'",
    '-c', 'select pg_sleep(0.5)',
    '-c', `select public.grant_complimentary_free_plan_for_cycle(${q(cycle)})`,
    '-c', 'commit',
  ]);
  await waitForOutput(grant, 'USER_LOCK_HELD');
  const gift = startPsql(database, [
    '-c', `set request.jwt.claims='{"role":"service_role"}'`,
    '-c', 'begin',
    '-c', `select public.admin_issue_gifted_subscription(${q(actor)},${q(recipient)},'basic','Concurrent membership race',${q(key)})`,
    '-c', 'commit',
  ]);
  await Promise.all([grant.done, gift.done]);
  const outcome = JSON.parse(psql(database, ['-c', `
    select json_build_object(
      'activeGift', exists(select 1 from public.user_subscriptions
        where user_id=${q(recipient)} and membership_origin='gifted' and status='active'
          and activated_at<=clock_timestamp() and expires_at>clock_timestamp()),
      'supersededCompGrant', exists(select 1 from public.complimentary_free_plan_entitlements
        where user_id=${q(recipient)} and superseded_at is not null),
      'oneActivePlan', (select count(*)=1 from public.user_subscriptions
        where user_id=${q(recipient)} and status='active'
          and activated_at<=clock_timestamp() and expires_at>clock_timestamp())
    )::text
  `]));
  for (const [key, value] of Object.entries(outcome)) assert.equal(value, true, `${label}: concurrent grant/gift ${key}`);
  console.log(`PASS: ${label} concurrent complimentary grant and gifted activation serialize without overlap`);
}

try {
  createClone(cleanDatabase);
  createClone(historicalDatabase);
  const historicUsers = seedExistingInstallation(historicalDatabase);
  for (const [database, label] of [[cleanDatabase, 'clean database'], [historicalDatabase, 'existing installation']]) {
    applyMigration(database);
    assertPostMigrationState(database, label);
    psql(database, ['-c', `set request.jwt.claims='{"role":"service_role"}'`, '-f', regressionPath]);
    console.log(`PASS: ${label} lifecycle regression SQL against the real migration chain`);
    await testConcurrentPolicyDeactivation(database, label);
    await testConcurrentGrantAndGift(database, label);
  }
  assertHistoricalBackfill(historicalDatabase, historicUsers);
  console.log('PASS: both disposable PostgreSQL databases passed; migration files and baseline were not modified');
} finally {
  for (const database of created.reverse()) {
    psql('postgres', ['-c', `drop database if exists ${quotedDb(database)} with (force)`]);
  }
}
