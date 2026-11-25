-- The canonical profile and referral triggers still reserve one row per Auth user.
-- A new Google user receives no terms record or usable account until completion.
create schema aiearn_auth_private;
revoke all on schema aiearn_auth_private from public, anon, authenticated;

create table aiearn_auth_private.google_onboarding (
  user_id uuid primary key references auth.users(id) on delete cascade,
  completed_at timestamptz
);
revoke all on aiearn_auth_private.google_onboarding from public, anon, authenticated;

create or replace function public.record_terms_acceptance_for_new_user()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if new.raw_app_meta_data->>'provider' = 'google' then
    insert into aiearn_auth_private.google_onboarding(user_id) values (new.id);
    return new;
  end if;

  if new.raw_user_meta_data->>'terms_version' is distinct from '2026-10-30'
     or new.raw_user_meta_data->>'terms_accepted' is distinct from 'true' then
    raise exception using errcode = '23514', message = 'Current AI EARN Terms & Conditions acceptance is required';
  end if;

  insert into public.terms_acceptances(user_id, terms_version, accepted_at, acceptance_method)
    values(new.id, '2026-10-30', now(), 'signup');
  return new;
end $$;

create function public.google_account_state(p_user_id uuid)
returns text language sql stable security definer set search_path = pg_catalog, public as $$
  select case
    when not exists (
      select 1 from auth.users u join auth.identities i on i.user_id = u.id
      where u.id = p_user_id and u.email_confirmed_at is not null
        and i.provider = 'google' and i.identity_data->>'email_verified' = 'true'
        and lower(i.identity_data->>'email') = lower(u.email)
    ) then 'INVALID_GOOGLE_IDENTITY'
    when public.admin_user_is_restricted(p_user_id) then 'ACCOUNT_RESTRICTED'
    when exists (
      select 1 from aiearn_auth_private.google_onboarding where user_id = p_user_id and completed_at is null
    ) then 'PENDING'
    else 'READY'
  end
$$;
revoke all on function public.google_account_state(uuid) from public, anon, authenticated;
grant execute on function public.google_account_state(uuid) to service_role;

create function public.complete_google_onboarding(
  p_user_id uuid, p_username text, p_referral_code text, p_terms_version text
)
returns text language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  state text;
  referral_result jsonb;
  prior_sub text := current_setting('request.jwt.claim.sub', true);
begin
  -- Serialize submissions for the same user before checking whether work is needed.
  perform 1 from aiearn_auth_private.google_onboarding where user_id = p_user_id for update;
  state := public.google_account_state(p_user_id);
  if state <> 'PENDING' then return state; end if;
  if p_terms_version is distinct from '2026-10-30' then return 'TERMS_REQUIRED'; end if;
  if p_username is null or char_length(btrim(p_username)) not between 3 and 20
     or btrim(p_username) !~ '^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$' then
    return 'INVALID_USERNAME';
  end if;

  -- Reuse the same user-scoped profile and referral functions as email signup.
  perform set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform public.set_profile_username(p_username);

  if nullif(btrim(p_referral_code), '') is not null then
    referral_result := public.commit_referral_attribution(p_referral_code);
    if referral_result->>'reason' is distinct from 'ATTRIBUTED'
       and referral_result->>'reason' is distinct from 'ALREADY_ATTRIBUTED' then
      raise exception using errcode = 'PGA01', message = 'Referral attribution rejected';
    end if;
  end if;
  perform set_config('request.jwt.claim.sub', coalesce(prior_sub, ''), true);

  insert into public.terms_acceptances(user_id, terms_version, acceptance_method)
    values (p_user_id, p_terms_version, 'signup') on conflict do nothing;
  -- Free entitlements already apply automatically when no paid plan is active.
  insert into public.diamond_wallets(user_id) values (p_user_id) on conflict (user_id) do nothing;
  update aiearn_auth_private.google_onboarding set completed_at = now() where user_id = p_user_id;
  return 'READY';
exception
  when sqlstate 'PGA01' then return 'INVALID_REFERRAL';
  when raise_exception then
    if sqlerrm = 'Username is already taken' then return 'USERNAME_TAKEN'; end if;
    raise;
end $$;
revoke all on function public.complete_google_onboarding(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.complete_google_onboarding(uuid, text, text, text) to service_role;

create function public.enforce_google_data_access()
returns void language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  actor_id uuid := auth.uid();
  claims jsonb := auth.jwt();
begin
  if claims->>'role' is distinct from 'authenticated' or actor_id is null then return; end if;
  if exists (
    select 1 from aiearn_auth_private.google_onboarding o where o.user_id = actor_id and o.completed_at is null
  ) then
    raise insufficient_privilege using message = 'Complete account setup to continue';
  end if;
  if claims->'amr' @> '[{"method":"oauth"}]'::jsonb
     and (claims->'app_metadata'->>'provider' = 'google'
          or claims->'app_metadata'->'providers' ? 'google')
     and public.google_account_state(actor_id) <> 'READY' then
    raise insufficient_privilege using message = 'This account cannot access this resource';
  end if;
end $$;
revoke all on function public.enforce_google_data_access() from public;
grant execute on function public.enforce_google_data_access() to anon, authenticated, service_role;

-- PostgREST supports one pre-request function. Refuse to replace another guard.
do $$
begin
  if exists (
    select 1 from pg_db_role_setting s
    cross join lateral unnest(s.setconfig) as c(setting)
    where s.setrole = 'authenticator'::regrole
      and s.setdatabase in (0, (select oid from pg_database where datname = current_database()))
      and c.setting like 'pgrst.db_pre_request=%'
      and c.setting <> 'pgrst.db_pre_request=public.enforce_google_data_access'
  ) then
    raise exception 'Compose the existing PostgREST guard with enforce_google_data_access before enabling Google Auth';
  end if;
  execute format(
    'alter role authenticator in database %I set pgrst.db_pre_request = %L',
    current_database(), 'public.enforce_google_data_access'
  );
end $$;
notify pgrst, 'reload config';
notify pgrst, 'reload schema';
