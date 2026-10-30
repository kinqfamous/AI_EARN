-- Apply only after Supabase Auth and a reviewed staging project are connected.
create extension if not exists pgcrypto;

create table if not exists public.membership_plans (
  id text primary key check (id in ('free', 'starter', 'basic', 'pro', 'business', 'elite')),
  name text not null,
  daily_chat_limit integer not null check (daily_chat_limit >= 0),
  diamonds_per_chat integer not null check (diamonds_per_chat >= 0),
  monthly_diamond_cap integer not null check (monthly_diamond_cap >= 0),
  enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

insert into public.membership_plans (id, name, daily_chat_limit, diamonds_per_chat, monthly_diamond_cap)
values
  ('free', 'Free', 10, 1, 300),
  ('starter', 'Starter', 25, 1, 750),
  ('basic', 'Basic', 40, 1, 1200),
  ('pro', 'Pro', 75, 2, 4500),
  ('business', 'Business', 150, 3, 13500),
  ('elite', 'Elite', 300, 4, 36000)
on conflict (id) do update set
  name = excluded.name,
  daily_chat_limit = excluded.daily_chat_limit,
  diamonds_per_chat = excluded.diamonds_per_chat,
  monthly_diamond_cap = excluded.monthly_diamond_cap,
  updated_at = now();

create table if not exists public.user_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_id text not null references public.membership_plans(id),
  status text not null check (status in ('active', 'expired', 'cancelled')),
  activated_at timestamptz not null,
  expires_at timestamptz not null,
  earned_diamonds integer not null default 0 check (earned_diamonds >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (plan_id <> 'free'),
  check (expires_at = activated_at + interval '30 days')
);

create unique index if not exists user_subscriptions_one_active_tier
  on public.user_subscriptions (user_id, plan_id) where status = 'active';
create index if not exists user_subscriptions_active_window
  on public.user_subscriptions (user_id, activated_at, expires_at) where status = 'active';

create or replace function public.enforce_active_subscription_limit()
returns trigger language plpgsql set search_path = public as $$
declare active_count integer;
begin
  if new.status <> 'active' then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
  select count(*) into active_count
  from public.user_subscriptions
  where user_id = new.user_id
    and status = 'active'
    and expires_at > now()
    and id <> new.id;
  if active_count >= 3 then
    raise exception 'A user cannot have more than three active paid subscriptions';
  end if;
  return new;
end $$;

drop trigger if exists enforce_active_subscription_limit on public.user_subscriptions;
create trigger enforce_active_subscription_limit
before insert or update of status, user_id on public.user_subscriptions
for each row execute function public.enforce_active_subscription_limit();

create table if not exists public.diamond_wallets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  available_diamonds bigint not null default 0 check (available_diamonds >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.chat_reward_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  chat_request_id uuid not null,
  subscription_id uuid not null references public.user_subscriptions(id),
  diamonds integer not null check (diamonds > 0),
  completed_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (chat_request_id, subscription_id)
);
create index if not exists chat_reward_ledger_user_created
  on public.chat_reward_ledger (user_id, created_at desc);

create table if not exists public.daily_chat_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  utc_date date not null,
  completed_chats integer not null default 0 check (completed_chats >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, utc_date)
);

alter table public.user_subscriptions enable row level security;
alter table public.diamond_wallets enable row level security;
alter table public.chat_reward_ledger enable row level security;
alter table public.daily_chat_usage enable row level security;

create policy "users read own subscriptions" on public.user_subscriptions for select using (auth.uid() = user_id);
create policy "users read own wallet" on public.diamond_wallets for select using (auth.uid() = user_id);
create policy "users read own reward ledger" on public.chat_reward_ledger for select using (auth.uid() = user_id);
create policy "users read own daily usage" on public.daily_chat_usage for select using (auth.uid() = user_id);

create or replace function public.credit_stacked_chat_reward(
  p_user_id uuid,
  p_chat_request_id uuid,
  p_completed_at timestamptz
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  subscription_record record;
  contribution integer;
  inserted_diamonds integer;
  total_credit integer := 0;
begin
  if p_completed_at > now() + interval '1 minute' then
    raise exception 'Completion timestamp cannot be in the future';
  end if;

  for subscription_record in
    select subscription.id, subscription.plan_id, subscription.earned_diamonds,
           plan.diamonds_per_chat, plan.monthly_diamond_cap
    from public.user_subscriptions subscription
    join public.membership_plans plan on plan.id = subscription.plan_id and plan.enabled
    where subscription.user_id = p_user_id
      and subscription.status = 'active'
      and subscription.activated_at <= p_completed_at
      and p_completed_at < subscription.expires_at
    order by subscription.id
    for update of subscription
  loop
    contribution := least(
      subscription_record.diamonds_per_chat,
      greatest(0, subscription_record.monthly_diamond_cap - subscription_record.earned_diamonds)
    );
    if contribution <= 0 then continue; end if;

    inserted_diamonds := null;
    insert into public.chat_reward_ledger (user_id, chat_request_id, subscription_id, diamonds, completed_at)
    values (p_user_id, p_chat_request_id, subscription_record.id, contribution, p_completed_at)
    on conflict (chat_request_id, subscription_id) do nothing
    returning diamonds into inserted_diamonds;

    if inserted_diamonds is not null then
      update public.user_subscriptions
      set earned_diamonds = earned_diamonds + inserted_diamonds, updated_at = now()
      where id = subscription_record.id;
      total_credit := total_credit + inserted_diamonds;
    end if;
  end loop;

  if total_credit > 0 then
    insert into public.diamond_wallets (user_id, available_diamonds)
    values (p_user_id, total_credit)
    on conflict (user_id) do update
      set available_diamonds = public.diamond_wallets.available_diamonds + excluded.available_diamonds,
          updated_at = now();
    -- This function runs after the referral migration is installed. Keeping this
    -- call in the same transaction ties commission eligibility to committed rewards.
    perform public.record_eligible_chat_earning(
      p_user_id,
      p_chat_request_id,
      total_credit,
      'chat:' || p_chat_request_id::text,
      p_completed_at
    );
  end if;
  return total_credit;
end $$;

revoke all on function public.credit_stacked_chat_reward(uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.credit_stacked_chat_reward(uuid, uuid, timestamptz) to service_role;
