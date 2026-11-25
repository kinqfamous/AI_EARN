begin;

-- Keep catalog reads bounded to one 15-prompt page plus one lookahead row.
-- The published_at/id order matches the partial published index and remains
-- deterministic when prompts share a publication timestamp.
create or replace function public.prompt_library_catalog(
  p_query text default '', p_category text default null, p_slug text default null, p_offset integer default 0
) returns jsonb language sql stable security definer set search_path=pg_catalog,prompt_private as $$
  with request as materialized (
    select greatest(0,p_offset-mod(greatest(p_offset,0),15)) page_offset
  ), public_rows as materialized (
    select p as item,p.id,p.published_at from prompt_private.prompts p
    where p.state='published' and (p_category is null or p.category=p_category)
      and (p_slug is null or p.slug=p_slug)
      and (nullif(btrim(left(p_query,120)), '') is null or
        p.search_document @@ plainto_tsquery('simple'::regconfig,left(p_query,120)))
    order by p.published_at desc,p.id
    limit 16 offset (select page_offset from request)
  )
  select jsonb_build_object(
    'categories',(select jsonb_agg(to_jsonb(c) order by c.slug) from prompt_private.categories c),
    'items',coalesce((select jsonb_agg(prompt_private.metadata(p.item) order by p.published_at desc,p.id)
      from (select * from public_rows order by published_at desc,id limit 15) p),'[]'),
    'page',(select page_offset/15+1 from request),
    'perPage',15,
    'hasNext',(select count(*)>15 from public_rows),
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

notify pgrst,'reload schema';
commit;
