begin;

create schema blog_private;
revoke all on schema blog_private from public, anon, authenticated, service_role;

create table blog_private.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 100),
  slug text not null unique check (length(slug) <= 96 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  description text not null default '' check (length(description) <= 400),
  archived boolean not null default false
);
create table blog_private.tags (like blog_private.categories including all);

create table blog_private.articles (
  id uuid primary key default gen_random_uuid(),
  state text not null default 'draft' check (state in ('draft','scheduled','published','archived')),
  revision integer not null default 1 check (revision > 0),
  draft jsonb not null check (jsonb_typeof(draft)='object' and octet_length(draft::text) <= 350000),
  draft_slug text not null unique,
  draft_category_id uuid references blog_private.categories(id) on delete restrict,
  published jsonb check (published is null or jsonb_typeof(published)='object'),
  published_slug text unique,
  published_category_id uuid references blog_private.categories(id) on delete restrict,
  publication_at timestamptz,
  published_updated_at timestamptz,
  updated_at timestamptz not null default now(),
  public_search tsvector generated always as (to_tsvector('simple'::regconfig,
    coalesce(published->>'title','')||' '||coalesce(published->>'excerpt','')||' '||coalesce(published->>'author',''))) stored,
  check (state not in ('published','scheduled') or
    (published is not null and publication_at is not null and published_slug is not null and published_updated_at is not null))
);
create index blog_newest_articles on blog_private.articles(publication_at desc,id) where state in ('published','scheduled');
create index blog_category_articles on blog_private.articles(published_category_id,publication_at desc,id)
  where state in ('published','scheduled');
create index blog_article_public_search on blog_private.articles using gin(public_search)
  where state in ('published','scheduled');
create index blog_articles_admin on blog_private.articles(updated_at desc,id);

create table blog_private.article_slugs (
  slug text primary key check (length(slug) <= 96 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and slug not in ('category','media')),
  article_id uuid not null references blog_private.articles(id) on delete cascade,
  public_at timestamptz
);
create index blog_article_slugs_article on blog_private.article_slugs(article_id);

create table blog_private.media (
  id uuid primary key,
  mime text not null check (mime in ('image/webp','image/jpeg','image/png')),
  width integer not null check (width between 1 and 4096),
  height integer not null check (height between 1 and 4096),
  created_at timestamptz not null default now(),
  state text not null default 'uploading' check (state in ('uploading','ready','deleting'))
);
create table blog_private.article_media (
  article_id uuid not null references blog_private.articles(id) on delete cascade,
  snapshot text not null check (snapshot in ('draft','published')),
  media_id uuid not null references blog_private.media(id) on delete restrict,
  primary key (article_id,snapshot,media_id)
);
create index blog_media_references on blog_private.article_media(media_id,snapshot,article_id);
create table blog_private.article_tags (
  article_id uuid not null references blog_private.articles(id) on delete cascade,
  snapshot text not null check (snapshot in ('draft','published')),
  tag_id uuid not null references blog_private.tags(id) on delete restrict,
  primary key (article_id,snapshot,tag_id)
);
create index blog_tag_references on blog_private.article_tags(tag_id,snapshot,article_id);

alter table blog_private.categories enable row level security;
alter table blog_private.tags enable row level security;
alter table blog_private.articles enable row level security;
alter table blog_private.article_slugs enable row level security;
alter table blog_private.media enable row level security;
alter table blog_private.article_media enable row level security;
alter table blog_private.article_tags enable row level security;
revoke all on all tables in schema blog_private from public, anon, authenticated, service_role;

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
  values ('blog-media','blog-media',false,4194304,array['image/webp','image/jpeg','image/png']);
create policy blog_media_server_only on storage.objects as restrictive for all to anon,authenticated
  using (bucket_id<>'blog-media') with check (bucket_id<>'blog-media');

insert into blog_private.categories(name,slug,description) values
  ('Artificial Intelligence','artificial-intelligence','Artificial intelligence concepts, tools and practical uses.'),
  ('Productivity','productivity','Workflows and ideas for getting useful work done.'),
  ('Business','business','Practical perspectives for entrepreneurs and businesses.'),
  ('Education','education','Educational resources and approaches to learning.'),
  ('Careers','careers','Career development and navigating the world of work.'),
  ('Guides','guides','Step-by-step guides for AI EARN and related topics.'),
  ('Product Updates','product-updates','Announcements and updates from AI EARN.'),
  ('Digital Economy','digital-economy','Ideas and developments in the digital economy.');

create function blog_private.is_public(article blog_private.articles)
returns boolean language sql stable set search_path='' as $$
  select article.state in ('published','scheduled') and article.publication_at<=now()
    and article.published is not null
$$;

create function blog_private.guard_admin(p_actor uuid)
returns void language plpgsql stable set search_path='' as $$
begin
  if p_actor is null or not exists (
    select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin'
  ) or public.admin_user_is_restricted(p_actor) then raise exception 'BLOG_FORBIDDEN'; end if;
end $$;

create function blog_private.public_article(article blog_private.articles,p_body boolean)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  counters jsonb:='{}'::jsonb;
  cover blog_private.media;
begin
  if to_regprocedure('blog_private.engagement_counts(uuid)') is not null then
    counters:=blog_private.engagement_counts(article.id);
  end if;
  select * into cover from blog_private.media where id=(article.published->>'coverId')::uuid;
  return (article.published-'content') || jsonb_build_object(
    'id',article.id,'publicationAt',article.publication_at,'updatedAt',greatest(article.publication_at,article.published_updated_at),
    'category',(select to_jsonb(c) from blog_private.categories c where c.id=article.published_category_id),
    'tags',coalesce((select jsonb_agg(to_jsonb(t) order by t.name)
      from blog_private.article_tags r join blog_private.tags t on t.id=r.tag_id
      where r.article_id=article.id and r.snapshot='published' and not t.archived),'[]'),
    'coverWidth',cover.width,'coverHeight',cover.height,
    'mediaDimensions',case when p_body then
      coalesce((select jsonb_object_agg('/blog/media/'||m.id,jsonb_build_object('width',m.width,'height',m.height))
        from blog_private.article_media r join blog_private.media m on m.id=r.media_id
        where r.article_id=article.id and r.snapshot='published'),'{}') else '{}'::jsonb end,
    'likes',coalesce((counters->>'likesEnabled')::boolean,(article.published->>'likes')::boolean),
    'comments',coalesce((counters->>'commentsEnabled')::boolean,(article.published->>'comments')::boolean),
    'likeCount',coalesce((counters->>'likes')::integer,0),'commentCount',coalesce((counters->>'comments')::integer,0),
    'content',case when p_body then article.published->'content' else '{"type":"doc","content":[]}'::jsonb end);
end $$;

create function public.blog_public_list(p_q text default '',p_category text default '',p_page integer default 1)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  listing jsonb;
  selected_category uuid;
  category_navigation jsonb;
  feature jsonb;
  matching bigint;
  search_terms tsquery;
begin
  if char_length(p_q)>100 or char_length(p_category)>96 or p_page not between 1 and 10000
    then raise exception 'BLOG_INVALID_REQUEST'; end if;
  if nullif(p_category,'') is not null then
    select id into selected_category from blog_private.categories where slug=p_category and not archived;
  end if;
  if nullif(trim(p_q),'') is not null then search_terms:=websearch_to_tsquery('simple'::regconfig,p_q); end if;

  select coalesce(jsonb_agg(to_jsonb(c)||jsonb_build_object('articleCount',eligible.count) order by c.name),'[]')
    into category_navigation from blog_private.categories c
    join (select a.published_category_id,count(*) from blog_private.articles a
      where a.state in ('published','scheduled') and a.publication_at<=now()
      group by a.published_category_id) eligible on eligible.published_category_id=c.id where not c.archived;
  select count(*) into matching from blog_private.articles a
    where a.state in ('published','scheduled') and a.publication_at<=now()
      and (p_category='' or a.published_category_id=selected_category) and (search_terms is null or a.public_search @@ search_terms);
  select coalesce(jsonb_agg(blog_private.public_article(page_articles,false) order by page_articles.publication_at desc,page_articles.id),'[]')
    into listing from (
      select a.* from blog_private.articles a where a.state in ('published','scheduled') and a.publication_at<=now()
      and (p_category='' or a.published_category_id=selected_category) and (search_terms is null or a.public_search @@ search_terms)
      order by a.publication_at desc,a.id limit 12 offset ((p_page-1)*12)
    ) page_articles;
  if p_page=1 and p_q='' and p_category='' then
    select blog_private.public_article(a,false) into feature from blog_private.articles a
      where a.state in ('published','scheduled') and a.publication_at<=now() and a.published->>'featured'='true'
      order by a.publication_at desc,a.id limit 1;
  end if;
  return jsonb_build_object('articles',listing,'total',matching,'featured',feature,'categories',category_navigation);
end $$;

create function public.blog_slug_redirect(p_slug text)
returns text language sql stable security definer set search_path='' as $$
  select a.published_slug from blog_private.article_slugs s
  join blog_private.articles a on a.id=s.article_id
  where s.slug=p_slug and s.public_at<=now() and a.published_slug<>s.slug and blog_private.is_public(a)
$$;

create function public.blog_public_article(p_slug text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare found_article blog_private.articles; more jsonb; redirect_slug text;
begin
  select * into found_article from blog_private.articles a where a.published_slug=p_slug and blog_private.is_public(a);
  if not found then
    redirect_slug:=public.blog_slug_redirect(p_slug);
    return jsonb_strip_nulls(jsonb_build_object('redirect',redirect_slug))||'{"article":null,"related":[]}'::jsonb;
  end if;
  select coalesce(jsonb_agg(blog_private.public_article(rel,false) order by rel.publication_at desc,rel.id),'[]') into more
  from (select a.* from blog_private.articles a where a.state in ('published','scheduled') and a.publication_at<=now()
    and a.id<>found_article.id order by (a.published_category_id is distinct from found_article.published_category_id),
      a.publication_at desc,a.id limit 3) rel;
  return jsonb_build_object('article',blog_private.public_article(found_article,true),'related',more);
end $$;

create function public.blog_public_manifest()
returns jsonb language sql stable security definer set search_path='' as $$
  with public_articles as (
    select published_slug,published_category_id,publication_at,published_updated_at from blog_private.articles
    where state in ('published','scheduled') and publication_at<=now()
  ), public_categories as (
    select c.slug,max(greatest(a.publication_at,a.published_updated_at)) as "updatedAt"
    from blog_private.categories c join public_articles a on a.published_category_id=c.id
    where not c.archived group by c.slug having count(*)>=2
  )
  select jsonb_build_object(
    'articles',coalesce((select jsonb_agg(jsonb_build_object('slug',published_slug,'updatedAt',greatest(publication_at,published_updated_at))
      order by publication_at desc,published_slug) from public_articles),'[]'),
    'categories',coalesce((select jsonb_agg(to_jsonb(c) order by c.slug) from public_categories c),'[]'))
$$;

create function blog_private.admin_article(article blog_private.articles,p_detail boolean)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('id',article.id,'revision',article.revision,
    'state',case when article.state='scheduled' and article.publication_at<=now() then 'published' else article.state end,
    'publicationAt',article.publication_at,'updatedAt',article.updated_at,
    'article',case when p_detail then article.draft-'wordCount'-'readingTime' else
      (article.draft-'content'-'wordCount'-'readingTime')||'{"content":{"type":"doc","content":[]}}'::jsonb end,
    'category',(select to_jsonb(c) from blog_private.categories c where c.id=article.draft_category_id))
  ||case when p_detail then jsonb_build_object('published',article.published-'wordCount'-'readingTime') else '{}'::jsonb end
$$;

create function public.blog_admin_read(p_actor uuid,p_section text,p_id uuid default null,
  p_q text default '',p_state text default '',p_page integer default 1)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb; blog_counts jsonb:='{}'::jsonb;
begin
  perform blog_private.guard_admin(p_actor);
  if p_section='article' then
    select blog_private.admin_article(a,true) into result from blog_private.articles a where a.id=p_id;
    if not found then raise exception 'BLOG_NOT_FOUND'; end if;
  elsif p_section='taxonomy' then
    select jsonb_build_object(
      'categories',coalesce((select jsonb_agg(c order by archived,name,id) from blog_private.categories c),'[]'),
      'tags',coalesce((select jsonb_agg(t order by archived,name,id) from blog_private.tags t),'[]')) into result;
  elsif p_section='overview' then
    if to_regprocedure('blog_private.engagement_overview()') is not null then
      blog_counts:=blog_private.engagement_overview();
    end if;
    select jsonb_build_object('total',count(*),'draft',count(*) filter(where state='draft'),
      'published',count(*) filter(where blog_private.is_public(a)),
      'scheduled',count(*) filter(where state='scheduled' and publication_at>now()),
      'archived',count(*) filter(where state='archived'))||blog_counts into result from blog_private.articles a;
  elsif p_section='list' then
    if char_length(p_q)>100 or p_page not between 1 and 10000 or p_state not in ('','draft','published','scheduled','archived')
      then raise exception 'BLOG_INVALID_REQUEST'; end if;
    with filtered as (
      select a.id,a.updated_at from blog_private.articles a
      where (p_state='' or p_state=case when a.state='scheduled' and a.publication_at<=now() then 'published' else a.state end)
        and (p_q='' or strpos(lower(a.draft->>'title'),lower(p_q))>0 or strpos(a.draft_slug,lower(p_q))>0)
    ), selected as (
      select * from filtered order by updated_at desc,id limit 20 offset ((p_page-1)*20)
    ) select jsonb_build_object(
      'total',(select count(*) from filtered),
      'articles',coalesce((select jsonb_agg(blog_private.admin_article(a,false) order by a.updated_at desc,a.id)
        from selected s join blog_private.articles a on a.id=s.id),'[]')) into result;
  else raise exception 'BLOG_INVALID_REQUEST';
  end if;
  return result;
end $$;

create function blog_private.sync_article_refs(p_article uuid,p_snapshot text,p_value jsonb,p_media uuid[])
returns void language plpgsql set search_path='' as $$
declare asset uuid;
begin
  delete from blog_private.article_media where article_id=p_article and snapshot=p_snapshot;
  -- Lock every referenced media row so orphan removal and snapshot saves cannot race.
  for asset in select distinct value from unnest(p_media) as assets(value) order by value loop
    perform 1 from blog_private.media where id=asset and state='ready' for key share;
    if not found then raise exception 'BLOG_INVALID_MEDIA'; end if;
    insert into blog_private.article_media values(p_article,p_snapshot,asset);
  end loop;
  delete from blog_private.article_tags where article_id=p_article and snapshot=p_snapshot;
  insert into blog_private.article_tags select p_article,p_snapshot,(value #>> '{}')::uuid
    from jsonb_array_elements(p_value->'tagIds') on conflict do nothing;
end $$;

create function public.blog_admin_article(p_actor uuid,p_action text,p_id uuid,p_revision integer,
  p_article jsonb default null,p_publication timestamptz default null,p_media uuid[] default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  previous blog_private.articles;
  saved blog_private.articles;
  category_id uuid;
  v_article_id uuid;
  candidate jsonb;
  v_slug text;
  published_at timestamptz;
  now_at timestamptz:=now();
  target_state text;
  audit_action text;
begin
  perform blog_private.guard_admin(p_actor);
  if p_action not in ('save','publish','schedule','unpublish','archive','delete','duplicate') then raise exception 'BLOG_INVALID_REQUEST'; end if;
  if p_id is not null then
    select * into previous from blog_private.articles where id=p_id for update;
    if not found then raise exception 'BLOG_NOT_FOUND'; end if;
    if p_revision is distinct from previous.revision then raise exception 'BLOG_REVISION_CONFLICT'; end if;
  elsif p_action not in ('save','publish','schedule') then raise exception 'BLOG_NOT_FOUND';
  end if;
  v_article_id:=coalesce(previous.id,gen_random_uuid());
  if p_action='delete' then
    delete from blog_private.articles where id=v_article_id;
  elsif p_action in ('unpublish','archive') then
    update blog_private.articles set state=case when p_action='unpublish' then 'draft' else 'archived' end,
      revision=revision+1,updated_at=now_at where id=v_article_id returning * into saved;
    update blog_private.article_slugs s set public_at=null
      where s.article_id=v_article_id and s.public_at>now_at;
  else
    if p_action='duplicate' then
      v_article_id:=gen_random_uuid();
      candidate:=previous.draft||jsonb_build_object('slug',rtrim(left(previous.draft_slug,81),'-')||'-copy-'||left(v_article_id::text,8),
        'title',left(previous.draft->>'title',153)||' (copy)','featured',false);
      select coalesce(array_agg(r.media_id),'{}') into p_media from blog_private.article_media r
        where r.article_id=previous.id and r.snapshot='draft';
      previous:=null;
    else candidate:=p_article;
    end if;
    v_slug:=candidate->>'slug';
    if v_slug is null or char_length(v_slug)>96 or v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or v_slug in ('category','media')
      or candidate#>>'{content,type}' is distinct from 'doc' or coalesce(cardinality(p_media),0)>250
      or jsonb_typeof(candidate->'tagIds') is distinct from 'array' then raise exception 'BLOG_INVALID_ARTICLE'; end if;
    -- Browsers and crawlers can retain the 301 from a historical alias. Making
    -- that alias canonical again would create a loop with the cached redirect.
    if v_slug is distinct from previous.published_slug and exists (
      select 1 from blog_private.article_slugs s where s.slug=v_slug
        and s.article_id=v_article_id and s.public_at<=now_at
    ) then raise exception 'BLOG_SLUG_TAKEN'; end if;
    category_id:=(candidate->>'categoryId')::uuid;
    if p_action in ('publish','schedule') then
      if coalesce(length(trim(candidate->>'title')),0)=0 or coalesce(length(trim(candidate->>'excerpt')),0)=0
        or coalesce(length(trim(candidate->>'author')),0)=0 or coalesce((candidate->>'wordCount')::integer,0)=0
        or candidate->>'coverId' is null or coalesce(length(trim(candidate->>'coverAlt')),0)=0 or category_id is null
        then raise exception 'BLOG_INCOMPLETE_ARTICLE'; end if;
      if p_action='schedule' and (p_publication is null or p_publication<=now_at) then raise exception 'BLOG_FUTURE_DATE_REQUIRED'; end if;
      if p_action='schedule' and blog_private.is_public(previous) then raise exception 'BLOG_UNPUBLISH_BEFORE_SCHEDULE'; end if;
      published_at:=case when p_action='schedule' then p_publication
        when previous.publication_at<=now_at and exists(select 1 from blog_private.article_slugs s
          where s.article_id=v_article_id and s.public_at<=now_at) then previous.publication_at
        else now_at end;
      target_state:=case when p_action='schedule' then 'scheduled' else 'published' end;
    end if;

    if previous.id is null then
      insert into blog_private.articles(id,draft,draft_slug,draft_category_id,updated_at)
        values(v_article_id,candidate,v_slug,category_id,now_at) returning * into saved;
    end if;
    insert into blog_private.article_slugs(slug,article_id,public_at) values(v_slug,v_article_id,published_at)
      on conflict on constraint article_slugs_pkey do update set
        public_at=case when target_state is null or blog_private.article_slugs.public_at<=now_at then blog_private.article_slugs.public_at
          else excluded.public_at end
      where blog_private.article_slugs.article_id=excluded.article_id;
    if not found then raise exception 'BLOG_SLUG_TAKEN'; end if;

    if previous.id is not null or target_state is not null then
      update blog_private.articles a set draft=candidate,draft_slug=v_slug,draft_category_id=category_id,
        updated_at=now_at,revision=case when previous.id is not null then a.revision+1 else a.revision end,
        state=coalesce(target_state,a.state),
        publication_at=coalesce(published_at,a.publication_at),
        published=case when target_state is not null then candidate else a.published end,
        published_slug=case when target_state is not null then v_slug else a.published_slug end,
        published_category_id=case when target_state is not null then category_id else a.published_category_id end,
        published_updated_at=case when target_state is not null then now_at else a.published_updated_at end
        where a.id=v_article_id returning * into saved;
    end if;
    delete from blog_private.article_slugs s where s.article_id=saved.id and s.slug is distinct from saved.draft_slug
      and s.slug is distinct from saved.published_slug and (s.public_at is null or s.public_at>now_at);
    perform blog_private.sync_article_refs(saved.id,'draft',candidate,p_media);
    if target_state is not null then perform blog_private.sync_article_refs(saved.id,'published',candidate,p_media); end if;
  end if;
  if p_action<>'save' or p_id is null then
    audit_action:=case when p_action='save' then 'created' else p_action end;
    insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values,previous_values)
    values(p_actor,'super_admin','blog_article_'||audit_action,'blog_article',v_article_id::text,'Blog article '||audit_action,
      jsonb_build_object('revision',saved.revision,'state',saved.state,'slug',saved.draft_slug),
      jsonb_build_object('revision',previous.revision,'state',previous.state,'slug',previous.draft_slug));
  end if;
  return case when p_action='delete' then jsonb_build_object('deleted',true) else blog_private.admin_article(saved,true) end;
exception when unique_violation then raise exception 'BLOG_SLUG_TAKEN';
  when foreign_key_violation then raise exception 'BLOG_INVALID_REFERENCE';
end $$;

create function public.blog_admin_taxonomy(p_actor uuid,p_kind text,p_action text,p_value jsonb,p_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  table_name text;
  entry jsonb;
  target uuid:=coalesce(p_id,gen_random_uuid());
  archived boolean:=coalesce((p_value->>'archived')::boolean,false);
begin
  perform blog_private.guard_admin(p_actor);
  if p_kind not in ('category','tag') or p_action not in ('save','delete') then raise exception 'BLOG_INVALID_REQUEST'; end if;
  table_name:=case when p_kind='category' then 'categories' else 'tags' end;
  if p_action='delete' then
    execute format('delete from blog_private.%I x where id=$1 returning to_jsonb(x)',table_name) into entry using target;
  elsif p_id is null then
    execute format('insert into blog_private.%I as x (id,name,slug,description,archived) values ($1,$2,$3,$4,$5) returning to_jsonb(x)',table_name)
      into entry using target,p_value->>'name',p_value->>'slug',coalesce(p_value->>'description',''),archived;
  else
    execute format('update blog_private.%I x set name=$2,slug=$3,description=$4,archived=$5 where id=$1 returning to_jsonb(x)',table_name)
      into entry using target,p_value->>'name',p_value->>'slug',coalesce(p_value->>'description',''),archived;
  end if;
  if entry is null then raise exception 'BLOG_NOT_FOUND'; end if;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
    values(p_actor,'super_admin','blog_'||p_kind||'_'||p_action,'blog_'||p_kind,target::text,'Blog '||p_kind||' '||p_action,entry);
  return entry;
exception when foreign_key_violation or restrict_violation then raise exception 'BLOG_TAXONOMY_IN_USE';
when unique_violation then raise exception 'BLOG_SLUG_TAKEN';
end $$;

create function public.blog_media_admin(p_actor uuid,p_action text,p_id uuid default null,p_mime text default null,
  p_width integer default null,p_height integer default null,p_page integer default 1,p_orphaned boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare asset blog_private.media; result jsonb;
begin
  perform blog_private.guard_admin(p_actor);
  if p_action='list' then
    if p_page not between 1 and 10000 then raise exception 'BLOG_INVALID_REQUEST'; end if;
    select coalesce(jsonb_agg(to_jsonb(m)||jsonb_build_object('referenced',
      exists (select 1 from blog_private.article_media r where r.media_id=m.id)) order by m.created_at desc),'[]')
      into result from (select * from blog_private.media m where not p_orphaned or not exists (
        select 1 from blog_private.article_media r where r.media_id=m.id
      ) order by created_at desc,id limit 75 offset ((p_page-1)*75)) m;
    return result;
  elsif p_action='reserve' then
    insert into blog_private.media(id,mime,width,height) values(p_id,p_mime,p_width,p_height) returning * into asset;
  elsif p_action='ready' then
    update blog_private.media set state='ready' where id=p_id and state='uploading' returning * into asset;
  elsif p_action='read' then
    select * into asset from blog_private.media where id=p_id and state='ready';
  elsif p_action='remove' then
    -- Coordinate with the locks taken while publishing or saving a draft.
    select * into asset from blog_private.media where id=p_id for update;
    if not found then raise exception 'BLOG_NOT_FOUND'; end if;
    if asset.state='uploading' and asset.created_at>now()-interval '10 minutes' then raise exception 'BLOG_MEDIA_UPLOAD_ACTIVE'; end if;
    if exists(select 1 from blog_private.article_media where media_id=p_id) then raise exception 'BLOG_MEDIA_IN_USE'; end if;
    update blog_private.media set state='deleting' where id=p_id returning * into asset;
  elsif p_action='removed' then
    delete from blog_private.media where id=p_id and state='deleting' returning * into asset;
    if found then
      insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason)
        values(p_actor,'super_admin','blog_media_delete','blog_media',p_id::text,'Remove unused blog media');
    end if;
  else raise exception 'BLOG_INVALID_REQUEST';
  end if;
  if asset.id is null then raise exception 'BLOG_NOT_FOUND'; end if;
  return to_jsonb(asset);
end $$;

create function public.blog_media_public(p_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select to_jsonb(m) from blog_private.media m where m.id=p_id and m.state='ready' and exists (
    select 1 from blog_private.article_media r join blog_private.articles a on a.id=r.article_id
    where r.media_id=m.id and r.snapshot='published' and blog_private.is_public(a))
$$;

revoke all on function public.blog_slug_redirect(text) from public, anon, authenticated, service_role;
grant execute on function public.blog_slug_redirect(text) to anon, authenticated, service_role;
revoke all on function public.blog_public_list(text,text,integer),public.blog_public_article(text),
  public.blog_public_manifest(),public.blog_admin_read(uuid,text,uuid,text,text,integer),
  public.blog_admin_article(uuid,text,uuid,integer,jsonb,timestamptz,uuid[]),
  public.blog_admin_taxonomy(uuid,text,text,jsonb,uuid),public.blog_media_admin(uuid,text,uuid,text,integer,integer,integer,boolean),
  public.blog_media_public(uuid) from public,anon,authenticated;
grant execute on function public.blog_public_list(text,text,integer),public.blog_public_article(text),
  public.blog_public_manifest(),public.blog_admin_read(uuid,text,uuid,text,text,integer),
  public.blog_admin_article(uuid,text,uuid,integer,jsonb,timestamptz,uuid[]),
  public.blog_admin_taxonomy(uuid,text,text,jsonb,uuid),public.blog_media_admin(uuid,text,uuid,text,integer,integer,integer,boolean),
  public.blog_media_public(uuid) to service_role;

notify pgrst,'reload schema';
commit;
