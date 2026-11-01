-- Sender-provided context for payment cases that cannot be matched automatically.
-- These reports never count as payment verification or activate a subscription.
create table if not exists public.payment_manual_review_submissions (
  id uuid primary key default gen_random_uuid(),
  payment_intent_id uuid not null references public.payment_intents(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  user_email text not null,
  username text,
  sender_details text not null check (char_length(sender_details) between 10 and 3000),
  status text not null default 'pending' check (status in ('pending','reviewed')),
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id),
  admin_notes text,
  unique (payment_intent_id)
);
create index if not exists payment_manual_review_queue on public.payment_manual_review_submissions(status,submitted_at desc);
alter table public.payment_manual_review_submissions enable row level security;
revoke all on public.payment_manual_review_submissions from anon,authenticated;
grant select,insert,update on public.payment_manual_review_submissions to service_role;
