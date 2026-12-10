begin;

create table blog_private.article_views (
  id bigint generated always as identity primary key,
  article_id uuid not null references blog_private.articles(id) on delete cascade,
  visitor_hash text not null check (visitor_hash ~ '^[0-9a-f]{64}$'),
  view_day date not null default (timezone('utc', now())::date),
  created_at timestamptz not null default now(),
  unique (article_id, visitor_hash, view_day)
);
create index article_views_article on blog_private.article_views(article_id);
alter table blog_private.article_views enable row level security;
revoke all on table blog_private.article_views from public, anon, authenticated, service_role;

create or replace function blog_private.public_article(article blog_private.articles,p_body boolean)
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
    'content',case when p_body then article.published->'content' else '{"type":"doc","content":[]}'::jsonb end
  ) || case when p_body then jsonb_build_object('viewCount',
    (select count(*) from blog_private.article_views where article_id=article.id)) else '{}'::jsonb end;
end $$;

create function public.blog_public_view_count(p_article uuid)
returns bigint language sql stable security definer set search_path='' as $$
  select count(*) from blog_private.article_views v
  join blog_private.articles a on a.id=v.article_id
  where v.article_id=p_article and blog_private.is_public(a)
$$;

create function public.record_blog_view(p_article uuid, p_visitor_hash text)
returns bigint language plpgsql volatile security definer set search_path='' as $$
begin
  if p_visitor_hash is null or p_visitor_hash !~ '^[0-9a-f]{64}$' then raise exception 'BLOG_BAD_REQUEST'; end if;
  if not exists(select 1 from blog_private.articles a where a.id=p_article and blog_private.is_public(a))
    then raise exception 'BLOG_NOT_FOUND'; end if;
  insert into blog_private.article_views(article_id,visitor_hash)
  values(p_article,p_visitor_hash) on conflict(article_id,visitor_hash,view_day) do nothing;
  return public.blog_public_view_count(p_article);
end
$$;

revoke all on function public.blog_public_view_count(uuid) from public, anon, authenticated;
revoke all on function public.record_blog_view(uuid,text) from public, anon, authenticated;
grant execute on function public.blog_public_view_count(uuid) to service_role;
grant execute on function public.record_blog_view(uuid,text) to service_role;

commit;
