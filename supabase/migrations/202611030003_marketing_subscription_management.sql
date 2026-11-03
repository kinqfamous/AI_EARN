-- Consent history, opaque recipient-bound email actions, and aggregate analytics.
alter table public.email_preferences
  add column if not exists unsubscribed_at timestamptz;

alter table public.email_campaigns
  add column if not exists include_marketing_invitation boolean not null default false;

create table if not exists public.email_consent_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null check (action in ('subscribed','unsubscribed')),
  source text not null check (source in ('account_settings','email_invitation','unsubscribe_link')),
  campaign_id uuid references public.email_campaigns(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists email_consent_events_action_created
  on public.email_consent_events(action, created_at desc);
create index if not exists email_consent_events_user_created
  on public.email_consent_events(user_id, created_at desc);
alter table public.email_consent_events enable row level security;
revoke all on public.email_consent_events from public, anon, authenticated, service_role;

create table if not exists public.email_action_tokens (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  email_snapshot text not null,
  purpose text not null check (purpose in ('subscribe_invitation','unsubscribe')),
  campaign_id uuid references public.email_campaigns(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  consumed_at timestamptz,
  decision text check (decision in ('confirmed','declined')),
  check ((purpose = 'subscribe_invitation' and expires_at is not null) or (purpose = 'unsubscribe' and expires_at is null))
);
create index if not exists email_action_tokens_user_purpose
  on public.email_action_tokens(user_id, purpose, created_at desc);
alter table public.email_action_tokens enable row level security;
revoke all on public.email_action_tokens from public, anon, authenticated, service_role;

create table if not exists public.email_action_rate_limits (
  ip_hash text primary key check (ip_hash ~ '^[0-9a-f]{64}$'),
  window_started_at timestamptz not null,
  attempts integer not null check (attempts > 0)
);
create index if not exists email_action_rate_limits_window on public.email_action_rate_limits(window_started_at);
alter table public.email_action_rate_limits enable row level security;
revoke all on public.email_action_rate_limits from public, anon, authenticated, service_role;

insert into public.email_templates(id,category,subject,html_body,text_body,allowed_variables)
values (
  'operational_notice_with_invitation','transactional','AI EARN service notice: {{service_name}}',
  '<div style="font-family:Arial,sans-serif;background:#fff;color:#111;padding:24px;border-top:6px solid #f4c430;max-width:640px;margin:auto"><h1 style="margin:0 0 20px">AI EARN</h1><h2>{{notice_label}}</h2><p>Service: {{service_name}}</p><p>Started: {{started_at}}</p><p>{{expected_resolution}}</p><p>This operational notice was sent to verified account addresses.</p><p><a href="{{dashboard_url}}" style="color:#111">Open your AI EARN dashboard</a></p><section style="margin-top:28px;padding:20px;background:#fff9df;border:1px solid #f4c430;border-radius:10px;text-align:center"><h2 style="margin:0 0 8px">Stay Connected with AI EARN</h2><p style="margin:0 0 16px">Get updates about new features, community rewards, promotions, and special offers.</p><a href="{{marketing_invitation_url}}" style="display:inline-block;background:#f4c430;color:#111;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:6px">Subscribe to Marketing Updates</a></section></div>',
  'AI EARN service notice: {{notice_label}}. Service: {{service_name}}. Started: {{started_at}}. {{expected_resolution}}. Open your dashboard: {{dashboard_url}}. Stay Connected with AI EARN: Get updates about new features, community rewards, promotions, and special offers. Subscribe to Marketing Updates: {{marketing_invitation_url}}',
  '{service_name,notice_label,started_at,expected_resolution,dashboard_url,marketing_invitation_url}'
) on conflict(id) do nothing;

create or replace function public.set_marketing_email_preference(p_user_id uuid, p_enabled boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_email text; v_confirmed timestamptz; v_opt_in boolean; v_consent_at timestamptz;
  v_unsubscribed_at timestamptz; v_source text;
begin
  select lower(u.email), u.email_confirmed_at into v_email, v_confirmed
  from auth.users u where u.id = p_user_id;
  if not found then raise exception 'USER_NOT_FOUND'; end if;
  if p_enabled and v_confirmed is null then raise exception 'VERIFIED_EMAIL_REQUIRED'; end if;
  if p_enabled and exists(select 1 from public.email_suppressions s where lower(s.email) = v_email) then
    raise exception 'MARKETING_SUPPRESSED';
  end if;

  insert into public.email_preferences(user_id, marketing_opt_in)
  values (p_user_id, false) on conflict (user_id) do nothing;
  select p.marketing_opt_in, p.consent_at, p.unsubscribed_at, p.consent_source
    into v_opt_in, v_consent_at, v_unsubscribed_at, v_source
  from public.email_preferences p where p.user_id = p_user_id for update;

  if p_enabled and not v_opt_in then
    v_consent_at := pg_catalog.now(); v_unsubscribed_at := null; v_source := 'account_settings';
    update public.email_preferences set marketing_opt_in = true, consent_at = v_consent_at,
      consent_source = v_source, unsubscribed_at = null, updated_at = pg_catalog.now()
    where user_id = p_user_id;
    insert into public.email_consent_events(user_id, action, source)
      values(p_user_id, 'subscribed', 'account_settings');
  elsif not p_enabled and v_opt_in then
    v_opt_in := false; v_unsubscribed_at := pg_catalog.now();
    update public.email_preferences set marketing_opt_in = false,
      unsubscribed_at = v_unsubscribed_at, updated_at = pg_catalog.now()
    where user_id = p_user_id;
    insert into public.email_consent_events(user_id, action, source)
      values(p_user_id, 'unsubscribed', 'account_settings');
  end if;
  return pg_catalog.jsonb_build_object('marketingOptIn', coalesce(v_opt_in,false),
    'consentAt', v_consent_at, 'unsubscribedAt', v_unsubscribed_at, 'consentSource', v_source);
end $$;
revoke all on function public.set_marketing_email_preference(uuid,boolean) from public, anon, authenticated;
grant execute on function public.set_marketing_email_preference(uuid,boolean) to service_role;

create or replace function public.create_email_action_tokens(p_campaign_id uuid, p_tokens jsonb)
returns table(user_id uuid, purpose text, token_hash text)
language plpgsql security definer set search_path = '' as $$
declare v_audience text; v_include_invitation boolean; v_scheduled_at timestamptz;
begin
  if p_campaign_id is not null then
    select c.audience, c.include_marketing_invitation, c.scheduled_at into v_audience, v_include_invitation, v_scheduled_at
    from public.email_campaigns c where c.id = p_campaign_id;
    if not found then raise exception 'CAMPAIGN_NOT_FOUND'; end if;
  end if;
  if jsonb_typeof(p_tokens) <> 'array' then raise exception 'INVALID_EMAIL_ACTION_TOKENS'; end if;
  return query
  insert into public.email_action_tokens(token_hash, user_id, email_snapshot, purpose, campaign_id, expires_at)
  select x.token_hash, u.id, lower(u.email), x.purpose, p_campaign_id,
    case when x.purpose = 'subscribe_invitation' then greatest(pg_catalog.now(), coalesce(v_scheduled_at, pg_catalog.now())) + interval '14 days' else null end
  from pg_catalog.jsonb_to_recordset(p_tokens) as x(user_id uuid, email text, purpose text, token_hash text)
  join auth.users u on u.id = x.user_id and lower(u.email) = lower(x.email) and u.email_confirmed_at is not null
  where x.token_hash ~ '^[0-9a-f]{64}$'
    and x.purpose in ('subscribe_invitation','unsubscribe')
    and not exists(select 1 from public.email_suppressions s where lower(s.email) = lower(u.email))
    and (x.purpose <> 'subscribe_invitation' or (
      (p_campaign_id is null or (v_audience = 'verified_users' and v_include_invitation))
      and not exists(select 1 from public.email_preferences p where p.user_id = u.id and p.marketing_opt_in)
    ))
    and (x.purpose <> 'unsubscribe' or p_campaign_id is null or v_audience = 'marketing_subscribers')
  on conflict(token_hash) do nothing
  returning email_action_tokens.user_id, email_action_tokens.purpose, email_action_tokens.token_hash;
end $$;
revoke all on function public.create_email_action_tokens(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.create_email_action_tokens(uuid,jsonb) to service_role;

create or replace function public.get_marketing_invitation_status(p_token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_user uuid; v_email text; v_expires timestamptz; v_consumed timestamptz;
  v_current_email text; v_verified timestamptz; v_opt_in boolean;
begin
  if p_token_hash !~ '^[0-9a-f]{64}$' then return pg_catalog.jsonb_build_object('status','invalid'); end if;
  select t.user_id, t.email_snapshot, t.expires_at, t.consumed_at
    into v_user, v_email, v_expires, v_consumed
  from public.email_action_tokens t where t.token_hash = p_token_hash and t.purpose = 'subscribe_invitation';
  if not found then return pg_catalog.jsonb_build_object('status','invalid'); end if;
  if v_consumed is not null then return pg_catalog.jsonb_build_object('status','already_used'); end if;
  if v_expires <= pg_catalog.now() then return pg_catalog.jsonb_build_object('status','expired'); end if;
  select lower(u.email), u.email_confirmed_at into v_current_email, v_verified
    from auth.users u where u.id = v_user;
  if v_current_email is distinct from v_email or v_verified is null then
    return pg_catalog.jsonb_build_object('status','unverified');
  end if;
  if exists(select 1 from public.email_suppressions s where lower(s.email) = v_email) then
    return pg_catalog.jsonb_build_object('status','suppressed');
  end if;
  select p.marketing_opt_in into v_opt_in from public.email_preferences p where p.user_id = v_user;
  if v_opt_in then return pg_catalog.jsonb_build_object('status','already_subscribed'); end if;
  return pg_catalog.jsonb_build_object('status','ready');
end $$;
revoke all on function public.get_marketing_invitation_status(text) from public, anon, authenticated;
grant execute on function public.get_marketing_invitation_status(text) to service_role;

create or replace function public.confirm_marketing_email_invitation(p_token_hash text, p_confirm boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_user uuid; v_email text; v_consumed timestamptz; v_expiry timestamptz;
  v_current_email text; v_verified timestamptz; v_opt_in boolean;
begin
  if p_token_hash !~ '^[0-9a-f]{64}$' then return pg_catalog.jsonb_build_object('status','invalid'); end if;
  update public.email_action_tokens t set consumed_at = pg_catalog.now(),
    decision = case when p_confirm then 'confirmed' else 'declined' end
  where t.token_hash = p_token_hash and t.purpose = 'subscribe_invitation'
    and t.consumed_at is null and t.expires_at > pg_catalog.now()
  returning t.user_id, t.email_snapshot into v_user, v_email;
  if not found then
    select t.consumed_at, t.expires_at into v_consumed, v_expiry
    from public.email_action_tokens t where t.token_hash = p_token_hash and t.purpose = 'subscribe_invitation';
    if not found then return pg_catalog.jsonb_build_object('status','invalid'); end if;
    if v_consumed is not null then return pg_catalog.jsonb_build_object('status','already_used'); end if;
    return pg_catalog.jsonb_build_object('status','expired');
  end if;
  if not p_confirm then return pg_catalog.jsonb_build_object('status','declined'); end if;
  select lower(u.email), u.email_confirmed_at into v_current_email, v_verified
    from auth.users u where u.id = v_user;
  if v_current_email is distinct from v_email or v_verified is null then
    return pg_catalog.jsonb_build_object('status','unverified');
  end if;
  if exists(select 1 from public.email_suppressions s where lower(s.email) = v_email) then
    return pg_catalog.jsonb_build_object('status','suppressed');
  end if;
  insert into public.email_preferences(user_id, marketing_opt_in) values(v_user,false)
    on conflict(user_id) do nothing;
  select p.marketing_opt_in into v_opt_in from public.email_preferences p where p.user_id = v_user for update;
  if v_opt_in then return pg_catalog.jsonb_build_object('status','already_subscribed'); end if;
  update public.email_preferences set marketing_opt_in = true, consent_at = pg_catalog.now(),
    consent_source = 'email_invitation', unsubscribed_at = null, updated_at = pg_catalog.now()
  where user_id = v_user;
  insert into public.email_consent_events(user_id, action, source, campaign_id)
  select v_user, 'subscribed', 'email_invitation', t.campaign_id
  from public.email_action_tokens t where t.token_hash = p_token_hash;
  return pg_catalog.jsonb_build_object('status','subscribed');
end $$;
revoke all on function public.confirm_marketing_email_invitation(text,boolean) from public, anon, authenticated;
grant execute on function public.confirm_marketing_email_invitation(text,boolean) to service_role;

create or replace function public.unsubscribe_marketing_email(p_token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_user uuid; v_email text; v_current_email text; v_opt_in boolean; v_campaign uuid;
begin
  if p_token_hash !~ '^[0-9a-f]{64}$' then return pg_catalog.jsonb_build_object('status','invalid'); end if;
  select t.user_id, t.email_snapshot, t.campaign_id into v_user, v_email, v_campaign
  from public.email_action_tokens t where t.token_hash = p_token_hash and t.purpose = 'unsubscribe';
  if not found then return pg_catalog.jsonb_build_object('status','invalid'); end if;
  select lower(u.email) into v_current_email from auth.users u where u.id = v_user;
  if v_current_email is distinct from v_email then return pg_catalog.jsonb_build_object('status','invalid'); end if;
  insert into public.email_preferences(user_id, marketing_opt_in) values(v_user,false)
    on conflict(user_id) do nothing;
  select p.marketing_opt_in into v_opt_in from public.email_preferences p where p.user_id = v_user for update;
  if v_opt_in then
    update public.email_preferences set marketing_opt_in = false,
      unsubscribed_at = pg_catalog.now(), updated_at = pg_catalog.now() where user_id = v_user;
    insert into public.email_consent_events(user_id, action, source, campaign_id)
      values(v_user, 'unsubscribed', 'unsubscribe_link', v_campaign);
  end if;
  return pg_catalog.jsonb_build_object('status','unsubscribed');
end $$;
revoke all on function public.unsubscribe_marketing_email(text) from public, anon, authenticated;
grant execute on function public.unsubscribe_marketing_email(text) to service_role;

create or replace function public.unsubscribe_marketing_email_legacy(p_user_id uuid, p_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_current_email text; v_opt_in boolean;
begin
  select lower(u.email) into v_current_email from auth.users u where u.id = p_user_id;
  if v_current_email is null or v_current_email is distinct from lower(p_email) then
    return pg_catalog.jsonb_build_object('status','invalid');
  end if;
  insert into public.email_preferences(user_id, marketing_opt_in) values(p_user_id,false)
    on conflict(user_id) do nothing;
  select p.marketing_opt_in into v_opt_in from public.email_preferences p where p.user_id = p_user_id for update;
  if v_opt_in then
    update public.email_preferences set marketing_opt_in = false,
      unsubscribed_at = pg_catalog.now(), updated_at = pg_catalog.now() where user_id = p_user_id;
    insert into public.email_consent_events(user_id, action, source)
      values(p_user_id, 'unsubscribed', 'unsubscribe_link');
  end if;
  return pg_catalog.jsonb_build_object('status','unsubscribed');
end $$;
revoke all on function public.unsubscribe_marketing_email_legacy(uuid,text) from public, anon, authenticated;
grant execute on function public.unsubscribe_marketing_email_legacy(uuid,text) to service_role;

create or replace function public.allow_email_action_attempt(p_ip_hash text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_attempts integer;
begin
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' then return false; end if;
  delete from public.email_action_rate_limits
    where window_started_at < pg_catalog.now() - interval '1 day';
  insert into public.email_action_rate_limits(ip_hash, window_started_at, attempts)
  values(p_ip_hash, pg_catalog.now(), 1)
  on conflict(ip_hash) do update set
    attempts = case when email_action_rate_limits.window_started_at < pg_catalog.now() - interval '15 minutes'
      then 1 else email_action_rate_limits.attempts + 1 end,
    window_started_at = case when email_action_rate_limits.window_started_at < pg_catalog.now() - interval '15 minutes'
      then pg_catalog.now() else email_action_rate_limits.window_started_at end
  returning attempts into v_attempts;
  return v_attempts <= 30;
end $$;
revoke all on function public.allow_email_action_attempt(text) from public, anon, authenticated;
grant execute on function public.allow_email_action_attempt(text) to service_role;

create or replace function public.is_email_recipient_eligible(
  p_user_id uuid, p_email text, p_category text, p_test_mode boolean default false
) returns boolean language sql security definer set search_path = '' as $$
  select exists(
    select 1 from auth.users u
    where u.id = p_user_id and u.email_confirmed_at is not null
      and lower(u.email) = lower(p_email)
      and not exists(select 1 from public.email_suppressions s where pg_catalog.lower(s.email) = pg_catalog.lower(p_email))
      and (p_category <> 'marketing' or coalesce(p_test_mode,false) or exists(
        select 1 from public.email_preferences p where p.user_id = u.id and p.marketing_opt_in
      ))
  );
$$;
revoke all on function public.is_email_recipient_eligible(uuid,text,text,boolean) from public, anon, authenticated;
grant execute on function public.is_email_recipient_eligible(uuid,text,text,boolean) to service_role;

create or replace function public.admin_email_marketing_analytics()
returns jsonb language sql security definer set search_path = '' as $$
  with active as (
    select p.user_id, lower(u.email) as email
    from public.email_preferences p join auth.users u on u.id = p.user_id
    where p.marketing_opt_in and u.email is not null and u.email_confirmed_at is not null
  ),
  metrics as (
    select
      (select count(*) from active) as active_subscribers,
      (select count(distinct e.user_id) from public.email_consent_events e
       join public.email_preferences p on p.user_id = e.user_id
       where e.action = 'unsubscribed' and not p.marketing_opt_in) as unsubscribed_users,
      (select count(distinct e.user_id) from public.email_consent_events e
       where e.action = 'subscribed' and e.created_at >= pg_catalog.now() - interval '30 days') as new_subscribers_30_days,
      (select count(*) from active a where not exists(
        select 1 from public.email_suppressions s where pg_catalog.lower(s.email) = a.email
      )) as eligible_recipients
  )
  select pg_catalog.jsonb_build_object(
    'activeSubscribers', active_subscribers,
    'unsubscribedUsers', unsubscribed_users,
    'newSubscribers30Days', new_subscribers_30_days,
    'eligibleRecipients', eligible_recipients
  ) from metrics;
$$;
revoke all on function public.admin_email_marketing_analytics() from public, anon, authenticated;
grant execute on function public.admin_email_marketing_analytics() to service_role;

create or replace function public.create_email_campaign(
  p_actor uuid, p_audience text, p_subject text, p_html text, p_text text, p_scheduled_at timestamptz default null
) returns uuid language plpgsql security definer set search_path = pg_catalog,public as $$
declare v_campaign uuid; v_role text;
begin
  select role into v_role from public.admin_staff_roles where user_id = p_actor;
  if v_role is distinct from 'super_admin' then raise exception 'Super Admin required'; end if;
  if p_audience <> 'marketing_subscribers' or length(trim(p_subject)) not between 1 and 160 then
    raise exception 'Only consented marketing campaigns may be composed';
  end if;
  insert into public.email_campaigns(created_by,audience,subject,html_body,text_body,status,scheduled_at)
  values(p_actor,p_audience,p_subject,p_html,p_text,'preparing',p_scheduled_at) returning id into v_campaign;
  insert into public.campaign_recipients(campaign_id,user_id,email)
  select v_campaign,u.id,lower(u.email)
  from auth.users u join public.email_preferences p on p.user_id = u.id and p.marketing_opt_in
  where u.email is not null and u.email_confirmed_at is not null
    and not exists(select 1 from public.email_suppressions s where pg_catalog.lower(s.email) = pg_catalog.lower(u.email));
  return v_campaign;
end $$;
revoke all on function public.create_email_campaign(uuid,text,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.create_email_campaign(uuid,text,text,text,text,timestamptz) to service_role;

create or replace function public.count_marketing_email_subscribers()
returns bigint language sql security definer set search_path = pg_catalog,public as $$
  select count(*) from auth.users u
  join public.email_preferences p on p.user_id = u.id and p.marketing_opt_in
  where u.email is not null and u.email_confirmed_at is not null
    and not exists(select 1 from public.email_suppressions s where pg_catalog.lower(s.email) = pg_catalog.lower(u.email));
$$;
revoke all on function public.count_marketing_email_subscribers() from public,anon,authenticated;
grant execute on function public.count_marketing_email_subscribers() to service_role;

create or replace function public.admin_email_campaign_delivery_stats()
returns jsonb language sql security definer set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'campaignId', s.campaign_id,
    'queued', s.queued,
    'sending', s.sending,
    'sent', s.sent,
    'delivered', s.delivered,
    'failed', s.failed,
    'suppressed', s.suppressed,
    'bounced', s.bounced,
    'complained', s.complained
  )), '[]'::jsonb)
  from (
    select r.campaign_id,
      count(*) filter (where r.status = 'queued') as queued,
      count(*) filter (where r.status = 'sending') as sending,
      count(*) filter (where r.status = 'sent') as sent,
      count(*) filter (where r.status = 'delivered') as delivered,
      count(*) filter (where r.status = 'failed') as failed,
      count(*) filter (where r.status = 'suppressed') as suppressed,
      count(*) filter (where r.status = 'bounced') as bounced,
      count(*) filter (where r.status = 'complained') as complained
    from public.campaign_recipients r
    group by r.campaign_id
  ) s;
$$;
revoke all on function public.admin_email_campaign_delivery_stats() from public, anon, authenticated;
grant execute on function public.admin_email_campaign_delivery_stats() to service_role;
