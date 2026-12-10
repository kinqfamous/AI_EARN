-- Complete Google onboarding even when optional referral attribution is rejected
-- or temporarily unavailable. Repeated calls check-and-set attribution through
-- commit_referral_attribution, which preserves its unique one-referrer invariant.
create or replace function public.complete_google_onboarding(
  p_user_id uuid, p_username text, p_referral_code text, p_terms_version text
)
returns text language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  state text;
  referral_result jsonb;
  referral_reason text := 'NONE';
  prior_sub text := current_setting('request.jwt.claim.sub', true);
begin
  perform 1 from aiearn_auth_private.google_onboarding where user_id = p_user_id for update;
  state := public.google_account_state(p_user_id);
  if state not in ('PENDING', 'READY') then return state; end if;

  if state = 'PENDING' then
    if p_terms_version is distinct from '2026-10-30' then return 'TERMS_REQUIRED'; end if;
    if p_username is null or char_length(btrim(p_username)) not between 3 and 20
       or btrim(p_username) !~ '^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$' then
      return 'INVALID_USERNAME';
    end if;
    perform set_config('request.jwt.claim.sub', p_user_id::text, true);
    perform public.set_profile_username(p_username);
  end if;

  if nullif(btrim(p_referral_code), '') is not null then
    perform set_config('request.jwt.claim.sub', p_user_id::text, true);
    begin
      referral_result := public.commit_referral_attribution(p_referral_code);
      referral_reason := coalesce(referral_result->>'reason', 'UNAVAILABLE');
    exception when others then
      -- Optional referral attribution is isolated so it cannot roll back account setup.
      referral_reason := 'UNAVAILABLE';
    end;
  end if;
  perform set_config('request.jwt.claim.sub', coalesce(prior_sub, ''), true);

  if state = 'PENDING' then
    insert into public.terms_acceptances(user_id, terms_version, acceptance_method)
      values (p_user_id, p_terms_version, 'signup') on conflict do nothing;
    insert into public.diamond_wallets(user_id) values (p_user_id) on conflict (user_id) do nothing;
    update aiearn_auth_private.google_onboarding set completed_at = now() where user_id = p_user_id;
  end if;

  return case referral_reason
    when 'ATTRIBUTED' then 'READY|ATTRIBUTED'
    when 'ALREADY_ATTRIBUTED' then 'READY|ALREADY_ATTRIBUTED'
    when 'INVALID_CODE' then 'READY|INVALID_CODE'
    when 'SELF_REFERRAL' then 'READY|SELF_REFERRAL'
    when 'REFERRER_LIMIT_REACHED' then 'READY|REFERRER_LIMIT_REACHED'
    when 'ATTRIBUTION_LOCKED' then 'READY|ATTRIBUTION_LOCKED'
    when 'NONE' then 'READY|NONE'
    else 'READY|UNAVAILABLE'
  end;
exception
  when raise_exception then
    if sqlerrm = 'Username is already taken' then return 'USERNAME_TAKEN'; end if;
    raise;
end $$;

revoke all on function public.complete_google_onboarding(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.complete_google_onboarding(uuid, text, text, text) to service_role;
