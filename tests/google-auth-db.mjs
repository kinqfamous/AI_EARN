// Requires a disposable PostgreSQL cluster on a local Unix socket and psql.
// GOOGLE_AUTH_TEST_DB_SOCKET=/tmp/test-postgres GOOGLE_AUTH_TEST_DB_PORT=55426 node tests/google-auth-db.mjs
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const socket = process.env.GOOGLE_AUTH_TEST_DB_SOCKET;
const port = process.env.GOOGLE_AUTH_TEST_DB_PORT;
assert.match(socket ?? '', /^\/tmp\//, 'Use a disposable Unix socket in /tmp');
assert.match(port ?? '', /^\d{4,5}$/);
const tools = ['-h', socket, '-p', port, '-U', 'postgres'];
const database = 'aiearn_google_test_' + randomUUID().replaceAll('-', '');
const admin = ['-X', ...tools, '-v', 'ON_ERROR_STOP=1', '-d', 'postgres'];
const args = ['-X', ...tools, '-v', 'ON_ERROR_STOP=1', '-At', '-d', database];
const run = sql => execFileSync('psql', [...args, '-c', sql], { encoding: 'utf8' }).trim();
const apply = name => readFileSync(new URL(`../supabase/migrations/${name}.sql`, import.meta.url), 'utf8');
const before = (file, marker) => {
  const end = file.indexOf(marker);
  assert.ok(end > 0);
  return file.slice(0, end);
};

execFileSync('psql', [...admin, '-c', `create database ${database}`]);
execFileSync('psql', [...admin, '-c', `do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
  if not exists (select 1 from pg_roles where rolname='authenticator') then create role authenticator; end if;
end $$`]);
try {
  run(`
    create schema auth;
    grant usage on schema auth to anon, authenticated, service_role;
    create table auth.users (
      id uuid primary key, email text, email_confirmed_at timestamptz, created_at timestamptz default now(),
      raw_user_meta_data jsonb, raw_app_meta_data jsonb
    );
    create table auth.identities (user_id uuid references auth.users(id), provider text, identity_data jsonb);
    create function auth.jwt() returns jsonb language sql stable as
      $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as
      $$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), auth.jwt()->>'sub')::uuid $$;
    create table public.account_enforcement_events (
      id bigint generated always as identity, target_user_id uuid, action text, expires_at timestamptz, created_at timestamptz default now()
    );
    create table public.user_subscriptions (user_id uuid, plan_id text, status text, activated_at timestamptz, expires_at timestamptz);
  `);
  const wallet = apply('202610300001_stack_subscription_rewards');
  run(before(wallet.slice(wallet.indexOf('create table if not exists public.diamond_wallets')), 'create table if not exists public.chat_reward_ledger'));
  run(before(apply('202610300002_referrals'), '-- Called only from the successful chat reward transaction'));
  run(before(apply('202610300004_profiles_leaderboard'), 'create or replace function public.set_public_payout_visibility'));
  run(apply('202610300006_profile_trigger_legacy_id'));
  const rbac = apply('202610300007_admin_moderator_rbac');
  run(before(rbac.slice(rbac.indexOf('create or replace function public.admin_user_is_restricted')), 'create or replace function public.admin_bootstrap_primary'));
  run(apply('202610300020_versioned_terms_acceptance'));
  run(apply('202610300021_canonical_profile_signup_trigger'));

  const linked = 'a6300000-0000-4000-8000-000000000001';
  const fresh = 'a6400000-0000-4000-8000-000000000001';
  const parallel = 'a6500000-0000-4000-8000-000000000001';
  run(`
    insert into auth.users (id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data)
    values ('${linked}','existing@example.test',now(),'{"username":"ExistingName","terms_version":"2026-10-30","terms_accepted":"true"}','{"provider":"email","providers":["email"]}');
    insert into public.diamond_wallets(user_id,available_diamonds) values ('${linked}',543);
    insert into public.user_subscriptions values ('${linked}','starter','active',now(),now()+interval '1 month');
  `);
  run(apply('202611250002_google_auth_onboarding'));
  run(apply('202612040002_google_referral_attribution_outcomes'));
  const emailCode = run(`select referral_code from public.referral_profiles where user_id='${linked}'`);
  assert.match(emailCode, /^EARN[A-Z2-9]{8}$/);

  run(`
    update auth.users set raw_app_meta_data='{"provider":"email","providers":["email","google"]}' where id='${linked}';
    insert into auth.identities values ('${linked}','google','{"email":"existing@example.test","email_verified":true}');
    insert into auth.users (id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data)
    values ('${fresh}','new@example.test',now(),'{}','{"provider":"google","providers":["google"]}'),
           ('${parallel}','parallel@example.test',now(),'{}','{"provider":"google","providers":["google"]}');
  `);
  const state = id => run(`select public.google_account_state('${id}')`);
  const complete = (id, name, ref = '', version = '2026-10-30') =>
    `select public.complete_google_onboarding('${id}','${name}','${ref}','${version}')`;
  const counts = id => run(`
    select (select count(*) from public.profiles where user_id='${id}'),
           (select count(*) from public.referral_profiles where user_id='${id}'),
           (select count(*) from public.diamond_wallets where user_id='${id}'),
           (select count(*) from public.terms_acceptances where user_id='${id}'),
           (select count(*) from public.referral_relationships where referred_user_id='${id}')
  `);
  assert.equal(state(fresh), 'INVALID_GOOGLE_IDENTITY');
  assert.equal(counts(fresh), '1|1|0|0|0');
  run(`insert into auth.identities values
    ('${fresh}','google','{"email":"new@example.test","email_verified":false}'),
    ('${parallel}','google','{"email":"parallel@example.test","email_verified":true}')`);
  assert.equal(run(complete(fresh, 'ChosenName')), 'INVALID_GOOGLE_IDENTITY');
  run(`update auth.identities set identity_data='{"email":"new@example.test","email_verified":true}' where user_id='${fresh}'`);
  assert.equal(state(fresh), 'PENDING');

  const request = (id, method = 'oauth') =>
    `set role authenticated; set request.jwt.claims = '{"sub":"${id}","role":"authenticated","app_metadata":{"providers":["email","google"]},"amr":[{"method":"${method}"}]}';`;
  const preRequest = 'select public.enforce_google_data_access()';
  assert.throws(() => run(request(fresh) + preRequest), /Complete account setup/);
  assert.throws(() => run(request(fresh, 'password') + preRequest), /Complete account setup/);
  assert.throws(() => run(request(fresh) + complete(fresh, 'ChosenName')), /permission denied/);
  assert.throws(() => run(`
    insert into auth.users (id,email,raw_user_meta_data,raw_app_meta_data)
    values (gen_random_uuid(),'forged@example.test','{"provider":"google"}','{"provider":"email"}')
  `), /Terms & Conditions/);
  assert.equal(run(complete(fresh, 'ChosenName', emailCode, 'wrong-version')), 'TERMS_REQUIRED');
  assert.equal(run(complete(fresh, 'existingname', emailCode)), 'USERNAME_TAKEN');
  const invalidReferral = emailCode === 'EARNZZZZZZZZ' ? 'EARNYYYYYYYY' : 'EARNZZZZZZZZ';
  assert.equal(run(complete(fresh, 'ChosenName', invalidReferral)), 'READY|INVALID_CODE');
  assert.equal(counts(fresh), '1|1|1|1|0');
  assert.equal(run(`select username from public.profiles where user_id='${fresh}'`), 'ChosenName');

  assert.equal(run(complete(fresh, 'IgnoredRetry', emailCode)), 'READY|ATTRIBUTED');
  assert.equal(run(complete(fresh, 'IgnoredRetry', invalidReferral)), 'READY|ATTRIBUTION_LOCKED');
  assert.equal(counts(fresh), '1|1|1|1|1');
  assert.equal(run(`select referrer_user_id from public.referral_relationships where referred_user_id='${fresh}'`), linked);
  assert.equal(run(`select username from public.profiles where user_id='${fresh}'`), 'ChosenName');
  assert.equal(run(`select available_diamonds from public.diamond_wallets where user_id='${fresh}'`), '0');
  run(request(fresh) + preRequest);

  assert.equal(state(linked), 'READY');
  assert.equal(run(complete(linked, 'IgnoredNewName', emailCode)), 'READY|NONE');
  assert.equal(run(`select p.username,w.available_diamonds,s.plan_id,r.referral_code from public.profiles p
    join public.diamond_wallets w using(user_id) join public.user_subscriptions s using(user_id)
    join public.referral_profiles r using(user_id) where p.user_id='${linked}'`), `ExistingName|543|starter|${emailCode}`);
  run(`insert into public.account_enforcement_events(target_user_id,action,expires_at)
    values ('${fresh}','suspend',now()+interval '1 day'), ('${linked}','block',null)`);
  for (const id of [linked, fresh]) {
    assert.equal(state(id), 'ACCOUNT_RESTRICTED');
    assert.throws(() => run(request(id) + preRequest), /cannot access this resource/);
  }
  run(request(linked, 'password') + preRequest);

  const call = promisify(execFile);
  const first = call('psql', [...args, '-c', `begin; ${complete(parallel, 'ParallelName', emailCode)}; select pg_sleep(0.5); commit;`]);
  const second = call('psql', [...args, '-c', complete(parallel, 'ParallelName', emailCode)]);
  for (const result of await Promise.all([first, second])) assert.match(result.stdout, /READY/);
  assert.equal(counts(parallel), '1|1|1|1|1');
  assert.match(run(`select s.setconfig from pg_db_role_setting s where s.setrole = 'authenticator'::regrole`), /pgrst.db_pre_request=public.enforce_google_data_access/);
  console.log('PASS repeated and concurrent Google completion, existing account preservation, referrals, terms, verification and access restrictions');
} finally {
  execFileSync('psql', [...admin, '-c', `drop database ${database}`]);
}
