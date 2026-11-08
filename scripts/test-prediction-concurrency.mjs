import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.PREDICTION_TEST_TARGET !== 'disposable-local-supabase') throw new Error('Set PREDICTION_TEST_TARGET=disposable-local-supabase only for an isolated local Supabase instance');
if (process.env.DATABASE_URL || process.env.PGSERVICE || process.env.PGSERVICEFILE) throw new Error('Unset DATABASE_URL and PostgreSQL service-file settings before concurrency tests');
const host = '127.0.0.1';
const port = '54322';
const migrations = readdirSync('supabase/migrations').filter((file) => /^20261108000[1-5]_.*\.sql$/.test(file)).sort();
if (migrations.length !== 5 || migrations.some((file, index) => !file.startsWith(`20261108000${index + 1}_`))) throw new Error('Required prediction migrations 202611080001 through 202611080005 are missing or out of order');
const db = `prediction_test_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
const directory = mkdtempSync(join(tmpdir(), 'prediction-race-'));
const dump = join(directory, 'schema.dump');
const env = { PATH: process.env.PATH, HOME: process.env.HOME, PGHOST: host, PGPORT: port, PGUSER: 'postgres', PGCONNECT_TIMEOUT: '3' };
let created = false;
function run(command, args, database = 'postgres') {
  const result = spawnSync(command, args, { env: { ...env, PGDATABASE: database }, encoding: 'utf8', timeout: 120000 });
  if (result.error || result.status !== 0) throw new Error(`${command} failed: ${result.error?.message || result.stderr?.slice(0, 1000) || result.status}`);
  return result.stdout.trim();
}
function sql(query) { return run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-Atc', query], db); }
function attempt(query) {
  return new Promise((resolve) => {
    const child = spawn('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-Atc', query], { env: { ...env, PGDATABASE: db } });
    let output = '', errors = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { errors += chunk; });
    child.on('close', (code) => resolve({ code, output, errors }));
    child.on('error', (error) => resolve({ code: 1, output, errors: error.message }));
  });
}
function assert(condition, message) { if (!condition) throw new Error(message); }
try {
  run('createdb', ['-T', 'template0', db]); created = true;
  run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-c', 'drop schema public cascade;'], db);
  run('pg_dump', ['--schema-only', '--format=custom', '--schema=public', '--schema=auth', '--schema=extensions', `--file=${dump}`, '--dbname=postgres']);
  run('pg_restore', ['--no-owner', '--no-acl', '--exit-on-error', `--dbname=${db}`, dump], db);
  run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-c', 'create extension if not exists pgcrypto with schema extensions;'], db);
  for (const migration of migrations) run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-f', `supabase/migrations/${migration}`], db);
  const a = randomUUID(), b = randomUUID(), c = randomUUID();
  const metadata = (username) => `'{"username":"${username}","terms_version":"2026-10-30","terms_accepted":true}'::jsonb`;
  sql(`insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values
    ('00000000-0000-0000-0000-000000000000','${a}','authenticated','authenticated','predict-race-${a}@example.invalid','',now(),'{}',${metadata('PredRaceOne')},now(),now()),
    ('00000000-0000-0000-0000-000000000000','${b}','authenticated','authenticated','predict-race-${b}@example.invalid','',now(),'{}',${metadata('PredRaceTwo')},now(),now()),
    ('00000000-0000-0000-0000-000000000000','${c}','authenticated','authenticated','predict-race-${c}@example.invalid','',now(),'{}',${metadata('PredRaceThree')},now(),now());
    insert into public.diamond_wallets(user_id,available_diamonds) values('${a}',10),('${b}',10),('${c}',100) on conflict(user_id) do update set available_diamonds=excluded.available_diamonds,reserved_diamonds=0,burned_diamonds=0;
    update public.prediction_config set enabled=true,auto_create=true,entry_cost=10,max_user_diamonds=20,max_pool=10,fee_bps=1000,duration_seconds=3600,audience='everyone' where id=1;
    select public.prediction_accept_terms('${a}','2026-11-08'); select public.prediction_accept_terms('${b}','2026-11-08'); select public.prediction_accept_terms('${c}','2026-11-08');
    insert into public.admin_staff_roles(user_id,role) values('${a}','super_admin');`);
  const round = sql('select public.prediction_create_round(null,clock_timestamp());').split('\n').at(-1);
  const enter = (user) => `select public.prediction_enter('${user}','${round}',array[0],array['${randomUUID()}'::uuid]);`;
  const first = await Promise.all([attempt(enter(a)), attempt(enter(b))]);
  assert(first.filter((r) => r.code === 0).length === 1, `Expected one last-slot success, got ${first.map((r) => r.code).join(',')}`);
  assert(sql(`select pool||','||entry_count from public.prediction_rounds where id='${round}';`) === '10,1', 'Pool cap exceeded');
  assert(sql(`select sum(available_diamonds+reserved_diamonds+burned_diamonds) from public.diamond_wallets where user_id in ('${a}','${b}');`) === '20', 'Wallet conservation failed after last-slot race');
  sql(`select public.prediction_cancel('${a}','${round}','Local concurrency fixture cleanup');`);
  sql('update public.prediction_config set max_pool=20 where id=1;');
  const round2 = sql('select public.prediction_create_round(null,clock_timestamp());').split('\n').at(-1);
  const spend = () => `select public.prediction_enter('${a}','${round2}',array[0],array['${randomUUID()}'::uuid]);`;
  const second = await Promise.all([attempt(spend()), attempt(spend())]);
  assert(second.filter((r) => r.code === 0).length === 1, `Expected one wallet-spend success, got ${second.map((r) => r.code).join(',')}`);
  assert(sql(`select pool||','||entry_count from public.prediction_rounds where id='${round2}';`) === '10,1', 'Double spending created extra entries');
  assert(sql(`select available_diamonds||','||reserved_diamonds from public.diamond_wallets where user_id='${a}';`) === '0,10', 'Wallet balance invalid after concurrent spending');
  sql(`select public.prediction_cancel('${a}','${round2}','Local claim race fixture cleanup');`);
  sql('update public.prediction_config set max_pool=10 where id=1;');
  const round3 = sql('select public.prediction_create_round(null,clock_timestamp());').split('\n').at(-1);
  const winning = sql(`select (game_private.prediction_draw(seed,'${round3}',0,9)->>'number') from game_private.prediction_seeds where round_id='${round3}';`);
  sql(`select public.prediction_enter('${a}','${round3}',array[${winning}],array['${randomUUID()}'::uuid]);`);
  sql(`alter table public.prediction_rounds disable trigger prediction_round_snapshot_immutable;
    update public.prediction_rounds set opens_at=clock_timestamp()-interval '2 minutes',closes_at=clock_timestamp()-interval '1 minute' where id='${round3}';
    select public.prediction_finalize('${round3}');`);
  const allocation = sql(`select id from public.prediction_allocations where round_id='${round3}';`);
  const claim = () => `select public.prediction_claim('${a}','${allocation}');`;
  const claims = await Promise.all([attempt(claim()), attempt(claim())]);
  assert(claims.every((r) => r.code === 0), 'Concurrent idempotent claims failed');
  assert(sql(`select count(*) from public.prediction_wallet_ledger where allocation_id='${allocation}' and event_type='claim';`) === '1', 'Concurrent claim credited twice');
  assert(sql(`select available_diamonds||','||reserved_diamonds||','||burned_diamonds from public.diamond_wallets where user_id='${a}';`) === '9,0,1', 'Concurrent claim wallet balance mismatch');

  // Two simultaneous Claim All calls race with creation of the next round.
  sql('update public.prediction_config set max_pool=20,max_user_diamonds=20 where id=1;');
  const round4 = sql('select public.prediction_create_round(null,clock_timestamp());').split('\n').at(-1);
  const winning4 = sql(`select (game_private.prediction_draw(seed,'${round4}',0,9)->>'number') from game_private.prediction_seeds where round_id='${round4}';`);
  sql(`select public.prediction_enter('${c}','${round4}',array[${winning4},${winning4}],array['${randomUUID()}'::uuid,'${randomUUID()}'::uuid]);
    alter table public.prediction_rounds disable trigger prediction_round_snapshot_immutable;
    update public.prediction_rounds set opens_at=clock_timestamp()-interval '2 minutes',closes_at=clock_timestamp()-interval '1 minute' where id='${round4}';
    select public.prediction_finalize('${round4}');`);
  const allocated = sql(`select count(*) from public.prediction_allocations where round_id='${round4}' and user_id='${c}';`);
  assert(allocated === '2', 'Multi-entry winner fixture did not create two allocations');
  const [bulk1, bulk2, createNext] = await Promise.all([
    attempt(`select public.prediction_claim_all('${c}');`),
    attempt(`select public.prediction_claim_all('${c}');`),
    attempt('select public.prediction_create_round(null,clock_timestamp());'),
  ]);
  assert([bulk1, bulk2, createNext].every((r) => r.code === 0), 'Concurrent Claim All / round creation failed');
  assert(sql(`select count(*) from public.prediction_wallet_ledger where round_id='${round4}' and user_id='${c}' and event_type='claim';`) === '2', 'Concurrent Claim All credited an allocation more than once or missed one');
  assert(sql(`select available_diamonds||','||reserved_diamonds||','||burned_diamonds from public.diamond_wallets where user_id='${c}';`) === '98,0,2', 'Claim All wallet reconciliation failed');
  const createdNextRound = createNext.output.trim().split('\n').at(-1);
  assert(/^[0-9a-f-]{36}$/i.test(createdNextRound), 'Concurrent round creation returned an invalid id');
  sql(`select public.prediction_cancel('${a}','${createdNextRound}','Concurrent claim test cleanup');`);

  // Claim All and individual claim serialize on the same allocation.
  sql('update public.prediction_config set max_pool=10 where id=1;');
  const round5 = sql('select public.prediction_create_round(null,clock_timestamp());').split('\n').at(-1);
  const winning5 = sql(`select (game_private.prediction_draw(seed,'${round5}',0,9)->>'number') from game_private.prediction_seeds where round_id='${round5}';`);
  sql(`select public.prediction_enter('${c}','${round5}',array[${winning5}],array['${randomUUID()}'::uuid]);
    alter table public.prediction_rounds disable trigger prediction_round_snapshot_immutable;
    update public.prediction_rounds set opens_at=clock_timestamp()-interval '2 minutes',closes_at=clock_timestamp()-interval '1 minute' where id='${round5}';
    select public.prediction_finalize('${round5}');`);
  const allocation5 = sql(`select id from public.prediction_allocations where round_id='${round5}' and user_id='${c}';`);
  sql(`insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at) values('${c}','starter','active',now()-interval '31 days',now()-interval '1 day');`);
  const [bulkVsSingle, duplicateInvalid] = await Promise.all([
    attempt(`select public.prediction_claim_all('${c}');`),
    attempt(`select public.prediction_claim('${c}','${allocation5}');`),
  ]);
  assert(bulkVsSingle.code === 0 && duplicateInvalid.code === 0, 'Claim All versus individual claim failed');
  assert(sql(`select count(*) from public.prediction_wallet_ledger where allocation_id='${allocation5}' and event_type='claim';`) === '1', 'Claim All versus individual claim credited twice');
  assert(sql(`select available_diamonds from public.diamond_wallets where user_id='${c}';`) === '97', 'Claim after membership expiration did not reconcile');
  const invalid = await attempt(`select public.prediction_claim('${c}','${randomUUID()}');`);
  assert(invalid.code !== 0, 'Invalid allocation claim unexpectedly succeeded');
  assert(sql(`select available_diamonds from public.diamond_wallets where user_id='${c}';`) === '97', 'Invalid claim changed wallet balance');

  // A claim and an entry reserve contend on the same wallet row.
  const round6 = sql('select public.prediction_create_round(null,clock_timestamp());').split('\n').at(-1);
  const winning6 = sql(`select (game_private.prediction_draw(seed,'${round6}',0,9)->>'number') from game_private.prediction_seeds where round_id='${round6}';`);
  sql(`select public.prediction_enter('${c}','${round6}',array[${winning6}],array['${randomUUID()}'::uuid]);
    update public.prediction_rounds set opens_at=clock_timestamp()-interval '2 minutes',closes_at=clock_timestamp()-interval '1 minute' where id='${round6}';
    select public.prediction_finalize('${round6}');`);
  const round7 = sql('select public.prediction_create_round(null,clock_timestamp());').split('\n').at(-1);
  const [claimDuringSpend, spendDuringClaim] = await Promise.all([
    attempt(`select public.prediction_claim_all('${c}');`),
    attempt(`select public.prediction_enter('${c}','${round7}',array[0],array['${randomUUID()}'::uuid]);`),
  ]);
  assert(claimDuringSpend.code === 0 && spendDuringClaim.code === 0, 'Concurrent claim and wallet reservation failed');
  assert(sql(`select available_diamonds||','||reserved_diamonds from public.diamond_wallets where user_id='${c}';`) === '86,10', 'Concurrent claim and spend wallet state did not reconcile');
  assert(sql(`select count(*) from public.prediction_wallet_ledger where user_id='${c}' and round_id='${round6}' and event_type='claim';`) === '1', 'Claim concurrent with wallet activity was not recorded exactly once');
  sql(`select public.prediction_cancel('${a}','${round7}','Concurrent wallet activity test cleanup');`);
  process.stdout.write('Concurrent entry, settlement retry, individual/Claim All races, and round-creation checks passed.\n');
} finally {
  if (created) {
    const dropped = spawnSync('dropdb', ['--if-exists', '--force', db], { env: { ...env, PGDATABASE: 'postgres' }, encoding: 'utf8', timeout: 30000 });
    if (dropped.status !== 0) { process.stderr.write(`Temporary database cleanup failed: ${dropped.stderr}\n`); process.exitCode = 1; }
  }
  rmSync(directory, { recursive: true, force: true });
}
