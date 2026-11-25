// Use a disposable PostgreSQL cluster on a local Unix socket.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const socket = process.env.ACCOUNT_DELETION_TEST_DB_SOCKET;
const port = process.env.ACCOUNT_DELETION_TEST_DB_PORT;
assert.match(socket ?? '', /^\/tmp\//);
assert.match(port ?? '', /^\d{4,5}$/);
const client = ['-X', '-h', socket, '-p', port, '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'];
const database = 'account_closure_test_' + randomUUID().replaceAll('-', '');
const admin = [...client, '-d', 'postgres'];
const args = [...client, '-Atq', '-d', database];
const run = sql => execFileSync('psql', [...args, '-c', sql], { encoding: 'utf8' }).trim();
const user = randomUUID();
const other = randomUUID();
const zero = randomUUID();
const request = randomUUID();
const burn = (id, amount, requestId = request) =>
  `select account_closure_private.burn_remaining_diamonds('${requestId}','${id}',${amount})`;

execFileSync('psql', [...admin, '-c', `create database ${database}`]);
try {
  run(`
    do $$ begin
      if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
      if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
      if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
    end $$;
    create schema auth;
    create schema game_private;
    create table auth.users(id uuid primary key);
    create table diamond_wallets(user_id uuid primary key references auth.users on delete cascade,
      available_diamonds bigint not null default 0, reserved_diamonds bigint not null default 0,
      burned_diamonds bigint not null default 0, updated_at timestamptz);
    create table payment_intents(user_id uuid,status text);
    create table crypto_payments(user_id uuid,status text);
    create table withdrawals(id uuid,user_id uuid,status text,completed_at timestamptz,verified_payout_signature text);
    create table game_private.stake_positions(user_id uuid,shares numeric,protected bigint);
    create table game_private.stake_unstakes(user_id uuid,completed_at timestamptz);
    create table diamond_flip_positions(user_id uuid,shares numeric,claimable bigint);
    create table diamond_flip_withdrawals(user_id uuid,status text);
    create table diamond_flip_flips(user_id uuid,status text);
    create table prediction_entries(user_id uuid,round_id uuid);
    create table prediction_rounds(id uuid,status text);
    create table prediction_allocations(user_id uuid,claimed_at timestamptz);
    create table referral_commission_events(referrer_user_id uuid,settlement_status text);
    create table referral_reward_ledger(referrer_user_id uuid,event_type text,claimed_at timestamptz,diamonds bigint);
    create table referral_daily_settlements(referrer_user_id uuid,status text,settlement_date_utc date,fractional_units_carried_forward bigint);
    create table chat_reward_requests(user_id uuid,status text,created_at timestamptz,free_reward boolean,reward_diamonds bigint,chat_request_id uuid);
    create table eligible_chat_earning_events(user_id uuid,eligible_diamonds bigint,chat_request_id uuid);
    create table chat_reward_ledger(user_id uuid,diamonds bigint,chat_request_id uuid);
    create table earning_submissions(user_id uuid,status text);
    create table earning_entitlements(id uuid,user_id uuid);
    create table earning_claims(entitlement_id uuid);
    create table social_task_submissions(user_id uuid,status text);
    create table game_private.diamond_spin_entitlements(user_id uuid,redeemed_at timestamptz);
    create table game_private.diamond_spin_gold_rewards(user_id uuid,granted_at timestamptz);
    create table admin_reward_adjustments(diamond_delta bigint,adjustment_type text);
    create table withdrawal_wallet_ledger(burned_delta bigint,withdrawal_id uuid,event_type text);
    create table prediction_fee_burns(amount bigint);
    create table diamond_flip_ledger(burned_delta bigint);
    create table platform_wallet_operations(burned_delta bigint,action text);
    create table game_private.diamond_spin_ledger(burned bigint);
    create table game_private.stake_ledger(burned bigint);
    insert into auth.users values ('${user}'),('${other}'),('${zero}');
    insert into diamond_wallets(user_id,available_diamonds,burned_diamonds) values ('${user}',17,3),('${other}',40,0);
    insert into eligible_chat_earning_events values ('${user}',20,gen_random_uuid()),('${other}',40,gen_random_uuid());
    insert into prediction_fee_burns values(3);
    insert into game_private.stake_positions values ('${other}',50,8);
  `);
  const migration = new URL('../supabase/migrations/202611250003_account_deletion_burn.sql', import.meta.url);
  run(readFileSync(migration, 'utf8'));
  const totals = () => JSON.parse(run('select public.get_public_diamond_totals()'));
  assert.equal(totals().totalDiamondsMinted, '60');
  assert.equal(totals().totalDiamondsBurned, '3');

  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.throws(() => run(`set role ${role}; ${burn(user, 17)}`), /permission denied/);
  }
  assert.throws(() => run(burn(user, 16)), /balance changed/);
  for (const [table, insert] of [
    ['payment_intents', `('${user}','pending')`],
    ['game_private.stake_unstakes', `('${user}',null)`],
    ['prediction_allocations', `('${user}',null)`],
    ['referral_commission_events', `('${user}','pending')`],
    ['earning_submissions', `('${user}','pending')`],
  ]) {
    const owner = table === 'referral_commission_events' ? 'referrer_user_id' : 'user_id';
    run(`insert into ${table} values ${insert}`);
    assert.throws(() => run(burn(user, 17)), /unsettled financial obligations/);
    run(`delete from ${table} where ${owner}='${user}'`);
  }
  run(`update diamond_wallets set reserved_diamonds=1 where user_id='${user}'`);
  assert.throws(() => run(burn(user, 17)), /unsettled financial obligations/);
  run(`update diamond_wallets set reserved_diamonds=0 where user_id='${user}'`);

  run(`begin; ${burn(user,17)}; rollback`);
  assert.equal(run(`select available_diamonds from diamond_wallets where user_id='${user}'`), '17');
  assert.equal(totals().totalDiamondsBurned, '3');

  const call = promisify(execFile);
  const results = await Promise.all([
    call('psql', [...args, '-c', `begin; ${burn(user,17)}; select pg_sleep(0.2); commit`]),
    call('psql', [...args, '-c', burn(user,17)]),
  ]);
  for (const result of results) assert.match(result.stdout, /^17$/m);
  assert.equal(run(burn(user,17)), '17');
  assert.throws(() => run(burn(user,17,randomUUID())), /different confirmation/);
  assert.throws(() => run(`update diamond_wallets set available_diamonds=1 where user_id='${user}'`), /wallet is closed/);
  assert.equal(run(`select available_diamonds,burned_diamonds from diamond_wallets where user_id='${user}'`), '0|20');
  assert.equal(run(`select available_diamonds,burned_diamonds from diamond_wallets where user_id='${other}'`), '40|0');
  assert.equal(run(`select shares,protected from game_private.stake_positions where user_id='${other}'`), '50|8');
  assert.equal(run(burn(zero,0,randomUUID())), '0');
  assert.equal(totals().totalDiamondsMinted, '60');
  assert.equal(totals().totalDiamondsBurned, '20');
  assert.equal(totals().accountDeletionDiamondsBurned, '17');
  assert.equal(run(`select reason,amount from account_closure_private.diamond_burns where user_id='${user}'`), 'account_deletion|17');
  run(`delete from auth.users where id='${user}'`);
  assert.equal(totals().totalDiamondsBurned, '20');
  assert.equal(totals().totalDiamondsMinted, '60');
  console.log('PASS account deletion burn, rollback, concurrent retry, blockers, supply totals and isolation');
} finally {
  execFileSync('psql', [...admin, '-c', `drop database ${database}`]);
}
