begin;

create table blog_private.engagement_settings (
  id boolean primary key default true check(id),
  likes_enabled boolean not null default true,
  comments_enabled boolean not null default true,
  moderation text not null default 'manual' check(moderation in ('manual','automatic'))
);
insert into blog_private.engagement_settings default values;

create table blog_private.article_likes (
  article_id uuid not null references blog_private.articles(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key(article_id,user_id)
);
create index blog_likes_user on blog_private.article_likes(user_id);

create table blog_private.comments (
  id uuid primary key default gen_random_uuid(),
  article_id uuid not null references blog_private.articles(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  parent_id uuid,
  body text not null check(char_length(body)<=2500),
  status text not null check(status in ('pending','approved','rejected','hidden','deleted')),
  official boolean not null default false,
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  unique(id,article_id),
  foreign key(parent_id,article_id) references blog_private.comments(id,article_id) on delete cascade
);
create unique index blog_comments_no_duplicates on blog_private.comments(
  article_id,user_id,coalesce(parent_id,'00000000-0000-0000-0000-000000000000'::uuid),
  md5(lower(regexp_replace(btrim(body),'[[:space:]]+',' ','g')))
) where status<>'deleted';
create index blog_comments_threads on blog_private.comments(article_id,parent_id,created_at desc,id desc) where status='approved';
create index blog_comments_author on blog_private.comments(user_id,created_at desc,id desc);
create index blog_comments_moderation on blog_private.comments(status,created_at desc,id desc);

create table blog_private.comment_reports (
  comment_id uuid not null references blog_private.comments(id) on delete cascade,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  reason text not null check(char_length(reason) between 3 and 350),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  primary key(comment_id,reporter_id)
);
create index blog_reports_reporter on blog_private.comment_reports(reporter_id);
create index blog_reports_open on blog_private.comment_reports(comment_id) where resolved_at is null;

create table blog_private.comment_restrictions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  reason text not null check(char_length(reason) between 8 and 250),
  created_at timestamptz not null default now()
);
create table blog_private.engagement_rate (
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null check(action in ('like','write','report')),
  window_start timestamptz not null,
  hits integer not null check(hits>0),
  primary key(user_id,action)
);

alter table blog_private.engagement_settings enable row level security;
alter table blog_private.article_likes enable row level security;
alter table blog_private.comments enable row level security;
alter table blog_private.comment_reports enable row level security;
alter table blog_private.comment_restrictions enable row level security;
alter table blog_private.engagement_rate enable row level security;
revoke all on table blog_private.engagement_settings,blog_private.article_likes,blog_private.comments,
  blog_private.comment_reports,blog_private.comment_restrictions,blog_private.engagement_rate
  from public,anon,authenticated,service_role;

-- Parent state is part of the public visibility rule, including for the count.
create function blog_private.public_comment(p_row blog_private.comments)
returns boolean language sql stable set search_path='' as $$
  select p_row.status='approved' and (p_row.parent_id is null or exists(
    select 1 from blog_private.comments parent where parent.id=p_row.parent_id and parent.status='approved'
  ));
$$;

create function blog_private.engagement_counts(p_article uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'likes', (select count(*) from blog_private.article_likes l where l.article_id=a.id),
    'comments', (select count(*) from blog_private.comments c where c.article_id=a.id and c.status='approved' and blog_private.public_comment(c)),
    'likesEnabled',s.likes_enabled and coalesce((a.published->>'likes')::boolean,false),
    'commentsEnabled',s.comments_enabled and coalesce((a.published->>'comments')::boolean,false)
  )
  from blog_private.articles a cross join blog_private.engagement_settings s where a.id=p_article and s.id;
$$;

create function blog_private.engagement_overview()
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'likes',(select count(*) from blog_private.article_likes l join blog_private.articles a on a.id=l.article_id where blog_private.is_public(a)),
    'comments',(select count(*) from blog_private.comments c join blog_private.articles a on a.id=c.article_id
      where c.status='approved' and blog_private.public_comment(c) and blog_private.is_public(a)),
    'pending',(select count(*) from blog_private.comments c where c.status='pending'),
    'reported',(select count(distinct comment_id) from blog_private.comment_reports where resolved_at is null)
  );
$$;

create function blog_private.public_comment_json(p_comment blog_private.comments, p_actor uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'id',p_comment.id,'parentId',p_comment.parent_id,
    'username',coalesce((select nullif(p.username,'') from public.profiles p where p.user_id=p_comment.user_id),
      case when p_comment.official then 'AI EARN' else 'Member' end),
    'body',p_comment.body,'status',p_comment.status,'official',p_comment.official,'createdAt',p_comment.created_at,
    'edited',p_comment.edited_at is not null,'own',coalesce(p_comment.user_id=p_actor,false),
    'replies',case when p_comment.parent_id is null and p_comment.status='approved'
      then (select count(*) from blog_private.comments c where c.article_id=p_comment.article_id
        and c.parent_id=p_comment.id and c.status='approved') else 0 end
  );
$$;

create function public.get_blog_engagement(p_article uuid,p_parent uuid default null,p_offset integer default 0,p_include_private boolean default false)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  output jsonb;
  direct_replies integer:=0;
  comments jsonb;
  own jsonb:='[]'::jsonb;
  excluded uuid[]:='{}'::uuid[];
begin
  if p_offset is null or p_offset not between 0 and 100000 or (p_parent is null and p_offset % 10<>0)
    then raise exception 'BLOG_BAD_REQUEST'; end if;
  if not exists(select 1 from blog_private.articles a where a.id=p_article and blog_private.is_public(a))
    then raise exception 'BLOG_NOT_FOUND'; end if;
  if p_parent is not null and not exists(select 1 from blog_private.comments c
    where c.id=p_parent and c.article_id=p_article and c.parent_id is null and c.status='approved')
    then raise exception 'BLOG_NOT_FOUND'; end if;
  select coalesce(jsonb_agg(blog_private.public_comment_json(q,actor) order by created_at desc,id desc),'[]'::jsonb),count(*)
  into comments,direct_replies
  from (select c.* from blog_private.comments c where c.article_id=p_article and c.status='approved'
    and (case when p_parent is null then c.parent_id is null else c.parent_id=p_parent end)
    order by c.created_at desc,c.id desc offset p_offset limit 11) q;
  if actor is not null and p_include_private and p_parent is null and p_offset=0 then
    select coalesce(jsonb_agg(blog_private.public_comment_json(q,actor) order by created_at desc,id desc),'[]'::jsonb)
    into own from (
      select c.* from blog_private.comments c
      where c.article_id=p_article and c.user_id=actor and c.status in ('pending','rejected','hidden')
      order by c.created_at desc,c.id desc limit 20
    ) q;
  end if;
  output:=blog_private.engagement_counts(p_article);
  return output||jsonb_build_object(
    'liked',coalesce((output->>'likesEnabled')::boolean,false) and exists(
      select 1 from blog_private.article_likes where article_id=p_article and user_id=actor),
    'commentsPage',case when direct_replies=11 then comments-10 else comments end,
    'pending',own,'hasMore',direct_replies=11
  );
end
$$;

create function blog_private.blog_rate(p_actor uuid,p_action text,p_limit integer,p_window interval)
returns void language plpgsql set search_path='' as $$
declare
  at_time timestamptz:=clock_timestamp();
  accepted integer;
begin
  insert into blog_private.engagement_rate as r(user_id,action,window_start,hits)
  values(p_actor,p_action,at_time,1)
  on conflict(user_id,action) do update
    set window_start=case when r.window_start+p_window<=at_time then at_time else r.window_start end,
      hits=case when r.window_start+p_window<=at_time then 1 else r.hits+1 end
    where r.window_start+p_window<=at_time or r.hits<p_limit
  returning hits into accepted;
  if accepted is null then raise exception 'BLOG_RATE_LIMITED'; end if;
end
$$;

create function blog_private.clean_comment(p_body text)
returns text language sql immutable set search_path='' as $$
  select btrim(regexp_replace(replace(coalesce(p_body,''),chr(13),''),'[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]',' ','g'),E' \n\t');
$$;

create function public.mutate_blog_engagement(
  p_article uuid,p_action text,p_comment uuid default null,p_body text default null,p_enabled boolean default null
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  article blog_private.articles;
  cfg blog_private.engagement_settings;
  row_comment blog_private.comments;
  body_clean text;
  next_status text;
begin
  if actor is null or not exists(select 1 from auth.users u where u.id=actor and u.email_confirmed_at is not null)
    then raise exception 'BLOG_SIGN_IN'; end if;
  if public.admin_user_is_restricted(actor) is distinct from false then raise exception 'BLOG_ACCOUNT_RESTRICTED'; end if;
  select a.* into article from blog_private.articles a where a.id=p_article for share;
  if not found or not blog_private.is_public(article) then raise exception 'BLOG_NOT_FOUND'; end if;
  select * into strict cfg from blog_private.engagement_settings where id for share;

  if p_action='like' then
    if p_enabled is null then raise exception 'BLOG_BAD_REQUEST'; end if;
    if not cfg.likes_enabled or (article.published->>'likes')::boolean is distinct from true then raise exception 'BLOG_LIKES_DISABLED'; end if;
    perform blog_private.blog_rate(actor,'like',40,interval '1 minute');
    if p_enabled then
      insert into blog_private.article_likes(article_id,user_id) values(p_article,actor) on conflict do nothing;
    else
      delete from blog_private.article_likes where article_id=p_article and user_id=actor;
    end if;
    return blog_private.engagement_counts(p_article)||jsonb_build_object('liked',p_enabled);
  end if;

  if p_action in ('post','edit') then
    if not cfg.comments_enabled or (article.published->>'comments')::boolean is distinct from true
      then raise exception 'BLOG_COMMENTS_DISABLED'; end if;
    if exists(select 1 from blog_private.comment_restrictions where user_id=actor) then raise exception 'BLOG_COMMENT_RESTRICTED'; end if;
    if octet_length(coalesce(p_body,''))>10000 then raise exception 'BLOG_INVALID_COMMENT'; end if;
    body_clean:=blog_private.clean_comment(p_body);
    if char_length(body_clean) not between 2 and 2500
      or (select count(*) from regexp_matches(body_clean,'https?://','gi'))>3
      then raise exception 'BLOG_INVALID_COMMENT'; end if;
    perform blog_private.blog_rate(actor,'write',5,interval '5 minutes');
    next_status:=case when cfg.moderation='manual' then 'pending' else 'approved' end;
    if p_action='post' then
      if p_comment is not null then
        perform 1 from blog_private.comments c where c.id=p_comment and c.article_id=p_article
          and c.parent_id is null and c.status='approved' for share;
        if not found then raise exception 'BLOG_INVALID_PARENT'; end if;
      end if;
      insert into blog_private.comments(article_id,user_id,parent_id,body,status)
        values(p_article,actor,p_comment,body_clean,next_status) returning * into row_comment;
    else
      update blog_private.comments c set body=body_clean,status=next_status,edited_at=clock_timestamp()
        where c.id=p_comment and c.article_id=p_article and c.user_id=actor and not c.official and c.status in ('approved','pending')
        returning * into row_comment;
      if not found then raise exception 'BLOG_NOT_FOUND'; end if;
    end if;
    return blog_private.engagement_counts(p_article)||jsonb_build_object('comment',blog_private.public_comment_json(row_comment,actor));
  end if;

  if p_action='delete' then
    update blog_private.comments c set body='',status='deleted' where c.id=p_comment and c.article_id=p_article
      and c.user_id=actor and c.status<>'deleted' returning * into row_comment;
    if not found then raise exception 'BLOG_NOT_FOUND'; end if;
    update blog_private.comment_reports set resolved_at=coalesce(resolved_at,clock_timestamp()) where comment_id=p_comment;
    return blog_private.engagement_counts(p_article)||jsonb_build_object('deleted',p_comment);
  end if;

  if p_action='report' then
    if octet_length(coalesce(p_body,''))>1400 then raise exception 'BLOG_INVALID_REPORT'; end if;
    body_clean:=blog_private.clean_comment(p_body);
    if char_length(body_clean) not between 3 and 350 then raise exception 'BLOG_INVALID_REPORT'; end if;
    perform 1 from blog_private.comments c where c.id=p_comment and c.article_id=p_article
      and c.user_id<>actor and blog_private.public_comment(c) for share;
    if not found then raise exception 'BLOG_NOT_FOUND'; end if;
    if not exists(select 1 from blog_private.comment_reports where comment_id=p_comment and reporter_id=actor) then
      perform blog_private.blog_rate(actor,'report',5,interval '1 hour');
      insert into blog_private.comment_reports(comment_id,reporter_id,reason)
        values(p_comment,actor,body_clean) on conflict do nothing;
    end if;
    return jsonb_build_object('reported',true);
  end if;

  raise exception 'BLOG_BAD_REQUEST';
exception when unique_violation then raise exception 'BLOG_DUPLICATE_COMMENT';
end
$$;

create function public.admin_blog_moderation(
  p_action text,p_comment uuid default null,p_article uuid default null,p_user uuid default null,
  p_status text default null,p_query text default '',p_offset integer default 0,p_input jsonb default '{}'::jsonb
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  target uuid;
  result jsonb;
  cfg blog_private.engagement_settings;
  row_comment blog_private.comments;
  prev jsonb;
  next_values jsonb;
  reason text:=btrim(coalesce(p_input->>'reason',''));
  body_clean text;
  next_status text;
begin
  if actor is null or coalesce(auth.jwt()->>'aal','')<>'aal2'
    or not exists(select 1 from public.admin_staff_roles where user_id=actor and role='super_admin')
    or public.admin_user_is_restricted(actor) is distinct from false
    then raise exception 'BLOG_ADMIN_REQUIRED'; end if;
  if p_action='overview' then return blog_private.engagement_overview(); end if;
  if p_action='read_settings' then
    select * into strict cfg from blog_private.engagement_settings where id;
    return jsonb_build_object('rows','[]'::jsonb,'hasMore',false,'settings',to_jsonb(cfg)-'id');
  end if;
  if p_action='list' then
    if p_offset is null or p_offset not between 0 and 100000 or p_offset % 20<>0
      or char_length(coalesce(p_query,''))>120
      or coalesce(p_status,'') not in ('','pending','approved','rejected','hidden','deleted','reported')
      then raise exception 'BLOG_BAD_REQUEST'; end if;
    select * into strict cfg from blog_private.engagement_settings where id;
    select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc,q.id desc),'[]'::jsonb) into result
    from (
      select c.id,c.article_id,c.user_id,c.parent_id,c.created_at,c.body,c.status,c.official,p.username,
        coalesce(a.published->>'title','Unpublished article') as article,
        exists(select 1 from blog_private.comment_restrictions r where r.user_id=c.user_id) as restricted,
        (select coalesce(jsonb_agg(r.reason order by r.created_at desc),'[]'::jsonb)
          from (select r.reason,r.created_at from blog_private.comment_reports r
            where r.comment_id=c.id and r.resolved_at is null order by created_at desc limit 20) r) as reports
      from blog_private.comments c
      join blog_private.articles a on a.id=c.article_id
      left join public.profiles p on p.user_id=c.user_id
      where (p_status is null or p_status='' or c.status=p_status or (p_status='reported' and exists(
        select 1 from blog_private.comment_reports r where r.comment_id=c.id and r.resolved_at is null)))
        and (p_article is null or c.article_id=p_article)
        and (p_user is null or c.user_id=p_user)
        and (coalesce(p_query,'')='' or strpos(lower(c.body),lower(p_query))>0 or strpos(lower(p.username),lower(p_query))>0
          or strpos(lower(a.published->>'title'),lower(p_query))>0)
      order by c.created_at desc,c.id desc offset p_offset limit 21
    ) q;
    return jsonb_build_object('rows',case when jsonb_array_length(result)=21 then result-20 else result end,
      'hasMore',jsonb_array_length(result)=21,'settings',to_jsonb(cfg)-'id');
  end if;

  if char_length(reason) not between 8 and 250 then raise exception 'BLOG_REASON_REQUIRED'; end if;
  if p_action='settings' then
    if (p_input->>'moderation') is null or p_input->>'moderation' not in ('manual','automatic')
      or jsonb_typeof(p_input->'likes_enabled') is distinct from 'boolean'
      or jsonb_typeof(p_input->'comments_enabled') is distinct from 'boolean' then raise exception 'BLOG_BAD_REQUEST'; end if;
    select to_jsonb(s)-'id' into prev from blog_private.engagement_settings s where id for update;
    update blog_private.engagement_settings set moderation=p_input->>'moderation',
      likes_enabled=(p_input->>'likes_enabled')::boolean,comments_enabled=(p_input->>'comments_enabled')::boolean
      where id returning to_jsonb(engagement_settings)-'id' into next_values;
  elsif p_action in ('restrict','unrestrict') then
    target:=p_user;
    if target is null and char_length(p_input->>'username') between 3 and 20
      and (p_input->>'username') ~ '^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$' then
      select user_id into target from public.profiles where username_normalized=lower(p_input->>'username');
    end if;
    if target is null or not exists(select 1 from auth.users where id=target)
      or exists(select 1 from public.admin_staff_roles where user_id=target and role='super_admin')
      then raise exception 'BLOG_BAD_REQUEST'; end if;
    if p_action='restrict' then
      insert into blog_private.comment_restrictions(user_id,reason) values(target,reason)
      on conflict(user_id) do update set reason=excluded.reason;
    else
      delete from blog_private.comment_restrictions where user_id=target;
    end if;
  else
    if p_action='reply' then
      -- Follow the same article, settings and comment lock order as user replies.
      perform 1 from blog_private.articles a join blog_private.comments c on a.id=c.article_id
        where c.id=p_comment and blog_private.is_public(a) for share of a;
      if not found then raise exception 'BLOG_NOT_FOUND'; end if;
      select * into strict cfg from blog_private.engagement_settings where id for share;
    end if;
    select c.* into row_comment from blog_private.comments c where c.id=p_comment for update;
    if not found or row_comment.status='deleted' then raise exception 'BLOG_NOT_FOUND'; end if;
    target:=p_comment;
    if p_action='dismiss_reports' then
      update blog_private.comment_reports set resolved_at=coalesce(resolved_at,clock_timestamp()) where comment_id=p_comment;
    elsif p_action='reply' then
      if not cfg.comments_enabled or not exists(select 1 from blog_private.articles a where id=row_comment.article_id
        and (a.published->>'comments')::boolean is true) then raise exception 'BLOG_COMMENTS_DISABLED'; end if;
      if row_comment.status<>'approved' or row_comment.parent_id is not null then raise exception 'BLOG_INVALID_PARENT'; end if;
      body_clean:=blog_private.clean_comment(p_input->>'body');
      if char_length(body_clean) not between 2 and 2500 then raise exception 'BLOG_INVALID_COMMENT'; end if;
      insert into blog_private.comments(article_id,user_id,parent_id,body,status,official)
        values(row_comment.article_id,actor,p_comment,body_clean,'approved',true) returning id into target;
    elsif p_action in ('approve','reject','hide','restore','delete') then
      if p_action in ('approve','restore') and row_comment.user_id=actor then raise exception 'BLOG_SELF_MODERATION'; end if;
      if (p_action='approve' and row_comment.status not in ('pending','rejected')) or
        (p_action='reject' and row_comment.status<>'pending') or
        (p_action='hide' and row_comment.status<>'approved') or
        (p_action='restore' and row_comment.status<>'hidden') then raise exception 'BLOG_MODERATION_CONFLICT'; end if;
      next_status:=case p_action when 'approve' then 'approved' when 'reject' then 'rejected'
        when 'hide' then 'hidden' when 'restore' then 'approved' else 'deleted' end;
      prev:=jsonb_build_object('status',row_comment.status);
      next_values:=jsonb_build_object('status',next_status);
      update blog_private.comments set status=next_status,body=case when next_status='deleted' then '' else body end
        where id=p_comment;
      if next_status='deleted' then
        update blog_private.comment_reports set resolved_at=coalesce(resolved_at,clock_timestamp()) where comment_id=p_comment;
      end if;
    else
      raise exception 'BLOG_BAD_REQUEST';
    end if;
  end if;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values)
    values(actor,'super_admin','blog_'||p_action,
      case when p_action='settings' then 'blog_settings' when p_action in ('restrict','unrestrict') then 'blog_comment_restriction' else 'blog_comment' end,
      target::text,reason,prev,next_values);
  return jsonb_build_object('ok',true);
exception when unique_violation then raise exception 'BLOG_DUPLICATE_COMMENT';
end
$$;

revoke all on function blog_private.public_comment(blog_private.comments),
  blog_private.engagement_counts(uuid),blog_private.engagement_overview(),
  blog_private.public_comment_json(blog_private.comments,uuid),blog_private.blog_rate(uuid,text,integer,interval),
  blog_private.clean_comment(text) from public,anon,authenticated,service_role;
revoke all on function public.get_blog_engagement(uuid,uuid,integer,boolean),
  public.mutate_blog_engagement(uuid,text,uuid,text,boolean),
  public.admin_blog_moderation(text,uuid,uuid,uuid,text,text,integer,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.get_blog_engagement(uuid,uuid,integer,boolean) to anon,authenticated,service_role;
grant execute on function public.mutate_blog_engagement(uuid,text,uuid,text,boolean),
  public.admin_blog_moderation(text,uuid,uuid,uuid,text,text,integer,jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
