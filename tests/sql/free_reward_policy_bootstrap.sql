-- Disposable local PostgreSQL fixture only. No production credentials or targets.
do $$begin
 if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
 if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema extensions;
create extension pgcrypto with schema extensions;
create table auth.users(id uuid primary key);
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
create table public.membership_plans(id text primary key,name text,price_usdc integer,daily_chat_limit integer,diamonds_per_chat integer,monthly_diamond_cap integer,enabled boolean default true,updated_at timestamptz);
insert into public.membership_plans(id,name,price_usdc,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap) values
 ('free','Free',0,10,1,300),('starter','Starter',3,19,1,570),('basic','Basic',5,16,2,960),
 ('pro','Pro',15,32,3,2880),('business','Business',50,80,4,9600),('elite','Elite',100,134,5,20100);
create table public.membership_plan_versions(id bigint generated always as identity primary key,plan_id text,price_usdc_cents integer,daily_chat_limit integer,diamonds_per_chat integer,monthly_diamond_cap integer,effective_at timestamptz,created_by uuid,change_reason text);
insert into public.membership_plan_versions(plan_id,price_usdc_cents,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,effective_at)
 select id,price_usdc*100,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,now()-interval '90 days' from public.membership_plans;
create table public.user_subscriptions(id uuid primary key default gen_random_uuid(),user_id uuid references auth.users(id),plan_id text,status text,activated_at timestamptz,expires_at timestamptz,earned_diamonds integer default 0,updated_at timestamptz,plan_version_id bigint,price_usdc_cents integer,daily_chat_limit_snapshot integer,diamonds_per_chat_snapshot integer,monthly_diamond_cap_snapshot integer);
create unique index user_subscriptions_one_active_tier on public.user_subscriptions(user_id,plan_id) where status='active';
create table public.payment_intents(id uuid primary key,plan_id text,plan_version_id bigint,regular_price_usd_cents integer,final_price_usd_cents integer,created_at timestamptz,status text);
create table public.crypto_payments(id uuid primary key,intent_id uuid,status text);
create table public.diamond_wallets(user_id uuid primary key references auth.users(id),available_diamonds bigint default 0,reserved_diamonds bigint default 0,burned_diamonds bigint default 0,updated_at timestamptz);
create table public.chat_reward_requests(user_id uuid references auth.users(id),chat_request_id uuid,utc_date date,status text default 'reserved',reward_diamonds bigint default 0,free_reward boolean default false,created_at timestamptz default now(),completed_at timestamptz,primary key(user_id,chat_request_id),check((status='completed')=(completed_at is not null)));
create table public.chat_reward_ledger(id uuid primary key default gen_random_uuid(),user_id uuid,chat_request_id uuid,subscription_id uuid,diamonds integer,completed_at timestamptz,unique(chat_request_id,subscription_id));
create table public.daily_chat_usage(user_id uuid,utc_date date,completed_chats integer,updated_at timestamptz,primary key(user_id,utc_date));
create table public.admin_chat_quota_resets(user_id uuid,utc_date date,reset_at timestamptz);
create table public.admin_staff_roles(user_id uuid primary key references auth.users(id),role text);
create table public.admin_audit_logs(id uuid primary key default gen_random_uuid(),actor_user_id uuid references auth.users(id),actor_role text,action_type text,target_type text,target_id text,reason text,previous_values jsonb,new_values jsonb,request_id text,created_at timestamptz default clock_timestamp());
create table public.withdrawals(id uuid primary key default gen_random_uuid(),user_id uuid,amount bigint,status text);
create function public.credit_stacked_chat_reward(uuid,uuid,timestamptz) returns integer language sql as $$select 0$$;
create table public.eligible_chat_earning_events(id uuid primary key default gen_random_uuid(),user_id uuid,chat_request_id uuid unique,eligible_diamonds bigint,reward_reference text,earned_at timestamptz);
create table public.referral_relationships(referrer_user_id uuid,referred_user_id uuid,status text);
create table public.referral_commission_events(id uuid primary key default gen_random_uuid(),referrer_user_id uuid,referred_user_id uuid,source_chat_request_id uuid unique,source_reward_reference text,eligible_source_diamonds bigint,commission_rate_bps integer,commission_amount_fractional_units bigint,earned_at timestamptz);
