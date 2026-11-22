-- Supplement free_reward_policy_bootstrap.sql for a disposable isolated database.
create schema game_private;
revoke all on schema game_private from public,anon,authenticated,service_role;
alter table auth.users add column email text, add column email_confirmed_at timestamptz;
create table public.profiles(user_id uuid primary key,username text);
create table public.admin_platform_settings(setting_key text primary key,setting_value jsonb);
insert into public.admin_platform_settings values('maintenance','{"enabled":false}');
create table public.user_notifications(id uuid primary key default gen_random_uuid(),recipient_user_id uuid,title text,message text);
create table public.earn_activities(id text primary key,activity_type text,display_name text,description text,enabled boolean,route text);
create table public.earn_more_activity_views(user_id uuid,activity_id text,item_id text,content_version text,primary key(user_id,activity_id,item_id,content_version));
create table public.referral_reward_ledger(diamonds bigint,event_type text,claimed_at timestamptz);
create table public.admin_reward_adjustments(diamond_delta bigint,adjustment_type text);
alter table public.withdrawals add column completed_at timestamptz,add column verified_payout_signature text;
create table public.withdrawal_wallet_ledger(withdrawal_id uuid,event_type text,burned_delta bigint,user_id uuid,reserved_delta bigint);
create table public.prediction_fee_burns(amount bigint);
create table public.platform_wallet_operations(action text,burned_delta bigint);
create table public.test_restricted_users(id uuid primary key);
create function public.admin_user_is_restricted(p_user uuid) returns boolean language sql stable
as $$ select exists(select 1 from public.test_restricted_users where id=p_user) $$;
create function public.prediction_immutable() returns trigger language plpgsql
as $$ begin raise exception 'History is immutable'; end $$;

create table public.prediction_allocations(amount bigint,claimed_at timestamptz);
create table public.prediction_wallet_ledger(user_id uuid,reserved_delta bigint);
create table public.community_transfers(user_id uuid,reserved_delta bigint);

create schema fraud_private;
revoke all on schema fraud_private from public,anon,authenticated,service_role;
create table fraud_private.network_groups(network_key text primary key,episode_started_at timestamptz,window_hours integer);
create table fraud_private.network_observations(network_key text,user_id uuid,last_seen timestamptz,primary key(network_key,user_id));
