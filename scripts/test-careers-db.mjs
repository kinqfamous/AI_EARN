const modulePath=process.env.CAREERS_PGLITE_MODULE;
if(!modulePath)throw new Error('Set CAREERS_PGLITE_MODULE to an installed @electric-sql/pglite module path. This harness creates an in-memory database.');
const {PGlite}=await import(modulePath);
import {readFile} from 'node:fs/promises';
const db=await PGlite.create();
const prelude=`
 create role anon;create role authenticated;create role service_role;
 create schema auth;create schema storage;create schema game_private;create schema account_closure_private;
 create table auth.users(id uuid primary key);
 create table account_closure_private.diamond_burns(request_id uuid primary key,user_id uuid not null,reason text not null,amount bigint not null,created_at timestamptz not null default now());
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit integer,allowed_mime_types text[]);
 create table user_subscriptions(user_id uuid, status text, activated_at timestamptz, expires_at timestamptz, plan_id text);
 create table diamond_wallets(user_id uuid primary key references auth.users on delete cascade, available_diamonds bigint check(available_diamonds>=0),reserved_diamonds bigint default 0 check(reserved_diamonds>=0), burned_diamonds bigint default 0,updated_at timestamptz);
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
`;
const migrations=['202611260001_careers_foundations','202611260002_careers_interfaces','202611260003_careers_storage','202611260004_careers_admin_settings_update_scope','202611260005_careers_available_jobs','202611260006_careers_daily_job_feed'];
const migrationSql=await Promise.all([...migrations,'202611260007_careers_financial_reconciliation'].map(name=>readFile('supabase/migrations/'+name+'.sql','utf8')));
const feedMigrations=await Promise.all(['202611260009_careers_inventory_daily_freshness','202611270001_careers_empty_allocation_recovery','202611280001_careers_allocation_lock_scope'].map(name=>readFile('supabase/migrations/'+name+'.sql','utf8')));
const feedDiversity=await readFile('supabase/migrations/202611280007_careers_feed_source_diversity.sql','utf8');
await db.exec(prelude);
const accountDeletionMigration=await readFile('supabase/migrations/202611250003_account_deletion_burn.sql','utf8');
const priorTotals=accountDeletionMigration.match(/create or replace function public\.get_public_diamond_totals\(\)[\s\S]*?\$\$;/i);
if(!priorTotals)throw new Error('Could not locate account-deletion reporting predecessor for regression fixture.');
await db.exec(priorTotals[0]);
await db.exec(`
 insert into auth.users values('00000000-0000-4000-8000-000000000007');
 insert into diamond_wallets(user_id,available_diamonds,reserved_diamonds,burned_diamonds)
   values('00000000-0000-4000-8000-000000000007',0,0,13);
 insert into eligible_chat_earning_events(user_id,chat_request_id,eligible_diamonds)
   values('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000047',47);
 insert into account_closure_private.diamond_burns(request_id,user_id,reason,amount)
   values('00000000-0000-4000-8000-000000000107','00000000-0000-4000-8000-000000000008','account_deletion',7);
 insert into withdrawals(id,status,completed_at,verified_payout_signature)
   values('00000000-0000-4000-8000-000000000102','completed',now(),'fixture-signature');
 insert into withdrawal_wallet_ledger(user_id,withdrawal_id,event_type,burned_delta)
   values('00000000-0000-4000-8000-000000000008','00000000-0000-4000-8000-000000000102','withdrawal_burn',2);
 insert into prediction_fee_burns values(3);
 insert into diamond_flip_ledger(user_id,burned_delta,reserved_delta) values('00000000-0000-4000-8000-000000000008',4,0);
 insert into platform_wallet_operations(action,burned_delta) values('burn',5);
 insert into game_private.diamond_spin_ledger(burned,escrow_delta) values(6,0);
 insert into game_private.stake_ledger(burned) values(7);
`);
const baseline=await db.query("select public.get_public_diamond_totals() as totals");
const baselineTotals=baseline.rows[0].totals;
if(baselineTotals.totalDiamondsBurned!=='34'||baselineTotals.accountDeletionDiamondsBurned!=='7')
 throw new Error('Account-deletion predecessor did not reconcile every seeded burn source: '+JSON.stringify(baselineTotals));
for(const [index,name] of migrations.entries()){
 try {await db.exec(migrationSql[index]);}
 catch(e){throw new Error(name+' '+e.message+' '+e.code+' '+e.where);}
}
const afterCareers=await db.query("select public.get_public_diamond_totals() as totals");
if(afterCareers.rows[0].totals.totalDiamondsBurned!=='27'||afterCareers.rows[0].totals.accountDeletionDiamondsBurned!==undefined)
 throw new Error('The historical CAREERS-01 reporting regression fixture did not reproduce.');
await db.exec(`
 insert into careers_private.entitlements(user_id) values('00000000-0000-4000-8000-000000000007');
 insert into careers_private.profiles(user_id,profile) values('00000000-0000-4000-8000-000000000007','{"name":"synthetic"}');
 insert into careers_private.operations(user_id,id,kind,state,fee,result_limit,result_count,finished_at)
   values('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000013','cv','completed',13,0,1,now());
`);
try {await db.exec(migrationSql[migrationSql.length-1]);}
catch(e){throw new Error('202611260007_careers_financial_reconciliation '+e.message+' '+e.code+' '+e.where);}
for (const migration of feedMigrations)await db.exec(migration);
await db.exec(feedDiversity);
const repaired=await db.query("select public.get_public_diamond_totals() as totals");
if(repaired.rows[0].totals.totalDiamondsBurned!=='47'||repaired.rows[0].totals.accountDeletionDiamondsBurned!=='7'
  ||repaired.rows[0].totals.careersDiamondsBurned!=='13')
 throw new Error('The repaired global burn total did not preserve each source: '+JSON.stringify(repaired.rows[0].totals));
if((await db.query("select count(*)::int as count from careers_private.financial_burns")).rows[0].count!==1)
 throw new Error('Completed Careers history was not backfilled exactly once.');
const historicalReference=(await db.query("select financial_reference::text as reference from careers_private.operations where user_id='00000000-0000-4000-8000-000000000007'")).rows[0].reference;
await db.exec("select public.careers_change('00000000-0000-4000-8000-000000000007','delete_profile','{}'::jsonb,false)");
if((await db.query("select count(*)::int as count from careers_private.operations where user_id='00000000-0000-4000-8000-000000000007'")).rows[0].count!==1)
 throw new Error('Profile deletion removed the operation reconciliation row.');
await db.exec("delete from auth.users where id='00000000-0000-4000-8000-000000000007'");
const afterErase=await db.query("select public.get_public_diamond_totals() as totals");
if(afterErase.rows[0].totals.totalDiamondsBurned!=='47'
  ||(await db.query("select count(*)::int as count from careers_private.operations where user_id='00000000-0000-4000-8000-000000000007'")).rows[0].count!==0)
 throw new Error('Career financial history did not survive account erasure independently.');
if((await db.query("select count(*)::int as count from careers_private.financial_burns where reference='"+historicalReference+"'")).rows[0].count!==1)
 throw new Error('Career financial ledger unexpectedly stores an operation or account identifier.');
if((await db.query("select public.get_public_roadmap_supply()->>'status' as status")).rows[0].status!=='verified')
 throw new Error('Roadmap supply did not reconcile after the reporting correction.');
console.log('CAREERS-01 and CAREERS-17 financial history assertions passed across account deletion, Careers, withdrawal, prediction, Diamond Flip, platform-wallet, Diamond Spin and stake sources.');
for(const fixture of ['careers.sql','careers-available-jobs.sql']){
 try{await db.exec(await readFile('tests/sql/'+fixture,'utf8'));}
 catch(e){throw new Error(fixture+' '+e.message+' '+e.code+' '+e.where+' '+e.detail);}
}
try{await db.exec(await readFile('tests/sql/careers-financial-reconciliation.sql','utf8'));}
catch(e){throw new Error('careers-financial-reconciliation.sql '+e.message+' '+e.code+' '+e.where+' '+e.detail);}
await db.exec(await readFile('supabase/migrations/202611280004_careers_daily_inventory.sql','utf8'));
await db.exec(await readFile('tests/sql/careers-daily-inventory.sql','utf8'));
await db.exec(await readFile('tests/sql/careers-feed-source-diversity.sql','utf8'));
console.log('Careers SQL and daily inventory assertions passed against isolated PostgreSQL (PGlite).');
await db.exec(await readFile('supabase/migrations/202611280005_diamond_supply_rollup.sql','utf8'));
await db.exec(`
do $$
declare
  account uuid:='00000000-0000-4000-8000-000000000089';
  receipt uuid:='00000000-0000-4000-8000-000000000090';
  price bigint;
  before_burns numeric;
begin
  insert into auth.users values(account);
  insert into public.diamond_wallets(user_id,available_diamonds) values(account,100);
  select registration_fee into price from careers_private.settings where id;
  before_burns:=(public.get_public_diamond_totals()->>'careersDiamondsBurned')::numeric;
  perform public.careers_save_profile(account,receipt,'{"name":"Isolated fixture"}',price,false);
  perform public.careers_save_profile(account,receipt,'{"name":"Isolated fixture"}',price,false);
  perform public.careers_save_profile(account,gen_random_uuid(),'{"name":"Free edit"}',0,false);
  assert (select available_diamonds=100-price from public.diamond_wallets where user_id=account);
  perform public.careers_change(account,'delete_profile','{}',false);
  assert (public.get_public_diamond_totals()->>'careersDiamondsBurned')::numeric=before_burns+price;
  assert (public.reconcile_diamond_supply()->>'matches')::boolean;
end $$;`);
console.log('Careers registration, replay, free edit and deletion reconcile through the new rollup.');
await db.close();

if(process.env.CAREERS_POSTGRES_BIN){
 const {testConcurrentBrowsing}=await import('../tests/helpers/careers-postgres.mjs');
 await testConcurrentBrowsing(process.env.CAREERS_POSTGRES_BIN,prelude,[...migrationSql,...feedMigrations]);
}
