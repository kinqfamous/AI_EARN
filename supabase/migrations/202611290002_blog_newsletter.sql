begin;

create schema newsletter_private;
revoke all on schema newsletter_private from public, anon, authenticated, service_role;

create table newsletter_private.subscribers (
  email text primary key check (email=lower(btrim(email)) and length(email) between 3 and 254),
  status text not null check (status in ('pending','active','unsubscribed')),
  source text not null check (source in ('home','blog','article','account_settings')),
  verification_hash text unique check (verification_hash ~ '^[0-9a-f]{64}$'),
  verification_expires_at timestamptz,
  verification_sent_at timestamptz,
  verified_at timestamptz,
  consent_at timestamptz,
  unsubscribed_at timestamptz,
  topics text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index newsletter_subscribers_status on newsletter_private.subscribers(status, updated_at desc);
create table newsletter_private.consent_events (
  id bigint generated always as identity primary key,
  email text not null,
  source text not null check (source in ('account_settings','verified_email','email_preferences','account_deleted')),
  topics text[] not null,
  recorded_at timestamptz not null default now()
);
create index newsletter_consent_events_email on newsletter_private.consent_events(email,recorded_at desc);
create table newsletter_private.email_links (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  email text not null,
  campaign_id uuid not null references public.email_campaigns(id) on delete cascade,
  unique (campaign_id,email)
);

alter table newsletter_private.subscribers enable row level security;
alter table newsletter_private.email_links enable row level security;
alter table newsletter_private.consent_events enable row level security;
revoke all on all tables in schema newsletter_private from public, anon, authenticated, service_role;

alter table public.email_outbox alter column user_id drop not null;
alter table public.campaign_recipients alter column user_id drop not null;
alter table public.email_outbox add constraint email_outbox_guest_recipient check (
  user_id is not null or template_id='newsletter_verification' or
  (campaign_id is not null and campaign_recipient_id is not null and variables->>'newsletter_delivery'='true')
);
create unique index newsletter_guest_campaign_recipient on public.campaign_recipients(campaign_id,lower(email)) where user_id is null;
alter table public.email_campaigns add column marketing_topic text check (marketing_topic in ('blog','updates','offers'));
alter table public.email_campaigns add column blog_article_id uuid references blog_private.articles(id) on delete set null;
alter table public.email_campaigns add column blog_article_slug text;
create unique index newsletter_announcement_article on public.email_campaigns(blog_article_id) where blog_article_id is not null;

insert into public.email_templates(id,category,subject,html_body,text_body,allowed_variables)
values ('newsletter_verification','transactional','Confirm your AI EARN newsletter subscription',
  '<div style="font:16px Arial,sans-serif;color:#111;background:#fff;padding:24px;border-top:6px solid #f4c430"><h1>AI EARN</h1><p>Confirm your email to subscribe to the AI EARN newsletter.</p><p><a href="{{verification_url}}" style="color:#111;background:#f4c430;padding:12px">Confirm Subscription</a></p><p>If you did not request this email, you can ignore it.</p></div>',
  'Confirm your AI EARN newsletter subscription: {{verification_url}}. If you did not request this email, you can ignore it.',
  '{verification_url}');

-- The address alone is never enough to transfer consent to a new, unverified account.
-- Explicit account opt-outs supersede older newsletter consent for the same verified address.
create function newsletter_private.effective_topics(
  p_suppressed boolean,p_opted_in boolean,p_consent_at timestamptz,p_unsubscribed_at timestamptz,
  p_subscription newsletter_private.subscribers
)
returns text[] language sql immutable set search_path='' as $$
  select case
    when p_suppressed then '{}'::text[]
    when p_unsubscribed_at is not null and p_unsubscribed_at>=coalesce(p_subscription.consent_at,'-infinity'::timestamptz)
      and not coalesce(p_opted_in,false) then '{}'::text[]
    when p_subscription.status='active' then p_subscription.topics
    when p_subscription.status='unsubscribed' and coalesce(p_subscription.unsubscribed_at,'-infinity'::timestamptz)>=coalesce(p_consent_at,'-infinity'::timestamptz) then '{}'::text[]
    when p_opted_in then array['updates','offers']
    else '{}'::text[] end
$$;

create function newsletter_private.topics(p_email text,p_user_id uuid)
returns text[] language sql stable security definer set search_path='' as $$
  with account as (
    select u.id,p.marketing_opt_in,p.consent_at,p.unsubscribed_at
    from auth.users u left join public.email_preferences p on p.user_id=u.id
    where lower(u.email)=p_email and u.email_confirmed_at is not null
      and (p_user_id is null or u.id=p_user_id)
    order by p.unsubscribed_at desc nulls last,p.marketing_opt_in desc nulls last,u.id limit 1
  )
  select case when p_user_id is not null and a.id is null then '{}'::text[]
    else newsletter_private.effective_topics(
      exists(select 1 from public.email_suppressions s where lower(s.email)=p_email),
      a.marketing_opt_in,a.consent_at,a.unsubscribed_at,n
    ) end
  from (select 1) seed left join account a on true
  left join newsletter_private.subscribers n on n.email=p_email
$$;

create function newsletter_private.hash_token(p_token text)
returns text language sql immutable strict set search_path='' as $$
  select encode(sha256(convert_to(p_token,'UTF8')),'hex')
$$;

create function newsletter_private.new_token()
returns text language sql volatile set search_path='' as $$
  select rtrim(translate(encode(decode(replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),'hex'),'base64'),'+/','-_'),'=')
$$;

create function newsletter_private.set_account(p_user uuid,p_email text,p_topics text[])
returns void language plpgsql security definer set search_path='' as $$
declare current_email text;
begin
  if p_user is null then return; end if;
  select lower(email) into current_email from auth.users where id=p_user and email_confirmed_at is not null for share;
  if current_email is distinct from p_email then raise exception 'VERIFIED_EMAIL_REQUIRED'; end if;
  perform public.set_marketing_email_preference(p_user,cardinality(p_topics)>0);
end
$$;

create function public.newsletter_account_state(p_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare address text; topics text[];
begin
  select lower(u.email) into address from auth.users u where u.id=p_user_id and u.email_confirmed_at is not null;
  if address is null then raise exception 'VERIFIED_EMAIL_REQUIRED'; end if;
  topics:=newsletter_private.topics(address,p_user_id);
  return jsonb_build_object('email',address,'topics',topics,'marketingOptIn',cardinality(topics)>0,
    'consentAt',coalesce((select n.consent_at from newsletter_private.subscribers n where n.email=address),
      (select p.consent_at from public.email_preferences p where p.user_id=p_user_id)),
    'suppressed',exists(select 1 from public.email_suppressions s where lower(s.email)=address));
end
$$;

create function public.newsletter_set_account(p_user_id uuid,p_topics text[])
returns jsonb language plpgsql security definer set search_path='' as $$
declare address text; saved_at timestamptz:=clock_timestamp();
begin
  if p_topics is null or cardinality(p_topics)>3 or
    exists(select 1 from unnest(p_topics) t where t is null or t not in ('blog','updates','offers')) then
    raise exception 'INVALID_PREFERENCES';
  end if;
  select lower(u.email) into address from auth.users u where u.id=p_user_id and u.email_confirmed_at is not null;
  if address is null then raise exception 'VERIFIED_EMAIL_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('newsletter:'||address,0));
  perform newsletter_private.set_account(p_user_id,address,p_topics);
  insert into newsletter_private.subscribers(email,status,source,verified_at,consent_at,unsubscribed_at,topics,updated_at)
  values(address,case when cardinality(p_topics)>0 then 'active' else 'unsubscribed' end,'account_settings',saved_at,
    case when cardinality(p_topics)>0 then saved_at end,case when cardinality(p_topics)=0 then saved_at end,p_topics,saved_at)
  on conflict(email) do update set status=excluded.status,verified_at=coalesce(subscribers.verified_at,excluded.verified_at),
    consent_at=coalesce(excluded.consent_at,subscribers.consent_at),unsubscribed_at=excluded.unsubscribed_at,
    verification_hash=null,verification_expires_at=null,topics=excluded.topics,updated_at=excluded.updated_at;
  insert into newsletter_private.consent_events(email,source,topics) values (address,'account_settings',p_topics);
  return public.newsletter_account_state(p_user_id);
end
$$;

create function public.newsletter_request(p_email text,p_source text,p_origin text)
returns void language plpgsql security definer set search_path='' as $$
declare address text:=lower(btrim(p_email)); token text; token_hash text; requested_at timestamptz:=clock_timestamp();
begin
  if address is null or length(address)>254 or address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    or p_source not in ('home','blog','article') or p_origin is null then raise exception 'INVALID_NEWSLETTER_REQUEST'; end if;
  perform pg_advisory_xact_lock(hashtextextended('newsletter:'||address,0));
  if 'blog'=any(newsletter_private.topics(address,null))
    or exists(select 1 from public.email_suppressions s where lower(s.email)=address)
    or exists(select 1 from newsletter_private.subscribers s where s.email=address
      and s.verification_sent_at>requested_at-interval '1 hour') then return; end if;
  token:=newsletter_private.new_token();
  token_hash:=newsletter_private.hash_token(token);
  insert into newsletter_private.subscribers(email,status,source,verification_hash,verification_expires_at,verification_sent_at,updated_at)
  values(address,'pending',p_source,token_hash,requested_at+interval '24 hours',requested_at,requested_at)
  on conflict(email) do update set status=case when subscribers.status='active' then 'active' else 'pending' end,
    source=case when subscribers.status='active' then subscribers.source else excluded.source end,verification_hash=excluded.verification_hash,
    verification_expires_at=excluded.verification_expires_at,verification_sent_at=excluded.verification_sent_at,updated_at=excluded.updated_at;
  insert into public.email_outbox(event_key,user_id,recipient_email,template_id,template_version,variables)
  select 'newsletter-verification:'||token_hash,null,address,id,version,jsonb_build_object(
    'verification_hash',token_hash,'verification_url',p_origin||'/api/newsletter/confirm#t='||token)
  from public.email_templates where id='newsletter_verification';
end
$$;

create function public.newsletter_confirm(p_token_hash text)
returns boolean language plpgsql security definer set search_path='' as $$
declare address text; account uuid; saved_at timestamptz:=clock_timestamp(); all_topics text[]:=array['blog','updates','offers'];
begin
  select email into address from newsletter_private.subscribers where verification_hash=p_token_hash;
  if address is null then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('newsletter:'||address,0));
  if exists(select 1 from public.email_suppressions s where lower(s.email)=address) then return false; end if;
  if not exists(select 1 from newsletter_private.subscribers where email=address
    and status in ('pending','active') and verification_hash=p_token_hash and verification_expires_at>saved_at) then return false; end if;
  select u.id into account from auth.users u where lower(u.email)=address and u.email_confirmed_at is not null order by u.id limit 1 for share;
  perform newsletter_private.set_account(account,address,all_topics);
  update newsletter_private.subscribers set status='active',verified_at=saved_at,consent_at=saved_at,
    unsubscribed_at=null,topics=all_topics,verification_hash=null,verification_expires_at=null,updated_at=saved_at
  where email=address and status in ('pending','active') and verification_hash=p_token_hash
    and verification_expires_at>saved_at;
  if not found then return false; end if;
  insert into newsletter_private.consent_events(email,source,topics) values(address,'verified_email',all_topics);
  return true;
end
$$;

create function public.newsletter_email_preferences(p_token_hash text,p_action text,p_topics text[] default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare address text; account uuid; current_topics text[]; saved_at timestamptz:=clock_timestamp();
begin
  select email into address from newsletter_private.email_links where token_hash=p_token_hash;
  if address is null then return null; end if;
  if p_action<>'preview' then perform pg_advisory_xact_lock(hashtextextended('newsletter:'||address,0)); end if;
  current_topics:=newsletter_private.topics(address,null);
  if p_action='preview' then return jsonb_build_object('topics',current_topics); end if;
  if p_action='unsubscribe' then p_topics:='{}';
  elsif p_action is distinct from 'save' or p_topics is null or cardinality(p_topics)>3 or
    exists(select 1 from unnest(p_topics) t where t is null or t not in ('blog','updates','offers')) then return null;
  elsif cardinality(current_topics)=0 then return jsonb_build_object('topics',current_topics); end if;
  select u.id into account from auth.users u where lower(u.email)=address and u.email_confirmed_at is not null order by u.id limit 1;
  perform newsletter_private.set_account(account,address,p_topics);
  insert into newsletter_private.subscribers(email,status,source,verified_at,consent_at,unsubscribed_at,topics,updated_at)
  values(address,case when cardinality(p_topics)>0 then 'active' else 'unsubscribed' end,
    'account_settings',saved_at,case when cardinality(p_topics)>0 then saved_at end,
    case when cardinality(p_topics)=0 then saved_at end,p_topics,saved_at)
  on conflict(email) do update set status=excluded.status,topics=excluded.topics,
    consent_at=coalesce(subscribers.consent_at,excluded.consent_at),unsubscribed_at=excluded.unsubscribed_at,
    verification_hash=null,verification_expires_at=null,updated_at=excluded.updated_at;
  if current_topics is distinct from p_topics then
    insert into newsletter_private.consent_events(email,source,topics) values(address,'email_preferences',p_topics);
  end if;
  return jsonb_build_object('topics',p_topics);
end
$$;

create function public.newsletter_delivery_allowed(p_user_id uuid,p_email text,p_campaign_id uuid,p_verification_hash text)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare address text:=lower(p_email); topic text; article_id uuid; article_slug text;
begin
  if p_verification_hash is not null then
    return p_campaign_id is null and not exists(select 1 from public.email_suppressions s where lower(s.email)=address)
      and exists(select 1 from newsletter_private.subscribers n where n.email=address and n.status in ('pending','active')
       and n.verification_hash=p_verification_hash and n.verification_expires_at>now());
  end if;
  select marketing_topic,blog_article_id,blog_article_slug into topic,article_id,article_slug
    from public.email_campaigns where id=p_campaign_id and status='queued';
  if topic is null or not (topic=any(newsletter_private.topics(address,p_user_id))) then return false; end if;
  return article_slug is null or exists(select 1 from blog_private.articles a where a.id=article_id
    and blog_private.is_public(a) and a.published->>'slug'=article_slug);
end
$$;

-- The existing worker still calls this signature for previously queued messages and tests.
create or replace function public.is_email_recipient_eligible(p_user_id uuid,p_email text,p_category text,p_test_mode boolean default false)
returns boolean language sql security definer set search_path='' as $$
  select exists(select from auth.users u where u.id=p_user_id and u.email_confirmed_at is not null
    and lower(u.email)=lower(p_email)
    and not exists(select from public.email_suppressions s where lower(s.email)=lower(p_email))
    and (p_category<>'marketing' or coalesce(p_test_mode,false) or
      'offers'=any(newsletter_private.topics(lower(p_email),p_user_id))));
$$;

create function newsletter_private.require_admin(p_actor uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin')
    or public.admin_user_is_restricted(p_actor) then raise exception 'NEWSLETTER_FORBIDDEN'; end if;
end
$$;

-- Auth is managed by Supabase. Resolve verified addresses in one set operation
-- for each bulk read, without creating an index on auth.users or scanning it per recipient.
create function newsletter_private.recipients(p_query text,p_after text,p_audience boolean)
returns table(email text, status text, source text, subscribed_at timestamptz, verified boolean, user_id uuid, topics text[])
language sql stable security definer set search_path='' as $$
  with verified_accounts as materialized (
    select lower(u.email) email,u.id,p.marketing_opt_in,p.consent_at,p.unsubscribed_at,p.consent_source
    from auth.users u left join public.email_preferences p on p.user_id=u.id
    where u.email_confirmed_at is not null and lower(u.email)>p_after
      and (p_query='' or strpos(lower(u.email),lower(p_query))>0)
  ), addresses as (
    select n.email from newsletter_private.subscribers n
      where n.email>p_after and (not p_audience or n.status='active')
        and (p_query='' or strpos(n.email,lower(p_query))>0)
    union
    select v.email from verified_accounts v
      where v.marketing_opt_in or (not p_audience and v.unsubscribed_at is not null)
  ), accounts as (
    select distinct on (v.email) v.* from verified_accounts v join addresses a using(email)
    order by v.email,v.unsubscribed_at desc nulls last,v.marketing_opt_in desc nulls last,v.id
  ), suppressions as (
    select distinct lower(email) email from public.email_suppressions
  )
  select a.email,case when s.email is not null then 'suppressed'
    when cardinality(t.topics)>0 then 'active'
    when n.status='pending' and n.verification_expires_at>now() then 'pending' else 'unsubscribed' end,
    coalesce(n.source,u.consent_source,'account_settings'),coalesce(n.consent_at,u.consent_at,n.created_at),
    n.verified_at is not null or u.id is not null,u.id,t.topics
  from addresses a left join newsletter_private.subscribers n using(email)
  left join accounts u using(email)
  left join suppressions s using(email)
  cross join lateral (select newsletter_private.effective_topics(
    s.email is not null,u.marketing_opt_in,u.consent_at,u.unsubscribed_at,n
  ) as topics) t
$$;

create function newsletter_private.audience(p_topic text)
returns table(email text,user_id uuid) language sql stable security definer set search_path='' as $$
  select r.email,r.user_id from newsletter_private.recipients('','',true) r
  where p_topic=any(r.topics)
$$;

create function public.newsletter_campaign(
  p_actor uuid,p_topic text,p_subject text,p_html text,p_text text,p_origin text,
  p_scheduled_at timestamptz default null,p_article_id uuid default null,p_confirm boolean default false
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare campaign uuid; recipient_count integer; current_status text; article blog_private.articles;
  due timestamptz:=p_scheduled_at; slug text; template text;
begin
  perform newsletter_private.require_admin(p_actor);
  if p_topic is null or p_topic not in ('blog','updates','offers')
    or length(btrim(p_subject)) not between 1 and 160 or p_subject ~ '[[:cntrl:]]' or p_subject is null
    or length(p_html) not between 1 and 32000 or p_html is null or p_text is null or p_origin is null then
    raise exception 'INVALID_CAMPAIGN';
  end if;
  if p_article_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('newsletter-article:'||p_article_id,0));
    select * into article from blog_private.articles where id=p_article_id for share;
    if not found or p_topic<>'blog' or article.state not in ('published','scheduled') or article.published is null
      or article.publication_at is null then raise exception 'ARTICLE_NOT_PUBLISHABLE'; end if;
    slug:=article.published->>'slug';
    if slug is null or p_html not like '%'||p_origin||'/blog/'||slug||'"%' then raise exception 'ARTICLE_CHANGED'; end if;
    if due is not null and due<article.publication_at then raise exception 'CAMPAIGN_BEFORE_ARTICLE'; end if;
    due:=greatest(due,article.publication_at);
    select id,status into campaign,current_status from public.email_campaigns where blog_article_id=p_article_id;
    if found then return jsonb_build_object('campaignId',campaign,'alreadyQueued',true,'status',current_status,'scheduledAt',due); end if;
  end if;
  if not p_confirm then
    select count(*) into recipient_count from newsletter_private.audience(p_topic);
    return jsonb_build_object('recipients',recipient_count,'scheduledAt',due);
  end if;
  current_status:=case when due>now() then 'scheduled' else 'queued' end;
  insert into public.email_campaigns(created_by,audience,subject,html_body,text_body,status,scheduled_at,marketing_topic,blog_article_id,blog_article_slug)
    values(p_actor,'marketing_subscribers',p_subject,p_html,p_text,current_status,due,p_topic,p_article_id,slug)
    returning id into campaign;
  template:='campaign_'||replace(campaign::text,'-','');
  insert into public.email_templates(id,category,subject,html_body,text_body,allowed_variables)
    values(template,'marketing',p_subject,p_html||'<p><a href="{{unsubscribe_url}}">Unsubscribe or manage email preferences</a></p>',
      p_text||E'\nManage preferences or unsubscribe: {{unsubscribe_url}}','{unsubscribe_url}');
  with recipients as (
    insert into public.campaign_recipients(campaign_id,user_id,email)
      select campaign,a.user_id,a.email from newsletter_private.audience(p_topic) a
      returning id,user_id,email
  ), secret_links as materialized (
    select r.*,newsletter_private.new_token() token from recipients r
  ), stored_links as (
    insert into newsletter_private.email_links(token_hash,email,campaign_id)
      select newsletter_private.hash_token(l.token),l.email,campaign from secret_links l
  )
  insert into public.email_outbox(event_key,user_id,recipient_email,template_id,template_version,variables,campaign_id,campaign_recipient_id,available_at)
    select 'campaign:'||campaign||':'||l.id,l.user_id,l.email,template,1,
      jsonb_build_object('newsletter_delivery',true,'unsubscribe_url',p_origin||'/api/newsletter/preferences?t='||l.token),
      campaign,l.id,coalesce(due,now())
    from secret_links l;
  get diagnostics recipient_count=row_count;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
    values(p_actor,'super_admin','newsletter_campaign_queued','email_campaign',campaign::text,
      'Confirmed marketing campaign',jsonb_build_object('topic',p_topic,'recipients',recipient_count));
  return jsonb_build_object('campaignId',campaign,'recipients',recipient_count,'scheduledAt',due,'status',current_status);
end
$$;

create function public.newsletter_cancel_announcement(p_actor uuid,p_article_id uuid,p_reason text)
returns boolean language plpgsql security definer set search_path='' as $$
declare campaign uuid;
begin
  perform newsletter_private.require_admin(p_actor);
  if p_reason is null or length(btrim(p_reason)) not between 8 and 250 then raise exception 'INVALID_REASON'; end if;
  update public.email_campaigns set status='cancelled',completed_at=now()
    where blog_article_id=p_article_id and status='scheduled' returning id into campaign;
  if campaign is null then return false; end if;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason)
    values(p_actor,'super_admin','newsletter_campaign_cancelled','email_campaign',campaign::text,p_reason);
  return true;
end
$$;

create function newsletter_private.directory(p_query text default '',p_after text default '')
returns table(email text, status text, source text, subscribed_at timestamptz, verified boolean, registered boolean, topics text[])
language sql stable security definer set search_path='' as $$
  select r.email,r.status,r.source,r.subscribed_at,r.verified,r.user_id is not null,r.topics
  from newsletter_private.recipients(p_query,p_after,false) r
$$;

create or replace function public.admin_email_marketing_analytics()
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('activeSubscribers',count(*) filter(where status='active'),
    'unsubscribedUsers',count(*) filter(where status='unsubscribed'),
    'newSubscribers30Days',count(*) filter(where subscribed_at>now()-interval '30 days' and verified),
    'eligibleRecipients',count(*) filter(where status='active'),
    'eligibleByTopic', jsonb_build_object('blog',count(*) filter(where 'blog'=any(topics)),
      'updates',count(*) filter(where 'updates'=any(topics)),'offers',count(*) filter(where 'offers'=any(topics))))
  from newsletter_private.directory()
$$;

create or replace function public.count_marketing_email_subscribers()
returns bigint language sql stable security definer set search_path='' as $$
  select count(*) from newsletter_private.directory() where status='active'
$$;

create function newsletter_private.account_deleted()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if old.email_confirmed_at is not null then
    update newsletter_private.subscribers set status='unsubscribed',topics='{}',unsubscribed_at=clock_timestamp(),
      verification_hash=null,verification_expires_at=null,updated_at=clock_timestamp()
      where email=lower(old.email) and status<>'unsubscribed';
    if found then
      insert into newsletter_private.consent_events(email,source,topics) values(lower(old.email),'account_deleted','{}');
    end if;
  end if;
  return old;
end
$$;
create trigger newsletter_account_deleted after delete on auth.users for each row execute function newsletter_private.account_deleted();

create function public.newsletter_admin(p_actor uuid,p_query text default '',p_status text default '',p_offset integer default 0,
  p_export boolean default false,p_email text default null,p_reason text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare rows jsonb; stats jsonb; target_email text:=lower(btrim(p_email)); export_page_size integer:=500;
begin
  perform newsletter_private.require_admin(p_actor);
  if length(p_query)>254 or p_status not in ('','active','pending','unsubscribed','suppressed')
    or p_offset<0 or p_offset>1000000 then raise exception 'INVALID_QUERY'; end if;
  if target_email is not null then
    if length(coalesce(btrim(p_reason),'')) not between 8 and 250
      or not exists(select 1 from newsletter_private.directory(target_email) d where d.email=target_email) then
      raise exception 'INVALID_SUPPRESSION'; end if;
    perform pg_advisory_xact_lock(hashtextextended('newsletter:'||target_email,0));
    insert into public.email_suppressions(email,reason,source) values(target_email,'newsletter_admin','newsletter_admin')
      on conflict(email) do nothing;
    insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,reason)
      values(p_actor,'super_admin','newsletter_recipient_suppressed','newsletter',p_reason);
    return jsonb_build_object('suppressed',true);
  end if;
  if p_export then
    select coalesce(jsonb_agg(to_jsonb(d) order by d.email),'[]'::jsonb) into rows from (
      select * from newsletter_private.directory('',p_query) where status='active'
      order by email limit export_page_size+1
    ) d;
    insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,reason,new_values)
      values(p_actor,'super_admin','newsletter_export','newsletter','Exported consenting subscribers',
        jsonb_build_object('rows',least(export_page_size,jsonb_array_length(rows))));
    return rows;
  end if;
  with directory as materialized (select * from newsletter_private.directory(p_query))
  select (select jsonb_build_object('total',count(*),'active',count(*) filter(where status='active'),
    'pending',count(*) filter(where status='pending'),'unsubscribed',count(*) filter(where status='unsubscribed'),
    'suppressed',count(*) filter(where status='suppressed'),'registered',count(*) filter(where registered),
    'guest',count(*) filter(where not registered)) from directory),
    (select coalesce(jsonb_agg(to_jsonb(d) order by d.email),'[]'::jsonb) from
      (select * from directory where p_status='' or status=p_status order by email offset p_offset limit 26) d)
  into stats,rows;
  return jsonb_build_object('subscribers',rows-25,'stats',stats,'page',p_offset/25+1,'hasMore',jsonb_array_length(rows)>25);
end
$$;

revoke all on all functions in schema newsletter_private from public,anon,authenticated,service_role;
revoke all on function public.newsletter_account_state(uuid),public.newsletter_set_account(uuid,text[]),
  public.newsletter_request(text,text,text),public.newsletter_confirm(text), public.newsletter_email_preferences(text,text,text[]),
  public.newsletter_delivery_allowed(uuid,text,uuid,text),public.newsletter_campaign(uuid,text,text,text,text,text,timestamptz,uuid,boolean),
  public.newsletter_cancel_announcement(uuid,uuid,text),public.newsletter_admin(uuid,text,text,integer,boolean,text,text)
  from public,anon,authenticated;
grant execute on function public.newsletter_account_state(uuid),public.newsletter_set_account(uuid,text[]),
  public.newsletter_request(text,text,text),public.newsletter_confirm(text),public.newsletter_email_preferences(text,text,text[]),
  public.newsletter_delivery_allowed(uuid,text,uuid,text),public.newsletter_campaign(uuid,text,text,text,text,text,timestamptz,uuid,boolean),
  public.newsletter_cancel_announcement(uuid,uuid,text),public.newsletter_admin(uuid,text,text,integer,boolean,text,text)
  to service_role;
notify pgrst,'reload schema';
commit;
