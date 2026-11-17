-- Minimal isolated PostgreSQL fixture, not a replacement for staging against the full schema.
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create table auth.users(id uuid primary key,email_confirmed_at timestamptz);
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
grant usage on schema public,auth to anon,authenticated,service_role;
grant execute on function auth.jwt(),auth.uid() to anon,authenticated,service_role;
create table public.admin_staff_roles(user_id uuid primary key,role text);
create function public.admin_user_is_restricted(p_user_id uuid) returns boolean language sql stable as $$ select false $$;
create table public.withdrawal_settings(id integer primary key,diamonds_per_usdc integer,withdrawal_fee_bps integer,min_withdrawal_diamonds bigint,max_daily_withdrawal_diamonds bigint,processing_notice_hours integer);
insert into public.withdrawal_settings values(1,100,300,1000,100000,24);
insert into auth.users values('11111111-1111-4111-8111-111111111111',now()),('22222222-2222-4222-8222-222222222222',now()),('33333333-3333-4333-8333-333333333333',now());
insert into admin_staff_roles values('11111111-1111-4111-8111-111111111111','super_admin'),('22222222-2222-4222-8222-222222222222','moderator');
