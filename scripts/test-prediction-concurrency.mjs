import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const host = process.env.PGHOST || '127.0.0.1';
const port = process.env.PGPORT || '54322';
if (!['127.0.0.1', 'localhost', '::1'].includes(host) || port !== '54322') throw new Error('Concurrency test requires local Supabase on port 54322');
const db = `prediction_test_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
const directory = mkdtempSync(join(tmpdir(), 'prediction-race-'));
const dump = join(directory, 'schema.dump');
const env = { ...process.env, PGHOST: host, PGPORT: port, PGUSER: process.env.PGUSER || 'postgres' };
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
  run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-f', 'supabase/migrations/202611080001_predict_number.sql'], db);
  const a = randomUUID(), b = randomUUID();
  const metadata = (username) => `'{"username":"${username}","terms_version":"2026-10-30","terms_accepted":true}'::jsonb`;
  sql(`insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values
    ('00000000-0000-0000-0000-000000000000','${a}','authenticated','authenticated','predict-race-${a}@example.invalid','',now(),'{}',${metadata('PredRaceOne')},now(),now()),
    ('00000000-0000-0000-0000-000000000000','${b}','authenticated','authenticated','predict-race-${b}@example.invalid','',now(),'{}',${metadata('PredRaceTwo')},now(),now());
    insert into public.diamond_wallets(user_id,available_diamonds) values('${a}',10),('${b}',10) on conflict(user_id) do update set available_diamonds=10,reserved_diamonds=0,burned_diamonds=0;
    update public.prediction_config set enabled=true,auto_create=true,entry_cost=10,max_user_diamonds=20,max_pool=10,fee_bps=1000,duration_seconds=3600,audience='everyone' where id=1;
    select public.prediction_accept_terms('${a}','2026-11-08'); select public.prediction_accept_terms('${b}','2026-11-08');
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
  process.stdout.write('Concurrent last-slot, same-wallet spending, and double-claim checks passed.\n');
} finally {
  if (created) {
    const dropped = spawnSync('dropdb', ['--if-exists', '--force', db], { env: { ...env, PGDATABASE: 'postgres' }, encoding: 'utf8', timeout: 30000 });
    if (dropped.status !== 0) { process.stderr.write(`Temporary database cleanup failed: ${dropped.stderr}\n`); process.exitCode = 1; }
  }
  rmSync(directory, { recursive: true, force: true });
}
