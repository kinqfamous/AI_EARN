-- Read-only administrator reporting for verified referral attribution.
-- Verification is the existing auth.users.email_confirmed_at gate used by
-- commit_referral_attribution; referral_relationships is the canonical,
-- single-referrer attribution record.
create index if not exists referral_relationships_active_attributed
  on public.referral_relationships (attributed_at, referrer_user_id, referred_user_id)
  where status = 'active';

-- auth.users is managed by Supabase Auth and owned by its service role. The
-- migration role cannot add indexes there, so keep verification filtering in
-- the reporting query and index only application-owned referral tables below.

create index if not exists referral_relationships_active_referred
  on public.referral_relationships (referred_user_id, referrer_user_id)
  where status = 'active';

create or replace function public.admin_verified_referrals_leaderboard(
  p_period text default 'all_time',
  p_search text default '',
  p_limit integer default 25,
  p_offset integer default 0
) returns jsonb
language plpgsql security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_day_start timestamptz;
  v_day_end timestamptz;
  v_week_start timestamptz;
  v_week_end timestamptz;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_period_label text;
  v_result jsonb;
begin
  if p_period not in ('daily', 'weekly', 'all_time') then
    raise exception 'invalid reporting period' using errcode = '22023';
  end if;
  if p_limit < 1 or p_limit > 100 or p_offset < 0 or p_offset > 1000000 then
    raise exception 'invalid pagination' using errcode = '22023';
  end if;

  v_day_start := date_trunc('day', v_now at time zone 'UTC') at time zone 'UTC';
  v_day_end := v_day_start + interval '1 day';
  v_week_start := date_trunc('week', v_now at time zone 'UTC') at time zone 'UTC';
  v_week_end := v_week_start + interval '7 days';
  v_period_start := case p_period when 'daily' then v_day_start when 'weekly' then v_week_start else null end;
  v_period_end := case p_period when 'daily' then v_day_end when 'weekly' then v_week_end else null end;
  v_period_label := case p_period
    when 'daily' then to_char(v_day_start at time zone 'UTC', 'YYYY-MM-DD') || ' UTC'
    when 'weekly' then to_char(v_week_start at time zone 'UTC', 'YYYY-MM-DD') || ' to ' || to_char((v_week_start + interval '6 days') at time zone 'UTC', 'YYYY-MM-DD') || ' UTC'
    else 'Since platform launch'
  end;

  with verified as materialized (
    select u.id, u.email_confirmed_at
    from auth.users u
    where u.email_confirmed_at is not null
  ),
  valid_referrals as materialized (
    select r.referrer_user_id, r.referred_user_id, referred.email_confirmed_at as verified_at, r.referral_code_used,
           coalesce(p.username, 'user_' || left(replace(r.referrer_user_id::text, '-', ''), 10)) as username
    from public.referral_relationships r
    join verified referred on referred.id = r.referred_user_id
    left join public.profiles p on p.user_id = r.referrer_user_id
    where r.status = 'active'
      and r.referrer_user_id <> r.referred_user_id
  ),
  aggregated as (
    select referrer_user_id, username,
      count(*) filter (where v_period_start is null or (verified_at >= v_period_start and verified_at < v_period_end))::bigint as period_count,
      count(*)::bigint as all_time_count,
      min(verified_at) filter (where v_period_start is null or (verified_at >= v_period_start and verified_at < v_period_end)) as first_qualifying_at,
      min(referral_code_used) as referral_code
    from valid_referrals
    group by referrer_user_id, username
  ),
  ranked as (
    select aggregated.*, row_number() over (
      order by period_count desc, first_qualifying_at asc nulls last, referrer_user_id asc
    ) as rank
    from aggregated
  ),
  searched as (
    select * from ranked
    where (p_period = 'all_time' or period_count > 0)
      and (coalesce(p_search, '') = '' or username ilike '%' || replace(replace(replace(p_search, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%' escape E'\\')
  ),
  summary as (
    select
      count(*) filter (where email_confirmed_at >= v_day_start and email_confirmed_at < v_day_end)::bigint as verified_today,
      count(*) filter (where email_confirmed_at >= v_week_start and email_confirmed_at < v_week_end)::bigint as verified_week,
      count(*)::bigint as verified_all_time
    from verified
  )
  select jsonb_build_object(
    'period', p_period,
    'periodLabel', v_period_label,
    'asOf', v_now,
    'summary', jsonb_build_object(
      'verifiedToday', summary.verified_today,
      'verifiedThisWeek', summary.verified_week,
      'verifiedAllTime', summary.verified_all_time,
      'verifiedReferredAllTime', (select count(*) from valid_referrals)::bigint,
      'verifiedWithoutReferralAllTime', greatest(summary.verified_all_time - (select count(*) from valid_referrals)::bigint, 0)
    ),
    'total', (select count(*) from searched),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'rank', ranked_page.rank,
        'userId', ranked_page.referrer_user_id,
        'username', ranked_page.username,
        'verifiedReferrals', ranked_page.period_count,
        'allTimeVerifiedReferrals', ranked_page.all_time_count,
        'firstQualifyingAt', ranked_page.first_qualifying_at,
        'referralCode', ranked_page.referral_code
      ) order by ranked_page.period_count desc, ranked_page.first_qualifying_at asc nulls last, ranked_page.referrer_user_id asc)
      from (
        select searched.*
        from searched
        order by period_count desc, first_qualifying_at asc nulls last, referrer_user_id asc
        limit p_limit offset p_offset
      ) ranked_page
    ), '[]'::jsonb)
  ) into v_result
  from summary;

  return v_result;
end;
$$;

revoke all on function public.admin_verified_referrals_leaderboard(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.admin_verified_referrals_leaderboard(text, text, integer, integer) to service_role;
