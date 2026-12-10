-- Read-only referral-count reporting, separate from the referral earnings ledger.
-- Counts come from active referral relationships and current email verification
-- state comes only from auth.users.email_confirmed_at.
create or replace function public.admin_referral_count_leaderboard(
  p_period text default 'all_time',
  p_limit integer default 25,
  p_offset integer default 0
) returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, public, auth, pg_temp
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
  if p_period is null or p_period not in ('daily', 'weekly', 'all_time') then
    raise exception 'invalid reporting period' using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 100 or p_offset is null or p_offset < 0 or p_offset > 1000000 then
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
    when 'weekly' then to_char(v_week_start at time zone 'UTC', 'YYYY-MM-DD') || ' to ' || to_char((v_week_end - interval '1 day') at time zone 'UTC', 'YYYY-MM-DD') || ' UTC'
    else 'All Time'
  end;

  with qualifying as materialized (
    select r.referrer_user_id, r.referred_user_id, r.attributed_at,
           (u.email_confirmed_at is not null) as is_verified,
           coalesce(p.username, 'User') as username
    from public.referral_relationships r
    join auth.users u on u.id = r.referred_user_id
    left join public.profiles p on p.user_id = r.referrer_user_id
    where r.status = 'active'
      and r.referrer_user_id <> r.referred_user_id
      and (v_period_start is null or (r.attributed_at >= v_period_start and r.attributed_at < v_period_end))
  ),
  aggregated as (
    select referrer_user_id, username,
           count(*)::bigint as total_referrals,
           count(*) filter (where is_verified)::bigint as verified_referrals,
           (count(*) - count(*) filter (where is_verified))::bigint as unverified_referrals,
           max(attributed_at) as latest_referral_at
    from qualifying
    group by referrer_user_id, username
  ),
  ranked as (
    select aggregated.*,
           round(verified_referrals::numeric * 100 / nullif(total_referrals, 0), 1) as verification_rate,
           row_number() over (
             order by total_referrals desc, verified_referrals desc, username asc, referrer_user_id asc
           ) as rank
    from aggregated
  ),
  summary as (
    select coalesce(sum(total_referrals), 0)::bigint as total_referrals,
           coalesce(sum(verified_referrals), 0)::bigint as verified_referrals,
           coalesce(sum(unverified_referrals), 0)::bigint as unverified_referrals,
           count(*)::bigint as referrers
    from aggregated
  )
  select jsonb_build_object(
    'period', p_period,
    'periodLabel', v_period_label,
    'asOf', v_now,
    'summary', jsonb_build_object(
      'totalReferredAccounts', summary.total_referrals,
      'verifiedReferredAccounts', summary.verified_referrals,
      'unverifiedReferredAccounts', summary.unverified_referrals,
      'referrers', summary.referrers
    ),
    'total', (select count(*) from ranked),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'rank', page.rank,
        'username', page.username,
        'totalReferrals', page.total_referrals,
        'verifiedReferrals', page.verified_referrals,
        'unverifiedReferrals', page.unverified_referrals,
        'verificationRate', page.verification_rate,
        'latestReferralAt', page.latest_referral_at
      ) order by page.rank)
      from (
        select ranked.* from ranked order by ranked.rank limit p_limit offset p_offset
      ) page
    ), '[]'::jsonb)
  ) into v_result
  from summary;

  return v_result;
end;
$$;

revoke all on function public.admin_referral_count_leaderboard(text, integer, integer) from public, anon, authenticated;
grant execute on function public.admin_referral_count_leaderboard(text, integer, integer) to service_role;
