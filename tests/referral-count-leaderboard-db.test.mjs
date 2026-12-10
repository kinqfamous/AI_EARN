import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const socket = process.env.REFERRAL_COUNT_TEST_DB_SOCKET;
const port = process.env.REFERRAL_COUNT_TEST_DB_PORT;
const user = process.env.REFERRAL_COUNT_TEST_DB_USER || 'postgres';
const available = /^\/tmp\//.test(socket || '') && /^\d{4,5}$/.test(port || '');
const database = 'aiearn_refcount_test_' + randomUUID().replaceAll('-', '');
const connection = ['-h', socket || '/tmp/unused', '-p', port || '5432', '-U', user];
const admin = ['-X', ...connection, '-v', 'ON_ERROR_STOP=1', '-d', 'postgres'];
const args = ['-X', ...connection, '-v', 'ON_ERROR_STOP=1', '-At', '-d', database];
const run = sql => execFileSync('psql', [...args, '-c', sql], { encoding: 'utf8' }).trim();
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('PostgreSQL referral count report calculates period cohorts, current verification, ranking, unique attribution, and pages', {
  skip: !available && 'Set REFERRAL_COUNT_TEST_DB_SOCKET=/tmp/<disposable-socket> and REFERRAL_COUNT_TEST_DB_PORT to use a disposable PostgreSQL cluster.',
}, () => {
  execFileSync('psql', [...admin, '-c', `create database ${database}`]);
  try {
    run(`
      create schema auth;
      do $$ begin
        if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
        if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
        if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
      end $$;
      create table auth.users (id uuid primary key, email_confirmed_at timestamptz);
      create table public.profiles (user_id uuid primary key, username text);
      create table public.referral_relationships (
        id bigint generated always as identity primary key,
        referrer_user_id uuid not null,
        referred_user_id uuid not null unique,
        attributed_at timestamptz not null,
        status text not null check (status in ('active','invalidated'))
      );
    `);
    const migration = readFileSync(new URL('../supabase/migrations/202612040003_admin_referral_count_leaderboard.sql', import.meta.url), 'utf8');
    execFileSync('psql', [...args, '-v', 'ON_ERROR_STOP=1'], { input: migration, encoding: 'utf8' });

    const dayStart = run("select to_char(date_trunc('day', now() at time zone 'UTC') at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')");
    const weekStart = run("select to_char(date_trunc('week', now() at time zone 'UTC') at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')");
    const dayStartMs = Date.parse(dayStart);
    const weekStartMs = Date.parse(weekStart);
    const yesterdayIsInWeek = dayStartMs > weekStartMs;
    const referrers = [1, 2, 3, 4, 5];
    const referred = Array.from({ length: 12 }, (_, i) => 101 + i);
    run(`
      insert into auth.users (id,email_confirmed_at) values
        ${referrers.map(n => `('${id(n)}', now())`).join(',')},
        ('${id(referred[0])}', now()), ('${id(referred[1])}', null), ('${id(referred[2])}', null),
        ('${id(referred[3])}', now()), ('${id(referred[4])}', now()), ('${id(referred[5])}', now()),
        ${referred.slice(6).map(n => `('${id(n)}', null)`).join(',')};
      insert into public.profiles (user_id,username) values
        ('${id(1)}','Referrer A'), ('${id(2)}','Referrer B'), ('${id(3)}','Referrer C'),
        ('${id(4)}','Prior week'), ('${id(5)}','Prior day');
      insert into public.referral_relationships (referrer_user_id,referred_user_id,attributed_at,status) values
        ('${id(1)}','${id(101)}',now(),'active'), ('${id(1)}','${id(102)}',now(),'active'), ('${id(1)}','${id(103)}',now(),'active'),
        ('${id(2)}','${id(104)}',now(),'active'), ('${id(2)}','${id(105)}',now(),'active'), ('${id(2)}','${id(106)}',now(),'active'),
        ('${id(3)}','${id(107)}',now(),'active'), ('${id(3)}','${id(108)}',now(),'active'), ('${id(3)}','${id(109)}',now(),'active'), ('${id(3)}','${id(110)}',now(),'active'),
        ('${id(4)}','${id(111)}','${weekStart}'::timestamptz - interval '1 second','active'),
        ('${id(5)}','${id(112)}',case when '${dayStart}'::timestamptz > '${weekStart}'::timestamptz then '${dayStart}'::timestamptz - interval '1 second' else '${weekStart}'::timestamptz - interval '1 second' end,'active');
    `);

    const report = period => JSON.parse(run(`select public.admin_referral_count_leaderboard('${period}', 25, 0)`));
    const daily = report('daily');
    assert.deepEqual(daily.summary, {
      totalReferredAccounts: 10, verifiedReferredAccounts: 4,
      unverifiedReferredAccounts: 6, referrers: 3,
    });
    assert.deepEqual(daily.items.map(row => row.username), ['Referrer C', 'Referrer B', 'Referrer A']);
    assert.equal(daily.items[0].totalReferrals, 4);
    assert.equal(daily.items[1].verifiedReferrals, 3, 'verified count breaks equal total-count ties');
    assert.equal(daily.items[2].verificationRate, 33.3);
    assert.ok(daily.items[0].latestReferralAt);
    assert.ok(!JSON.stringify(daily).includes(id(3)), 'private referrer UUIDs are not returned');

    const secondPage = JSON.parse(run("select public.admin_referral_count_leaderboard('daily', 2, 1)"));
    assert.equal(secondPage.total, 3);
    assert.deepEqual(secondPage.items.map(row => row.rank), [2, 3]);
    assert.deepEqual(secondPage.items.map(row => row.username), ['Referrer B', 'Referrer A']);

    run(`update auth.users set email_confirmed_at=now() where id='${id(102)}'`);
    const afterDelayedVerification = report('daily');
    assert.equal(afterDelayedVerification.summary.totalReferredAccounts, 10);
    assert.equal(afterDelayedVerification.summary.verifiedReferredAccounts, 5);
    assert.equal(afterDelayedVerification.summary.unverifiedReferredAccounts, 5);
    assert.equal(afterDelayedVerification.items.find(row => row.username === 'Referrer A').verificationRate, 66.7);

    const weekly = report('weekly');
    assert.equal(weekly.summary.totalReferredAccounts, yesterdayIsInWeek ? 11 : 10);
    assert.equal(weekly.summary.referrers, yesterdayIsInWeek ? 4 : 3);
    const allTime = report('all_time');
    assert.equal(allTime.summary.totalReferredAccounts, 12);
    assert.equal(allTime.summary.referrers, 5);

    assert.throws(() => run(`insert into public.referral_relationships (referrer_user_id,referred_user_id,attributed_at,status) values ('${id(2)}','${id(101)}',now(),'active')`), /unique/i);
    run(`update public.referral_relationships set status='invalidated' where referred_user_id='${id(110)}'`);
    assert.equal(report('daily').summary.totalReferredAccounts, 9, 'invalidated attribution is excluded');

    run('delete from public.referral_relationships');
    const empty = report('all_time');
    assert.deepEqual(empty.summary, {
      totalReferredAccounts: 0, verifiedReferredAccounts: 0,
      unverifiedReferredAccounts: 0, referrers: 0,
    });
    assert.deepEqual(empty.items, []);
  } finally {
    execFileSync('psql', [...admin, '-c', `drop database if exists ${database} with (force)`]);
  }
});
