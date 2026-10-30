-- Private, account-scoped settings. Access is mediated by authenticated server
-- routes so wallet addresses and preferences are never publicly queryable.
create table if not exists public.account_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  solana_wallet_address text not null default '',
  product_notifications boolean not null default true,
  email_updates boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint account_settings_wallet_format check (
    solana_wallet_address = '' or solana_wallet_address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
  )
);

alter table public.account_settings enable row level security;
revoke all on public.account_settings from public, anon, authenticated;
grant all on public.account_settings to service_role;
