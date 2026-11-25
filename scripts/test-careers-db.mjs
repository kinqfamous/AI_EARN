const modulePath=process.env.CAREERS_PGLITE_MODULE;
if(!modulePath)throw new Error('Set CAREERS_PGLITE_MODULE to an installed @electric-sql/pglite module path. This harness creates an in-memory database.');
const {PGlite}=await import(modulePath);
import {readFile} from 'node:fs/promises';
const db=await PGlite.create();
await db.exec(`
 create role anon;create role authenticated;create role service_role;
 create schema auth;create schema storage;create schema game_private;
 create table auth.users(id uuid primary key);
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit integer,allowed_mime_types text[]);
 create table user_subscriptions(user_id uuid, status text, activated_at timestamptz, expires_at timestamptz, plan_id text);
 create table diamond_wallets(user_id uuid primary key, available_diamonds bigint check(available_diamonds>=0),reserved_diamonds bigint default 0 check(reserved_diamonds>=0), burned_diamonds bigint default 0,updated_at timestamptz);
 create function admin_user_is_restricted(uuid) returns boolean language sql as 'select false';
 create table user_notifications(recipient_user_id uuid,title text,message text);
 create table admin_staff_roles(user_id uuid,role text);
 create table admin_audit_logs(actor_user_id uuid,actor_role text,action_type text,target_type text,target_id text,reason text,previous_values jsonb,new_values jsonb);
 create table admin_platform_settings(setting_key text,setting_value jsonb);
 insert into admin_platform_settings values ('maintenance','{"enabled":false}');
 create table eligible_chat_earning_events(user_id uuid,chat_request_id uuid,eligible_diamonds bigint,reward_reference text,earned_at timestamptz);
 create table chat_reward_ledger(user_id uuid,chat_request_id uuid,diamonds bigint);
 create table chat_reward_requests(user_id uuid,chat_request_id uuid,reward_diamonds bigint,status text,free_reward boolean);
 create table referral_reward_ledger(diamonds bigint,event_type text,claimed_at timestamptz);
 create table admin_reward_adjustments(diamond_delta bigint,adjustment_type text);
 create table withdrawal_wallet_ledger(user_id uuid,withdrawal_id uuid,reserved_delta bigint,burned_delta bigint,event_type text);
 create table withdrawals(id uuid,status text,completed_at timestamptz,verified_payout_signature text);
 create table prediction_fee_burns(amount bigint);
 create table diamond_flip_ledger(user_id uuid,burned_delta bigint,reserved_delta bigint);
 create table platform_wallet_operations(action text,burned_delta bigint);
 create table game_private.diamond_spin_ledger(burned bigint,escrow_delta bigint);
 create table game_private.stake_ledger(burned bigint);
 create table game_private.stake_pools(equity bigint,protected bigint,pending bigint);
 create table prediction_allocations(amount bigint,claimed_at timestamptz);
 create table prediction_wallet_ledger(user_id uuid,reserved_delta bigint);
 create table community_transfers(user_id uuid,reserved_delta bigint);
 create table diamond_flip_pool(id int,equity bigint,claimable bigint,withdrawals bigint);
 insert into diamond_flip_pool values(1,0,0,0);
 create function game_private.diamond_flip_reconciled_deep() returns boolean language sql as 'select true';
 create function game_private.diamond_flip_reconciled() returns boolean language sql as 'select true';
 create function game_private.stake_reconciled() returns boolean language sql as 'select true';
`);
for(const name of ['202611260001_careers_foundations','202611260002_careers_interfaces','202611260003_careers_storage']){
 try {await db.exec(await readFile('supabase/migrations/'+name+'.sql','utf8'));}
 catch(e){throw new Error(name+' '+e.message+' '+e.code+' '+e.where);}
}
try{await db.exec(await readFile('tests/sql/careers.sql','utf8'));}
catch(e){throw new Error(e.message+' '+e.code+' '+e.where+' '+e.detail);}
console.log('Careers SQL assertions passed against isolated PostgreSQL (PGlite).');
await db.close();
