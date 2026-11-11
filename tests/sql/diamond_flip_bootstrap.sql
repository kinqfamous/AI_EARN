-- Minimal disposable PostgreSQL fixture for existing application dependencies.
-- Not an application migration. Never run against an existing Supabase project.
do $$begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if; if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if; if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if; end$$;
create schema extensions;
create extension pgcrypto with schema extensions;
create schema auth;
create schema game_private;
revoke all on schema game_private from public,anon,authenticated,service_role;
create table auth.users(id uuid primary key);
create table public.diamond_wallets(user_id uuid primary key references auth.users(id),available_diamonds bigint not null default 0 check(available_diamonds>=0),reserved_diamonds bigint not null default 0 check(reserved_diamonds>=0),burned_diamonds bigint not null default 0 check(burned_diamonds>=0),updated_at timestamptz default now());
create table public.user_subscriptions(user_id uuid,plan_id text,status text,activated_at timestamptz,expires_at timestamptz);
create table public.admin_platform_settings(setting_key text primary key,setting_value jsonb);
insert into public.admin_platform_settings values('maintenance','{"enabled":false}');
create table public.admin_staff_roles(user_id uuid primary key,role text);
create table public.admin_audit_logs(actor_user_id uuid,actor_role text,action_type text,target_type text,target_id text,reason text,previous_values jsonb,new_values jsonb,created_at timestamptz default now());
create table public.user_notifications(id uuid primary key default gen_random_uuid(),recipient_user_id uuid,title text,message text);
create table public.earn_activities(id text primary key,activity_type text,display_name text,description text,enabled boolean,route text);
create table public.earn_more_activity_views(user_id uuid,activity_id text,item_id text,content_version text,primary key(user_id,activity_id,item_id,content_version));
create function public.admin_user_is_restricted(uuid) returns boolean language sql as $$ select false $$;
create function public.prediction_immutable() returns trigger language plpgsql as $$ begin raise exception 'History is immutable'; end $$;
create table public.eligible_chat_earning_events(eligible_diamonds bigint);
create table public.referral_reward_ledger(diamonds bigint,event_type text);
create table public.admin_reward_adjustments(diamond_delta bigint,adjustment_type text);
create table public.withdrawals(id uuid,status text,completed_at timestamptz,verified_payout_signature text);
create table public.withdrawal_wallet_ledger(withdrawal_id uuid,burned_delta bigint,event_type text);
create table public.prediction_fee_burns(amount bigint);
