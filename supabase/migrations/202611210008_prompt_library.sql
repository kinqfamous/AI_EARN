begin;
create schema prompt_private;
revoke all on schema prompt_private from public, anon, authenticated, service_role;

create table prompt_private.categories (
  slug text primary key check (slug ~ '^[a-z][a-z0-9-]*$'),
  name text not null
);
insert into prompt_private.categories values ('business','Business'),('education','Education'),('career','Career'),('creativity','Creativity');

create table prompt_private.settings (
  singleton boolean primary key default true check (singleton),
  generate boolean not null default true,
  auto_publish boolean not null default true,
  trending_announcements boolean not null default true,
  free_limit integer not null default 2 check (free_limit between 1 and 20)
);
insert into prompt_private.settings default values;

create table prompt_private.batches (
  day date primary key,
  lease uuid not null default gen_random_uuid(),
  state text not null check (state in ('pending','running','completed','failed')),
  attempts integer not null default 0 check (attempts between 0 and 3),
  started_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  validation jsonb not null default '{}'
);

create function prompt_private.normalized(value text)
returns text language sql immutable strict set search_path=pg_catalog as $$
  select btrim(regexp_replace(lower(value),'[^[:alnum:]]+',' ','g'))
$$;

create table prompt_private.prompts (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check(slug ~ '^[a-z0-9][a-z0-9-]{1,100}$'),
  title text not null check(length(btrim(title)) between 5 and 100),
  description text not null check(length(btrim(description)) between 20 and 300),
  body text not null check(length(btrim(body)) between 40 and 2800),
  category text not null references prompt_private.categories(slug),
  keywords text not null default '' check(length(keywords)<=250),
  topic text not null check(length(topic) between 5 and 120),
  state text not null default 'pending' check(state in ('pending','published','archived','rejected')),
  featured boolean not null default false,
  indexable boolean not null default false,
  batch_day date references prompt_private.batches(day),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  published_at timestamptz,
  search_document tsvector generated always as (
    to_tsvector('simple'::regconfig,title||' '||description||' '||category||' '||keywords)
  ) stored,
  check (state <> 'published' or published_at is not null),
  check (position(prompt_private.normalized(body) in prompt_private.normalized(title||' '||description))=0)
);
-- Exact duplicates cannot pass competing generation and admin transactions.
create unique index prompt_unique_title on prompt_private.prompts(prompt_private.normalized(title));
create unique index prompt_unique_body on prompt_private.prompts(md5(prompt_private.normalized(body)));
create unique index prompt_unique_generated_topic on prompt_private.prompts(prompt_private.normalized(topic))
  where batch_day is not null and state<>'rejected';
create index prompt_search_idx on prompt_private.prompts using gin(search_document) where state='published';
create index prompt_category_idx on prompt_private.prompts(category,published_at desc,id) where state='published';
create index prompt_published_idx on prompt_private.prompts(published_at desc,id) where state='published';
create index prompt_batch_idx on prompt_private.prompts(batch_day) where batch_day is not null;

create table prompt_private.unlocks (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  prompt_id uuid not null references prompt_private.prompts(id),
  created_at timestamptz not null default clock_timestamp(),
  primary key(user_id,day,prompt_id)
);
create table prompt_private.favorites (
  user_id uuid not null references auth.users(id) on delete cascade,
  prompt_id uuid not null references prompt_private.prompts(id),
  created_at timestamptz not null default clock_timestamp(),
  primary key(user_id,prompt_id)
);
create table prompt_private.paid_readers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  first_access_at timestamptz not null default clock_timestamp()
);
create table prompt_private.launches (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  prompt_id uuid not null references prompt_private.prompts(id),
  day date not null,
  content_hash text not null,
  paid boolean not null,
  created_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz
);
create index prompt_launch_recent on prompt_private.launches(completed_at,prompt_id,user_id) where completed_at is not null;

create table prompt_private.trending (
  prompt_id uuid primary key references prompt_private.prompts(id) on delete cascade,
  users integer not null,
  uses integer not null
);

create function prompt_private.metadata(p prompt_private.prompts)
returns jsonb language sql stable set search_path=pg_catalog as $$
  select jsonb_build_object('id',p.id,'slug',p.slug,'title',p.title,'description',p.description,'category',p.category,
    'featured',p.featured,'publishedAt',p.published_at,'updatedAt',p.updated_at,'indexable',p.indexable)
$$;

create function public.prompt_library_catalog(
  p_query text default '', p_category text default null, p_slug text default null, p_offset integer default 0
) returns jsonb language sql stable security definer set search_path=pg_catalog,prompt_private as $$
  with public_rows as materialized (
    select p as item,p.id,p.published_at from prompt_private.prompts p
    where p.state='published' and (p_category is null or p.category=p_category)
      and (p_slug is null or p.slug=p_slug)
      and (nullif(btrim(left(p_query,120)), '') is null or
        p.search_document @@ plainto_tsquery('simple'::regconfig,left(p_query,120)))
    order by p.published_at desc,p.id
    limit 21 offset greatest(0,least(p_offset,10000))
  )
  select jsonb_build_object(
    'categories',(select jsonb_agg(to_jsonb(c) order by c.slug) from prompt_private.categories c),
    'items',coalesce((select jsonb_agg(prompt_private.metadata(p.item) order by p.published_at desc,p.id)
      from (select * from public_rows order by published_at desc,id limit 20) p),'[]'),
    'hasNext', (select count(*)>20 from public_rows),
    'picks',coalesce((select jsonb_agg(prompt_private.metadata(p) order by p.published_at desc,p.id)
      from prompt_private.prompts p where p.state='published' and batch_day=(
        select max(q.batch_day) from prompt_private.prompts q where q.state='published' and q.batch_day is not null)),'[]'),
    'trending',coalesce((select jsonb_agg(prompt_private.metadata(p) order by t.users desc,t.uses desc,t.prompt_id)
      from prompt_private.trending t join prompt_private.prompts p on p.id=t.prompt_id where p.state='published'),'[]'),
    'announcement',(select prompt_private.metadata(p) from prompt_private.trending t
      join prompt_private.prompts p on p.id=t.prompt_id cross join prompt_private.settings s
      where p.state='published' and s.trending_announcements order by t.users desc,t.uses desc,t.prompt_id limit 1)
  )
$$;

create function public.prompt_library_announcement()
returns jsonb language sql stable security definer set search_path=pg_catalog,prompt_private as $$
  select prompt_private.metadata(p) from prompt_private.trending t
  join prompt_private.prompts p on p.id=t.prompt_id cross join prompt_private.settings s
  where p.state='published' and s.trending_announcements
  order by t.users desc,t.uses desc,t.prompt_id limit 1
$$;

create function public.prompt_library_sitemap()
returns jsonb language sql stable security definer set search_path=pg_catalog,prompt_private as $$
  select coalesce(jsonb_agg(jsonb_build_object('slug',slug,'updatedAt',updated_at)),'[]')
  from prompt_private.prompts where state='published' and indexable
$$;

create function prompt_private.day()
returns date language sql stable set search_path=pg_catalog as $$
  select (statement_timestamp() at time zone 'UTC')::date
$$;
create function prompt_private.paid(p_user uuid)
returns boolean language sql stable set search_path=pg_catalog,public as $$
  select not public.admin_user_is_restricted(p_user) and exists(
    select 1 from public.user_subscriptions where user_id=p_user and status='active'
      and plan_id in ('starter','basic','pro','business','elite')
      and activated_at<=statement_timestamp() and expires_at>statement_timestamp()
  )
$$;
create function prompt_private.available(p_user uuid,p_prompt uuid)
returns boolean language sql stable set search_path=pg_catalog,prompt_private as $$
  select not public.admin_user_is_restricted(p_user) and (prompt_private.paid(p_user) or exists(
    select 1 from prompt_private.unlocks where user_id=p_user and day=prompt_private.day() and prompt_id=p_prompt
  ))
$$;

create function public.prompt_library_account(p_user uuid)
returns jsonb language sql stable security definer set search_path=pg_catalog,prompt_private as $$
  select jsonb_build_object('paid',prompt_private.paid(p_user),'limit',s.free_limit,'day',prompt_private.day(),
    'paidUntil',case when prompt_private.paid(p_user) then (select max(expires_at) from public.user_subscriptions
      where user_id=p_user and status='active' and plan_id in ('starter','basic','pro','business','elite')
        and activated_at<=statement_timestamp() and expires_at>statement_timestamp()) end,
    'unlocked',coalesce((select jsonb_agg(prompt_id) from prompt_private.unlocks where user_id=p_user and day=prompt_private.day()),'[]'),
    'favorites',coalesce((select jsonb_agg(prompt_private.metadata(p) order by f.created_at desc)
      from prompt_private.favorites f join prompt_private.prompts p on p.id=f.prompt_id
      where f.user_id=p_user and p.state='published'),'[]'))
  from prompt_private.settings s
$$;

create function public.prompt_library_action(p_user uuid,p_prompt uuid,p_action text,p_token uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,prompt_private as $$
declare
  item prompt_private.prompts%rowtype;
  launched prompt_private.launches%rowtype;
  day_utc date := prompt_private.day();
  paid_access boolean;
begin
  if p_user is null or public.admin_user_is_restricted(p_user) then raise exception 'ACCOUNT_RESTRICTED'; end if;
  if p_action not in ('open','preview','launch','save','remove') or p_action is null then raise exception 'INVALID_ACTION'; end if;
  perform pg_advisory_xact_lock(hashtextextended('prompt-library:'||p_user::text,0));
  select * into item from prompt_private.prompts where id=p_prompt and state='published' for share;
  if not found then raise exception 'PROMPT_NOT_AVAILABLE'; end if;
  if p_action='save' then
    insert into prompt_private.favorites(user_id,prompt_id) values(p_user,p_prompt) on conflict do nothing;
    return jsonb_build_object('saved',true);
  elsif p_action='remove' then
    delete from prompt_private.favorites where user_id=p_user and prompt_id=p_prompt;
    return jsonb_build_object('saved',false);
  end if;
  paid_access:=prompt_private.paid(p_user);
  if paid_access then
    insert into prompt_private.paid_readers(user_id) values(p_user) on conflict do nothing;
  end if;
  if p_action='preview' then
    return jsonb_build_object('content',case when prompt_private.available(p_user,p_prompt) then item.body end);
  end if;
  if not paid_access and not exists(
    select 1 from prompt_private.unlocks where user_id=p_user and day=day_utc and prompt_id=p_prompt
  ) then
    if (select count(*) from prompt_private.unlocks where user_id=p_user and day=day_utc)
      >= (select free_limit from prompt_private.settings where singleton) then raise exception 'PROMPT_LIMIT'; end if;
    insert into prompt_private.unlocks(user_id,day,prompt_id) values(p_user,day_utc,p_prompt);
  end if;
  if p_action='launch' then
    if p_token is null then raise exception 'INVALID_ACTION'; end if;
    insert into prompt_private.launches(id,user_id,prompt_id,day,content_hash,paid)
      values(p_token,p_user,p_prompt,day_utc,encode(sha256(convert_to(item.body,'UTF8')),'hex'),paid_access) on conflict(id) do nothing;
    select * into launched from prompt_private.launches where id=p_token;
    if (launched.user_id,launched.prompt_id,launched.day,launched.content_hash)
      is distinct from (p_user,p_prompt,day_utc,encode(sha256(convert_to(item.body,'UTF8')),'hex')) then raise exception 'INVALID_LAUNCH'; end if;
    return jsonb_build_object('launch',p_token);
  end if;
  return jsonb_build_object('content',item.body);
end
$$;

create function public.prompt_library_launch(p_user uuid,p_token uuid,p_content text default null)
returns jsonb language sql stable security definer set search_path=pg_catalog,prompt_private as $$
  select jsonb_build_object('content',p.body,'completed',l.completed_at is not null)
  from prompt_private.launches l join prompt_private.prompts p on p.id=l.prompt_id
  where l.id=p_token and l.user_id=p_user and l.day=prompt_private.day()
    and p.state='published' and l.content_hash=encode(sha256(convert_to(p.body,'UTF8')),'hex')
    and (p_content is null or p_content=p.body) and prompt_private.available(p_user,p.id)
$$;

create function public.prompt_library_complete(p_user uuid,p_token uuid)
returns void language sql security definer set search_path=pg_catalog,prompt_private,public as $$
  update prompt_private.launches l set completed_at=clock_timestamp()
  where l.id=p_token and l.user_id=p_user and l.completed_at is null and exists(
    select 1 from public.chat_reward_requests r where r.chat_request_id=p_token and r.user_id=p_user and r.status='completed'
  )
$$;

create function public.prompt_library_refresh_trending()
returns void language plpgsql security definer set search_path=pg_catalog,prompt_private as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('prompt-library-trending',0));
  delete from prompt_private.trending;
  insert into prompt_private.trending
  select l.prompt_id,count(distinct l.user_id)::integer,
    count(distinct (l.user_id,(l.completed_at at time zone 'UTC')::date))::integer
  from prompt_private.launches l join prompt_private.prompts p on p.id=l.prompt_id
  where l.completed_at>=statement_timestamp()-interval '7 days' and p.state='published'
    and not public.admin_user_is_restricted(l.user_id)
  group by l.prompt_id having count(distinct l.user_id)>=3
  order by 2 desc,3 desc,1 limit 12;
end
$$;

create function public.prompt_library_begin(p_day date,p_actor uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,prompt_private as $$
declare run prompt_private.batches%rowtype;
begin
  if p_day is null or p_day>prompt_private.day() or p_day<prompt_private.day()-7 then raise exception 'INVALID_BATCH_DAY'; end if;
  if p_actor is null and not (select generate from prompt_private.settings where singleton)
    then return jsonb_build_object('skipped','disabled'); end if;
  if p_actor is not null and (public.admin_user_is_restricted(p_actor) or not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin'))
    then raise exception 'SUPER_ADMIN_REQUIRED'; end if;
  if p_actor is not null and not exists(select 1 from prompt_private.batches where day=p_day and
    (state='failed' or (state='running' and started_at<clock_timestamp()-interval '2 minutes')))
    then return jsonb_build_object('skipped','no failed batch'); end if;
  insert into prompt_private.batches(day,state) values(p_day,'pending') on conflict(day) do nothing;
  update prompt_private.batches set lease=gen_random_uuid(),state='running',
    attempts=attempts+1,started_at=clock_timestamp(),completed_at=null,validation='{}'
  where day=p_day and attempts<3 and (state in ('pending','failed') or
    (state='running' and started_at<clock_timestamp()-interval '2 minutes'))
  returning * into run;
  if not found then return jsonb_build_object('skipped','already processed or retry limit reached'); end if;
  if p_actor is not null then
    insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
    values(p_actor,'super_admin','prompt_library_retry','prompt_batch',p_day::text,'Retry daily prompt generation',
      jsonb_build_object('attempt',run.attempts));
  end if;
  return jsonb_build_object('lease',run.lease,'categories',(select jsonb_agg(slug) from prompt_private.categories),
    'recent',coalesce((select jsonb_agg(to_jsonb(h)) from (
      select title,topic from prompt_private.prompts where state<>'rejected' order by created_at desc limit 120) h),'[]'));
end
$$;

create function public.prompt_library_duplicate_candidates(p_items jsonb)
returns jsonb language sql stable security definer set search_path=pg_catalog,prompt_private as $$
  select coalesce(jsonb_agg(c.title),'[]')
  from jsonb_to_recordset(p_items) c(title text,body text,topic text)
  where exists(select 1 from prompt_private.prompts p
      where prompt_private.normalized(p.title)=prompt_private.normalized(c.title))
    or exists(select 1 from prompt_private.prompts p
      where md5(prompt_private.normalized(p.body))=md5(prompt_private.normalized(c.body)))
    or exists(select 1 from prompt_private.prompts p where p.batch_day is not null and p.state<>'rejected'
      and prompt_private.normalized(p.topic)=prompt_private.normalized(c.topic))
$$;

create function public.prompt_library_finish(p_day date,p_lease uuid,p_items jsonb,p_validation jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,prompt_private as $$
declare publish boolean; completed timestamptz:=clock_timestamp(); status text;
begin
  perform 1 from prompt_private.batches where day=p_day and lease=p_lease and state='running' for update;
  if not found then raise exception 'STALE_BATCH'; end if;
  if p_items is null then
    update prompt_private.batches set state='failed',completed_at=completed,validation=p_validation where day=p_day;
    return jsonb_build_object('state','failed');
  end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)<>10 then raise exception 'BATCH_REQUIRES_TEN'; end if;
  select auto_publish into strict publish from prompt_private.settings where singleton;
  status:=case when publish then 'published' else 'pending' end;
  insert into prompt_private.prompts(slug,title,description,body,category,keywords,topic,state,batch_day,published_at)
  select x.slug,x.title,x.description,x.body,x.category,x.keywords,x.topic,status,p_day,
    case when publish then completed end
  from jsonb_to_recordset(p_items) x(slug text,title text,description text,body text,category text,keywords text,topic text);
  update prompt_private.batches set state='completed',completed_at=completed,validation=p_validation where day=p_day;
  return jsonb_build_object('state','completed','published',case when publish then 10 else 0 end);
end
$$;

create function public.prompt_library_admin(p_actor uuid,p_action text default 'read',p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,prompt_private as $$
declare
  item prompt_private.prompts%rowtype;
  settings prompt_private.settings%rowtype;
  subject text;
  next_state text;
  details jsonb;
begin
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin')
    or public.admin_user_is_restricted(p_actor) then raise exception 'SUPER_ADMIN_REQUIRED'; end if;
  if p_action='read' then
    return jsonb_build_object('settings',(select to_jsonb(s) from prompt_private.settings s),
      'categories',(select jsonb_agg(to_jsonb(c) order by c.slug) from prompt_private.categories c),
      'items',coalesce((select jsonb_agg(to_jsonb(t)) from (
        select id,slug,title,description,body,category,keywords,topic,state,featured,indexable,batch_day
        from prompt_private.prompts p
        where (p_data->>'state' is null or p.state=p_data->>'state')
          and (nullif(p_data->>'query','') is null or p.search_document @@ plainto_tsquery('simple'::regconfig,left(p_data->>'query',120)))
        order by updated_at desc,id limit 25 offset greatest(0,least(coalesce((p_data->>'offset')::int,0),10000))
      ) t),'[]'),
      'runs',coalesce((select jsonb_agg(to_jsonb(r)-'lease') from (
        select * from prompt_private.batches order by day desc limit 30) r),'[]'),
      'stats',jsonb_build_object(
        'published',(select count(*) from prompt_private.prompts where state='published'),
        'generated',(select count(*) from prompt_private.prompts where batch_day is not null),
        'publishedToday',(select count(*) from prompt_private.prompts where state='published' and
          published_at>=(prompt_private.day()::timestamp at time zone 'UTC')),
        'launches',(select count(*) from prompt_private.launches where completed_at is not null),
        'freeUsers',(select count(distinct user_id) from prompt_private.unlocks),
        'paidUsers',(select count(*) from prompt_private.paid_readers),
        'failedBatches',(select count(*) from prompt_private.batches where state='failed'),
        'trending',coalesce((select jsonb_agg(jsonb_build_object('title',p.title,'users',t.users,'uses',t.uses))
          from prompt_private.trending t join prompt_private.prompts p on p.id=t.prompt_id where p.state='published'),'[]'),
        'mostUsed',coalesce((select jsonb_agg(to_jsonb(q)) from (
          select p.title,count(*) uses from prompt_private.launches l join prompt_private.prompts p on p.id=l.prompt_id
          where l.completed_at is not null group by p.id order by uses desc limit 10) q),'[]')
      )
    );
  elsif p_action='settings' then
    update prompt_private.settings set generate=(p_data->>'generate')::boolean,
      auto_publish=(p_data->>'auto_publish')::boolean,
      trending_announcements=(p_data->>'trending_announcements')::boolean,
      free_limit=(p_data->>'free_limit')::integer where singleton returning * into settings;
    subject:='settings';
    details:=to_jsonb(settings);
  elsif p_action='write' then
    next_state:=p_data->>'state';
    if next_state is null or next_state not in ('published','pending','archived','rejected') then raise exception 'INVALID_STATE'; end if;
    if p_data->>'id' is null then
      insert into prompt_private.prompts(slug,title,description,body,category,keywords,topic,state,featured,indexable,published_at)
      values(p_data->>'slug',p_data->>'title',p_data->>'description',p_data->>'body',p_data->>'category',
        p_data->>'keywords',p_data->>'topic',next_state,(p_data->>'featured')::boolean,(p_data->>'indexable')::boolean,
        case when next_state='published' then clock_timestamp() end) returning * into item;
    else
      update prompt_private.prompts set title=p_data->>'title',description=p_data->>'description',
        body=p_data->>'body',category=p_data->>'category',keywords=p_data->>'keywords',topic=p_data->>'topic',
        state=next_state,featured=(p_data->>'featured')::boolean,indexable=(p_data->>'indexable')::boolean,
        updated_at=clock_timestamp(),
        published_at=case when next_state='published' then coalesce(published_at,clock_timestamp()) else published_at end
      where id=(p_data->>'id')::uuid returning * into item;
      if not found then raise exception 'PROMPT_NOT_AVAILABLE'; end if;
    end if;
    subject:=item.id::text;
    details:=jsonb_build_object('id',item.id,'title',item.title,'category',item.category,'state',item.state,'featured',item.featured,'indexable',item.indexable);
  elsif p_action='delete' then
    delete from prompt_private.prompts p where id=(p_data->>'id')::uuid and p.published_at is null
      and p.state in ('pending','rejected') returning * into item;
    if not found then raise exception 'ARCHIVE_INSTEAD'; end if;
    subject:=item.id::text;
    details:=jsonb_build_object('title',item.title);
  else raise exception 'INVALID_ACTION';
  end if;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
    values(p_actor,'super_admin','prompt_library_'||p_action,'prompt_library',subject,'Manage Prompt Library',details);
  return details;
end
$$;

do $$
declare t record; f record;
begin
  for t in select tablename from pg_tables where schemaname='prompt_private' loop
    execute format('alter table prompt_private.%I enable row level security',t.tablename);
  end loop;
  for f in select p.oid::regprocedure as signature,n.nspname,p.proname from pg_proc p
    join pg_namespace n on p.pronamespace=n.oid where n.nspname='prompt_private'
    or (n.nspname='public' and left(p.proname,15)='prompt_library_') loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',f.signature);
    if f.nspname='public' then
      execute format('grant execute on function %s to service_role',f.signature);
      if f.proname in ('prompt_library_catalog','prompt_library_sitemap','prompt_library_announcement') then
        execute format('grant execute on function %s to anon,authenticated',f.signature);
      end if;
    end if;
  end loop;
end
$$;
notify pgrst,'reload schema';
commit;
