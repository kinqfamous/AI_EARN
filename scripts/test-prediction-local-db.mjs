// Reuse the real prediction migrations and transaction assertions in an isolated
// PostgreSQL database. This is not a full Supabase Auth/RLS integration claim.
import {spawnSync} from 'node:child_process';
import {readFileSync,readdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {userInfo} from 'node:os';
import assert from 'node:assert/strict';
if(process.env.PREDICTION_LOCAL_TEST_TARGET!=='disposable-local-postgres')throw Error('Set PREDICTION_LOCAL_TEST_TARGET=disposable-local-postgres');
let db='postgres';const name='prediction_local_'+randomUUID().replaceAll('-','');
const env={PATH:process.env.PATH,HOME:process.env.HOME,PGCONNECT_TIMEOUT:'3'};
function sql(query){const r=spawnSync('psql',['-X','-qAt','-h','/tmp/earning-pg','-p','55481','-U',userInfo().username,'-d',db,'-v','ON_ERROR_STOP=1','-c',query],{env,encoding:'utf8',timeout:90000});if(r.error||r.status)throw Error(r.stderr||String(r.error));return r.stdout.trim();}
assert.equal(sql('show data_directory'),'/tmp/earning-pg/data');assert.equal(sql('show listen_addresses'),'');sql(`create database ${name}`);db=name;
try{
 sql(readFileSync('tests/sql/diamond_flip_bootstrap.sql','utf8'));
 sql(`drop table earn_activities,earn_more_activity_views,prediction_fee_burns;
 alter table auth.users add column instance_id uuid,add column aud text,add column role text,add column email text,add column encrypted_password text,add column email_confirmed_at timestamptz,add column raw_app_meta_data jsonb,add column raw_user_meta_data jsonb,add column created_at timestamptz,add column updated_at timestamptz;
 alter table eligible_chat_earning_events add column user_id uuid,add column chat_request_id uuid,add column earned_at timestamptz;
 alter table referral_reward_ledger add column referrer_user_id uuid,add column created_at timestamptz;
 alter table admin_reward_adjustments add column user_id uuid,add column created_at timestamptz;
 alter table user_notifications add column notification_type text default 'product',add column created_at timestamptz default now();
 create table chat_reward_ledger(user_id uuid,chat_request_id uuid,diamonds bigint,completed_at timestamptz);
 create table chat_reward_requests(user_id uuid,chat_request_id uuid,status text,free_reward boolean,reward_diamonds bigint,completed_at timestamptz);`);
 const files=readdirSync('supabase/migrations').filter(f=>/^20261108000[1-5]_.*\.sql$/.test(f)||/^202611110001_/.test(f)).sort();assert.equal(files.length,6);
 for(const file of files)sql(readFileSync('supabase/migrations/'+file,'utf8'));
 sql(readFileSync('tests/sql/prediction_game.sql','utf8').replace(/^\\set ON_ERROR_STOP on\s*$/m,''));
 console.log('PASS original Predict Number transaction assertions: due opening/closing, duplicate ticks, failed settlement recovery, wins/refunds, burns, claims/claim-all, winner notification recovery, paid membership expiration and configured number ranges');
 console.log('Minimal dependency fixture only; full signed-session/Supabase integration remains a staging requirement.');
}finally{db='postgres';sql(`drop database ${name} with(force)`);}
