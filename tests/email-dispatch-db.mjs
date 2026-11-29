import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const path = process.env.EMAIL_PGLITE_MODULE;
if (!path) throw Error('Set EMAIL_PGLITE_MODULE to a local PGlite module.');
const { PGlite } = await import(path);
const db = await PGlite.create();
const run = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const campaign = '10000000-0000-4000-8000-000000000003';
const query = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const wakeups = async () => (await query('select count(*)::int as count from net.http_request_queue')).count;
const pick = async (owner, urgent, recover = true) => (await query(
  'select claim_email_dispatch($1,$2,25,$3) as result', [owner, urgent, recover],
)).result;
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table email_campaigns(id uuid primary key,status text not null,scheduled_at timestamptz,completed_at timestamptz);
    create table campaign_recipients(id uuid primary key, campaign_id uuid, status text, error text);
    create table email_outbox(id uuid primary key default gen_random_uuid(),event_key text unique not null,
      template_id text not null,status text not null default 'queued',campaign_id uuid,
      campaign_recipient_id uuid, attempts int not null default 0,available_at timestamptz not null default now(),
      locked_at timestamptz,created_at timestamptz not null default now(),last_error text,terminal_failure boolean default false);
  `);
  await db.exec(await readFile('supabase/migrations/202611280003_email_campaign_status_pass.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/202611280006_email_dispatch.sql','utf8'));
  // No extension is required to commit the authoritative outbox row.
  await db.exec("insert into email_outbox(event_key,template_id) values('no-wakeup','withdrawal_requested')");
  assert.equal((await query("select status from email_outbox where event_key='no-wakeup'")).status,'queued');

  // Local stub has the extension's signature. Its request table lets the
  // fixture verify transaction boundaries without sending any HTTP.
  await db.exec(`
    create schema vault; create schema net;
    create table vault.decrypted_secrets(name text,decrypted_secret text);
    insert into vault.decrypted_secrets values
      ('email_urgent_worker_url','https://fixture.supabase.co/functions/v1/send-emails'),
      ('email_urgent_worker_secret',repeat('s',40)),('email_urgent_project_key','synthetic');
    create table net.http_request_queue(id bigint generated always as identity, url text, headers jsonb);
    create function net.http_post(url text,body jsonb default '{}'::jsonb,params jsonb default '{}'::jsonb,
      headers jsonb default '{}'::jsonb,timeout_milliseconds integer default 5000)
    returns bigint language sql as 'insert into net.http_request_queue(url,headers) values($1,$4) returning id';
  `);
  await db.exec(`grant select on net.http_request_queue to authenticated;
    insert into email_outbox(event_key,template_id) values('unsafe-queue','password_changed');
    revoke select on net.http_request_queue from authenticated;
    update email_outbox set status='sent' where event_key='unsafe-queue';`);
  assert.equal(await wakeups(),0);
  await db.exec("begin; insert into email_outbox(event_key,template_id) values('rollback','password_changed'); rollback;");
  assert.equal(await wakeups(),0);
  assert.equal((await query("select count(*)::int as count from email_outbox where event_key='rollback'")).count,0);
  await db.exec(`begin;
    insert into email_outbox(event_key,template_id) values('password','password_changed');
    insert into email_outbox(event_key,template_id) values('receipt','payment_confirmation');
    insert into email_outbox(event_key,template_id) values('activation','account_upgrade');
    commit;
    insert into email_outbox(event_key,template_id) values('receipt','payment_confirmation') on conflict do nothing;
    insert into email_outbox(event_key,template_id) values('expiry','subscription_expiration');
    insert into email_outbox(event_key,template_id,available_at) values('future','payment_confirmation',now()+interval '1 hour');
  `);
  assert.equal(await wakeups(),1);
  assert.equal((await query("select headers->>'X-Email-Dispatch-Mode' as mode from net.http_request_queue")).mode,'urgent');
  const urgent = await pick(run,true);
  assert.deepEqual(new Set(urgent.rows.map(row=>row.event_key)),new Set(['no-wakeup','password','receipt','activation']));
  assert.equal((await pick(other,false)).busy,true);
  await db.exec(`select release_email_dispatch('${run}',0);
    update email_outbox set locked_at=now()-interval '11 minutes',attempts=8 where event_key='receipt';
    update email_outbox set locked_at=now()-interval '11 minutes' where event_key='password';
    insert into email_campaigns(id,status,scheduled_at) values('${campaign}','scheduled',now()+interval '5 minutes');
    insert into email_outbox(event_key,template_id,campaign_id) values('bulk','campaign','${campaign}');
    insert into email_outbox(event_key,template_id,status,attempts) values('retry','withdrawal_paid','queued',1);
  `);
  assert.equal(await wakeups(),1);
  const scheduled = await pick(other,false);
  assert.deepEqual(new Set(scheduled.rows.slice(0,2).map(row=>row.event_key)),new Set(['retry','password']));
  assert.equal(scheduled.rows[2].event_key,'expiry');
  assert.equal((await query("select terminal_failure from email_outbox where event_key='receipt'")).terminal_failure,true);
  await db.exec(`select release_email_dispatch('${other}',0);
    update email_campaigns set scheduled_at=now()-interval '1 second';
    insert into campaign_recipients(id,campaign_id,status) values(gen_random_uuid(),'${campaign}','queued');
    select sync_email_campaign_statuses();
    create or replace function net.http_post(url text,body jsonb default '{}'::jsonb,params jsonb default '{}'::jsonb,
      headers jsonb default '{}'::jsonb,timeout_milliseconds integer default 5000)
    returns bigint language plpgsql as 'begin raise exception ''test transport failure''; end';
    insert into email_outbox(event_key,template_id) values('wake-failed','withdrawal_paid');
  `);
  assert.equal(await wakeups(),1);
  const activation = await pick(run,false);
  assert.equal(activation.rows[0].event_key,'wake-failed');
  assert.ok(activation.rows.some(row=>row.event_key==='bulk'));
  await db.exec(`select release_email_dispatch('${run}',1500)`);
  assert.equal((await pick(other,false)).busy,true);
  assert.equal((await query("select has_function_privilege('authenticated','claim_email_dispatch(uuid,boolean,integer,boolean)','execute') as permitted")).permitted,false);
  console.log('Email dispatch SQL passed commit and rollback, coalescing, duplicate events, shared leases, priority, expiry recovery, campaign admission, wakeup failure fallback and restricted grants.');
} finally { await db.close(); }
