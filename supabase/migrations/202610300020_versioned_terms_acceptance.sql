-- Record versioned user acceptance in an immutable server-owned ledger.
create table if not exists public.terms_acceptances (
  user_id uuid not null references auth.users(id) on delete cascade,
  terms_version text not null,
  accepted_at timestamptz not null default now(),
  acceptance_method text not null check (acceptance_method in ('signup','in_app')),
  primary key (user_id, terms_version)
);
alter table public.terms_acceptances enable row level security;
revoke all on public.terms_acceptances from public, anon, authenticated;
grant select, insert on public.terms_acceptances to service_role;

create or replace function public.record_terms_acceptance_for_new_user()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if new.raw_user_meta_data->>'terms_version' is distinct from '2026-10-30'
     or new.raw_user_meta_data->>'terms_accepted' is distinct from 'true' then
    raise exception using errcode = '23514', message = 'Current AI EARN Terms & Conditions acceptance is required';
  end if;

  insert into public.terms_acceptances(user_id, terms_version, accepted_at, acceptance_method)
    values(new.id, '2026-10-30', now(), 'signup');
  return new;
end $$;
revoke all on function public.record_terms_acceptance_for_new_user() from public, anon, authenticated;

drop trigger if exists require_terms_acceptance_for_new_user on auth.users;
create trigger require_terms_acceptance_for_new_user
after insert on auth.users
for each row execute function public.record_terms_acceptance_for_new_user();
