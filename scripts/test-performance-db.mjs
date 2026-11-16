// Isolated Unix-socket PostgreSQL only. Never reads application credentials.
import assert from 'node:assert/strict';
import {spawnSync,spawn} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {userInfo} from 'node:os';
if(process.env.PERFORMANCE_TEST_TARGET!=='disposable-local-postgres')throw Error('Opt in with PERFORMANCE_TEST_TARGET=disposable-local-postgres');
const env={PATH:process.env.PATH,HOME:process.env.HOME,PGCONNECT_TIMEOUT:'3'},name='performance_'+randomUUID().replaceAll('-','');let db='postgres';
const args=()=>['-X','-qAt','-h','/tmp/earning-pg','-p','55481','-U',userInfo().username,'-d',db,'-v','ON_ERROR_STOP=1'];
const sql=q=>{const r=spawnSync('psql',[...args(),'-c',q],{env,encoding:'utf8',timeout:30000});if(r.error||r.status)throw Error(r.stderr||String(r.error));return r.stdout.trim();};
const parallel=q=>new Promise((resolve,reject)=>{const p=spawn('psql',[...args(),'-c',q],{env});let out='',err='';p.stdout.on('data',b=>out+=b);p.stderr.on('data',b=>err+=b);p.on('error',reject);p.on('close',c=>c?reject(Error(err)):resolve(out.trim()));});
assert.equal(sql('show data_directory'),'/tmp/earning-pg/data');assert.equal(sql('show listen_addresses'),'');sql(`create database ${name}`);db=name;
try{
 sql(`create table email_outbox(id uuid primary key default gen_random_uuid(),status text default 'queued',attempts integer default 0,available_at timestamptz default now(),created_at timestamptz default now(),locked_at timestamptz,last_error text,campaign_recipient_id uuid);
 create table campaign_recipients(id uuid primary key,status text,error text);
 create index email_outbox_ready on email_outbox(available_at,created_at) where status in ('queued','failed');`);
 sql(readFileSync('supabase/migrations/202611160001_email_terminal_failures.sql','utf8'));
 sql(`insert into email_outbox(status,attempts,terminal_failure) values('failed',1,true),('queued',0,false),('queued',0,false),('failed',8,false);`);
 assert.equal(sql('select count(*) from claim_email_outbox(25)'), '2');assert.equal(sql('select count(*) from claim_email_outbox(25)'), '0');
 sql("update email_outbox set status='queued',locked_at=null,attempts=0 where not terminal_failure");
 const claimed=await Promise.all([parallel("begin;select id from claim_email_outbox(2);select pg_sleep(0.2);commit"),parallel("begin;select id from claim_email_outbox(2);select pg_sleep(0.2);commit")]);
 const ids=claimed.flatMap(s=>s.split('\n').filter(v=>/^[0-9a-f-]{36}$/.test(v)));assert.equal(ids.length,3);assert.equal(new Set(ids).size,3);
 sql("insert into email_outbox(status,attempts,locked_at) values('sending',1,now()-interval '11 minutes'),('sending',8,now()-interval '11 minutes')");assert.equal(sql('select count(*) from claim_email_outbox(25)'),'1');assert.equal(sql("select count(*) from email_outbox where last_error='MAX_ATTEMPTS_AFTER_EXPIRED_WORKER_LEASE'"),'1');
 assert.equal(sql("select has_function_privilege('anon','claim_email_outbox(integer)','execute')"),'f');assert.equal(sql("select has_function_privilege('authenticated','claim_email_outbox(integer)','execute')"),'f');assert.equal(sql("select has_function_privilege('service_role','claim_email_outbox(integer)','execute')"),'t');
 console.log('PASS terminal failures, attempt cap, disjoint concurrent claims, duplicates, expired leases and private grants');
 sql(`truncate email_outbox;
 insert into email_outbox(status,created_at) select 'sent',now()-interval '1 day' from generate_series(1,50000);
 insert into email_outbox(status) select 'queued' from generate_series(1,25);
 create table diamond_flip_flips(id uuid primary key default gen_random_uuid(),status text,next_retry_at timestamptz);
 create index diamond_flip_retry_flips on diamond_flip_flips(next_retry_at,id) where status='accepted';
 insert into diamond_flip_flips(status,next_retry_at) select 'completed',now()-interval '1 day' from generate_series(1,50000);
 insert into diamond_flip_flips(status,next_retry_at) select 'accepted',now() from generate_series(1,10);
 create table prediction_rounds(id uuid primary key default gen_random_uuid(),status text,created_at timestamptz default now());
 create unique index prediction_one_live_round on prediction_rounds((true)) where status in ('scheduled','open','entries_closed','settling','settlement_failed');
 insert into prediction_rounds(status) select 'completed' from generate_series(1,50000);insert into prediction_rounds(status) values('open');analyze;`);
 const queries={email_due:"select id from email_outbox where not terminal_failure and status in ('queued','failed') and available_at<=now() and attempts<8 order by created_at limit 25 for update skip locked",flip_due:"select id from diamond_flip_flips where status='accepted' and next_retry_at<=statement_timestamp() order by next_retry_at,id limit 100",prediction_live:"select id from prediction_rounds where status in ('scheduled','open','entries_closed','settling','settlement_failed') order by created_at limit 20"};
 const results={};for(const [key,q]of Object.entries(queries)){const plan=JSON.parse(sql(`explain(analyze,buffers,format json) ${q}`));results[key]=plan;assert.ok(JSON.stringify(plan).includes('Index'),'existing index is used for '+key);}
 mkdirSync('docs/netlify-compute-evidence',{recursive:true});writeFileSync('docs/netlify-compute-evidence/query-plans.json',JSON.stringify(results,null,2)+'\n');console.log('PASS EXPLAIN ANALYZE: existing indexes select due work among 50,000 historical rows; no new game indexes needed');
}finally{db='postgres';sql(`drop database ${name} with(force)`);}
