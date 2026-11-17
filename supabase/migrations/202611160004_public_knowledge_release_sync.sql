-- Explicit release metadata only. No migration parsing, model calls or financial changes.
begin;
create table public.ai_knowledge_releases (
 release_id text primary key check(release_id ~ '^[a-z0-9-]{1,100}$'),
 migration_version text not null check(migration_version ~ '^[0-9]{12,14}$'),
 features jsonb not null default '[]', roadmap jsonb,
 state text not null default 'pending' check(state in ('pending','applied','rolled_back')),
 registered_at timestamptz not null default now(), applied_at timestamptz,
 approved_by uuid, approved_at timestamptz, last_synced_at timestamptz, rolled_back_at timestamptz, rolled_back_by uuid
);
create table public.ai_knowledge_sync_sources (
 source_key text primary key, max_source_version bigint not null, entry_id uuid not null references public.ai_knowledge_entries(id),
 entry_version integer not null, last_synced_at timestamptz not null
);
create table public.ai_knowledge_sync_events (
 release_id text not null references public.ai_knowledge_releases(release_id), source_key text not null,
 previous_entry jsonb, applied_entry_version integer not null, synced_at timestamptz not null default now(),
 primary key(release_id,source_key)
);
create table public.ai_roadmap_public (
 singleton boolean primary key default true check(singleton), document jsonb not null,
 source_release text references public.ai_knowledge_releases(release_id), source_version bigint not null,
 last_synced_at timestamptz not null default now()
);
create table public.ai_roadmap_sync_history (
 release_id text primary key references public.ai_knowledge_releases(release_id), previous_snapshot jsonb,
 source_version bigint not null, synced_at timestamptz not null default now()
);
alter table public.ai_knowledge_releases enable row level security;
alter table public.ai_knowledge_sync_sources enable row level security;
alter table public.ai_knowledge_sync_events enable row level security;
alter table public.ai_roadmap_public enable row level security;
alter table public.ai_roadmap_sync_history enable row level security;
revoke all on public.ai_knowledge_releases,public.ai_knowledge_sync_sources,public.ai_knowledge_sync_events,
 public.ai_roadmap_public,public.ai_roadmap_sync_history from public,anon,authenticated,service_role;
grant select on public.ai_knowledge_releases to service_role;
-- Public reads use only the fixed RPCs below; internal source/release identifiers stay private.
alter table public.ai_knowledge_entries add column sync_source text, add column source_version bigint,
 add column sync_release text references public.ai_knowledge_releases(release_id), add column last_synced_at timestamptz,
 add column manual_override boolean not null default false, add column public_search_terms text[] not null default '{}';
alter table public.ai_knowledge_public add column search_terms text[] not null default '{}';

create function public.ai_knowledge_require_primary() returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_actor uuid:=auth.uid();
begin
 if coalesce(auth.jwt()->>'role','')<>'authenticated' or coalesce(auth.jwt()->>'aal','')<>'aal2'
 or coalesce((auth.jwt()->>'exp')::bigint,0)<=extract(epoch from now())
 or not exists(select 1 from public.admin_staff_roles where user_id=v_actor and role='super_admin')
 or not exists(select 1 from auth.users where id=v_actor and email_confirmed_at is not null)
 or public.admin_user_is_restricted(v_actor) is distinct from false then raise exception 'Primary admin MFA required' using errcode='42501'; end if;
 return v_actor;
end $$;
revoke all on function public.ai_knowledge_require_primary() from public,anon,authenticated,service_role;

create function public.ai_validate_feature_metadata(f jsonb) returns void language plpgsql immutable set search_path=pg_catalog,public as $$
begin
 if jsonb_typeof(f)<>'object' or exists(select 1 from jsonb_object_keys(f) k where k not in
 ('source_key','source_version','slug','title','category','summary','source','terms','lifecycle','public','action'))
 or jsonb_typeof(f->'title') is distinct from 'string' or jsonb_typeof(f->'summary') is distinct from 'string' or jsonb_typeof(f->'source') is distinct from 'string'
 or coalesce(f->>'source_key','') !~ '^[a-z0-9-]{1,80}$' or coalesce(f->>'slug','') !~ '^[a-z0-9-]{1,80}$'
 or coalesce(f->>'source_version','') !~ '^[1-9][0-9]{0,8}$'
 or coalesce(length(f->>'title'),0) not between 1 and 100 or coalesce(length(f->>'summary'),0) not between 1 and 700
 or coalesce(f->>'category','') not in ('about','rewards','plans','referrals','earn','tasks','community','prediction','flip','withdrawals','account','roadmap','support')
 or coalesce(length(f->>'source'),0)>300 or coalesce(f->>'source','') !~ '^/[a-z0-9/_-]*$' or f->>'source' ~ '^//'
 or coalesce(f->>'lifecycle','planned') not in ('planned','in_development','launched','deprecated','retired')
 or coalesce(f->>'action','publish') not in ('publish','archive')
 or (f ? 'public' and jsonb_typeof(f->'public')<>'boolean')
 or jsonb_typeof(coalesce(f->'terms','[]'))<>'array' then raise exception 'Invalid public feature metadata'; end if;
 if jsonb_array_length(coalesce(f->'terms','[]'))>6 or exists(select 1 from jsonb_array_elements(coalesce(f->'terms','[]')) t where jsonb_typeof(t)<>'string' or length(t#>>'{}') not between 4 and 60) then raise exception 'Invalid public search terms'; end if;
 if coalesce((f->>'public')::boolean,false) and coalesce(f->>'action','publish')='publish' and jsonb_array_length(coalesce(f->'terms','[]'))=0 then raise exception 'Public search terms required'; end if;
 if public.ai_knowledge_sensitive(f::text) then raise exception 'Unsafe public metadata'; end if;
end $$;
revoke all on function public.ai_validate_feature_metadata(jsonb) from public,anon,authenticated,service_role;

create function public.ai_validate_roadmap_metadata(d jsonb) returns void language plpgsql immutable set search_path=pg_catalog,public as $$
declare b jsonb; fact jsonb; i jsonb;
begin
 if jsonb_typeof(d)<>'object' or exists(select 1 from jsonb_object_keys(d) k where k not in ('version','article','milestones','facts'))
 or coalesce(d->>'version','') !~ '^[1-9][0-9]{0,8}$'
 or jsonb_typeof(d->'article') is distinct from 'array' or jsonb_typeof(d->'milestones') is distinct from 'array'
 or jsonb_typeof(d->'facts') is distinct from 'array' or octet_length(d::text)>80000 then raise exception 'Invalid roadmap metadata'; end if;
 if jsonb_array_length(d->'article') not between 1 and 250 or jsonb_array_length(d->'milestones')>10 or jsonb_array_length(d->'facts') not between 1 and 30 then raise exception 'Roadmap limits exceeded'; end if;
 if (select count(*) from jsonb_array_elements(d->'facts'))<>(select count(distinct item->>'key') from jsonb_array_elements(d->'facts') item) then raise exception 'Duplicate roadmap fact'; end if;
 for b in select * from jsonb_array_elements(d->'article') loop
  if exists(select 1 from jsonb_object_keys(b) k where k not in ('kind','text')) or coalesce(b->>'kind','') not in ('section','heading','paragraph','list') then raise exception 'Invalid roadmap block'; end if;
  if b->>'kind'='list' then
   if jsonb_typeof(b->'text') is distinct from 'array' then raise exception 'Invalid roadmap list'; end if;
   if jsonb_array_length(b->'text')>30 or exists(select 1 from jsonb_array_elements(b->'text') t where jsonb_typeof(t)<>'string' or length(t#>>'{}')>500) then raise exception 'Invalid roadmap list'; end if;
  elsif jsonb_typeof(b->'text') is distinct from 'string' or length(b->>'text')>2000 then raise exception 'Invalid roadmap text'; end if;
 end loop;
 for b in select * from jsonb_array_elements(d->'milestones') loop
  if exists(select 1 from jsonb_object_keys(b) k where k not in ('title','description','icon'))
   or jsonb_typeof(b->'title') is distinct from 'string' or jsonb_typeof(b->'description') is distinct from 'string'
   or coalesce(length(b->>'title'),0) not between 1 and 100 or coalesce(length(b->>'description'),0) not between 1 and 500
   or coalesce(b->>'icon','') not in ('foundation','utility','economy','community','chain') then raise exception 'Invalid roadmap milestone'; end if;
 end loop;
 for fact in select * from jsonb_array_elements(d->'facts') loop
  if exists(select 1 from jsonb_object_keys(fact) k where k not in ('key','title','status','terms','blocks'))
   or jsonb_typeof(fact->'title') is distinct from 'string'
   or coalesce(fact->>'key','') !~ '^[a-z0-9-]{1,80}$' or coalesce(length(fact->>'title'),0) not between 1 and 100
   or coalesce(fact->>'status','') not in ('planned','in_development','launched','deprecated','retired')
   or jsonb_typeof(fact->'blocks') is distinct from 'array' or jsonb_typeof(fact->'terms') is distinct from 'array' then raise exception 'Invalid roadmap fact'; end if;
  if jsonb_array_length(fact->'blocks') not between 1 and 4 or jsonb_array_length(fact->'terms') not between 1 and 6 then raise exception 'Invalid roadmap fact bounds'; end if;
  for i in select * from jsonb_array_elements(fact->'blocks') loop
   if i::text !~ '^[0-9]{1,3}$' then raise exception 'Invalid roadmap reference'; end if;
   if (i::text)::integer>=jsonb_array_length(d->'article') then raise exception 'Missing roadmap reference'; end if;
  end loop;
  if exists(select 1 from jsonb_array_elements(fact->'terms') t where jsonb_typeof(t)<>'string' or length(t#>>'{}') not between 3 and 60) then raise exception 'Invalid roadmap terms'; end if;
 end loop;
 if public.ai_knowledge_sensitive(d::text) then raise exception 'Unsafe roadmap metadata'; end if;
end $$;
revoke all on function public.ai_validate_roadmap_metadata(jsonb) from public,anon,authenticated,service_role;

-- Migration-owner only. Call registration and mark-applied at the end of the SAME transaction
-- as the feature DDL. A failed/rolled-back migration cannot leave a ready release behind.
create function public.register_ai_knowledge_release(p_release_id text,p_migration_version text,p_features jsonb default '[]',p_roadmap jsonb default null)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare f jsonb; r public.ai_knowledge_releases;
begin
 if jsonb_typeof(p_features) is distinct from 'array' then raise exception 'Invalid feature manifest'; end if;
 if jsonb_array_length(p_features)>30 or octet_length(p_features::text)>40000 then raise exception 'Manifest too large'; end if;
 for f in select * from jsonb_array_elements(p_features) loop perform public.ai_validate_feature_metadata(f); end loop;
 if (select count(*) from jsonb_array_elements(p_features))<>(select count(distinct element.value->>'source_key') from jsonb_array_elements(p_features) as element(value))
 or (select count(*) from jsonb_array_elements(p_features))<>(select count(distinct element.value->>'slug') from jsonb_array_elements(p_features) as element(value)) then raise exception 'Duplicate feature identity'; end if;
 if p_roadmap is not null then perform public.ai_validate_roadmap_metadata(p_roadmap); end if;
 -- Serialize repeats/races without exposing a general lock key or SQL execution surface.
 perform pg_advisory_xact_lock(hashtextextended('public-knowledge-release:'||p_release_id,0));
 select * into r from public.ai_knowledge_releases where release_id=p_release_id;
 if found then
  if r.migration_version<>p_migration_version or r.features<>p_features or r.roadmap is distinct from p_roadmap then raise exception 'Immutable release metadata'; end if;
  return;
 end if;
 insert into public.ai_knowledge_releases(release_id,migration_version,features,roadmap) values(p_release_id,p_migration_version,p_features,p_roadmap);
end $$;
create function public.mark_ai_knowledge_release_applied(p_release_id text) returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if not exists(select 1 from public.ai_knowledge_releases where release_id=p_release_id and state<>'rolled_back') then raise exception 'Release not staged or rolled back'; end if;
 update public.ai_knowledge_releases set state='applied',applied_at=coalesce(applied_at,now()) where release_id=p_release_id;
end $$;
revoke all on function public.register_ai_knowledge_release(text,text,jsonb,jsonb),public.mark_ai_knowledge_release_applied(text) from public,anon,authenticated,service_role;

create or replace function public.ai_knowledge_project() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if new.status='published' and (new.sync_release is null or exists(select 1 from public.ai_knowledge_releases where release_id=new.sync_release and state='applied' and approved_at is not null)) then
  if public.ai_knowledge_sensitive(new.title||' '||new.summary||' '||new.content||' '||new.keywords||' '||new.source) then raise exception 'Unsafe public content'; end if;
  insert into public.ai_knowledge_public(slug,title,category,summary,source,version,search_terms) values(new.slug,new.title,new.category,new.summary,new.source,new.version,new.public_search_terms)
  on conflict(slug) do update set title=excluded.title,category=excluded.category,summary=excluded.summary,source=excluded.source,version=excluded.version,search_terms=excluded.search_terms;
 else delete from public.ai_knowledge_public where slug=new.slug;
 end if;
 update public.ai_knowledge_revision set revision=revision+1 where singleton;
 insert into public.ai_knowledge_history(entry_id,actor,snapshot) values(new.id,new.updated_by,to_jsonb(new));
 return new;
end $$;
revoke all on function public.ai_knowledge_project() from public,anon,authenticated,service_role;

create or replace function public.admin_save_ai_knowledge(p_entry jsonb,p_confirm_public boolean,p_expected_version integer default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_actor uuid:=auth.uid(); v_old public.ai_knowledge_entries; v_row public.ai_knowledge_entries; v_id uuid;
begin
 if coalesce(auth.jwt()->>'role','')<>'authenticated' or coalesce(auth.jwt()->>'aal','')<>'aal2'
 or coalesce((auth.jwt()->>'exp')::bigint,0)<=extract(epoch from now())
 or not exists(select 1 from public.admin_staff_roles where user_id=v_actor and role='super_admin')
 or not exists(select 1 from auth.users where id=v_actor and email_confirmed_at is not null)
 or public.admin_user_is_restricted(v_actor) is distinct from false then raise exception 'Primary admin MFA required' using errcode='42501'; end if;
 if octet_length(p_entry::text)>24000 then raise exception 'Entry too large'; end if;
 if p_entry->>'status'='published' and p_confirm_public is distinct from true then raise exception 'Public suitability confirmation required'; end if;
 perform 1 from public.ai_knowledge_revision where singleton for update;
 v_id:=coalesce((p_entry->>'id')::uuid,gen_random_uuid());
 select * into v_old from public.ai_knowledge_entries where id=v_id for update;
 if found then
  if p_expected_version is distinct from v_old.version then raise exception 'Version conflict' using errcode='40001'; end if;
  if p_entry->>'slug' is distinct from v_old.slug then raise exception 'Slug cannot change'; end if;
  if p_entry->>'status'='published' and v_old.sync_release is not null and not exists(select 1 from public.ai_knowledge_releases where release_id=v_old.sync_release and state='applied' and approved_at is not null) then raise exception 'Release no longer public'; end if;
  update public.ai_knowledge_entries set title=p_entry->>'title',category=p_entry->>'category',summary=p_entry->>'summary',
   content=p_entry->>'content',keywords=coalesce(p_entry->>'keywords',''),source=p_entry->>'source',status=p_entry->>'status',
   version=version+1,updated_at=now(),updated_by=v_actor,manual_override=(sync_source is not null) where id=v_id returning * into v_row;
 else
  if p_expected_version is not null then raise exception 'Version conflict' using errcode='40001'; end if;
  insert into public.ai_knowledge_entries(id,slug,title,category,summary,content,keywords,source,status,created_by,updated_by)
  values(v_id,p_entry->>'slug',p_entry->>'title',p_entry->>'category',p_entry->>'summary',p_entry->>'content',coalesce(p_entry->>'keywords',''),p_entry->>'source',p_entry->>'status',v_actor,v_actor) returning * into v_row;
 end if;
 return to_jsonb(v_row);
end $$;
revoke all on function public.admin_save_ai_knowledge(jsonb,boolean,integer) from public,anon,authenticated,service_role;
grant execute on function public.admin_save_ai_knowledge(jsonb,boolean,integer) to authenticated;


create function public.admin_sync_ai_knowledge_release(p_release_id text,p_confirm_public boolean,p_expected_revision text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_actor uuid:=public.ai_knowledge_require_primary(); r public.ai_knowledge_releases; f jsonb;
 e public.ai_knowledge_entries; s public.ai_knowledge_sync_sources; v_revision text; v_summary text; v_status text;
 v_terms text[]; v_previous jsonb; v_roadmap public.ai_roadmap_public;
begin
 select revision::text into v_revision from public.ai_knowledge_revision where singleton for update;
 select * into r from public.ai_knowledge_releases where release_id=p_release_id for update;
 if not found or r.state<>'applied' then raise exception 'Applied release required'; end if;
 if r.last_synced_at is not null then return jsonb_build_object('state','unchanged'); end if;
 if p_confirm_public is distinct from true then raise exception 'Public availability and suitability confirmation required'; end if;
 if v_revision is distinct from p_expected_revision then raise exception 'Publication revision conflict' using errcode='40001'; end if;
 update public.ai_knowledge_releases set approved_by=v_actor,approved_at=now() where release_id=p_release_id;
 for f in select * from jsonb_array_elements(r.features) loop
  -- Omitted/false public designation remains private, even after approving the release.
  if coalesce((f->>'public')::boolean,false) is not true then continue; end if;
  perform public.ai_validate_feature_metadata(f);
  select * into s from public.ai_knowledge_sync_sources where source_key=f->>'source_key' for update;
  if found and (f->>'source_version')::bigint<=s.max_source_version then raise exception 'Stale source version'; end if;
  select * into e from public.ai_knowledge_entries where slug=f->>'slug' for update;
  v_previous:=case when found then to_jsonb(e) else null end;
  if e.id is not null and (e.sync_source is distinct from f->>'source_key' or e.manual_override
     or s.entry_id is distinct from e.id or s.entry_version is distinct from e.version) then raise exception 'Manual content conflict' using errcode='40001'; end if;
  if s.entry_id is not null and e.id is distinct from s.entry_id then raise exception 'Source slug cannot change'; end if;
  v_status:=case when coalesce(f->>'action','publish')='archive' then 'archived' else 'published' end;
  v_summary:=case when f->>'lifecycle'='retired' then 'Retired; not available. '||(f->>'title')||' has been retired. Check '||(f->>'source')||' for current public information.'
   else 'Feature status: '||replace(coalesce(f->>'lifecycle','planned'),'_',' ')||'. '||(f->>'summary') end;
  select coalesce(array_agg(t#>>'{}'),'{}'::text[]) into v_terms from jsonb_array_elements(coalesce(f->'terms','[]')) t;
  if e.id is null then
   insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status,created_by,updated_by,
    sync_source,source_version,sync_release,last_synced_at,public_search_terms)
   values(f->>'slug',f->>'title',f->>'category',v_summary,f->>'summary',f->>'source',v_status,v_actor,v_actor,
    f->>'source_key',(f->>'source_version')::bigint,p_release_id,now(),v_terms) returning * into e;
  else
   update public.ai_knowledge_entries set title=f->>'title',category=f->>'category',summary=v_summary,content=f->>'summary',
    source=f->>'source',status=v_status,version=version+1,updated_by=v_actor,updated_at=now(),
    source_version=(f->>'source_version')::bigint,sync_release=p_release_id,last_synced_at=now(),public_search_terms=v_terms
    where id=e.id returning * into e;
  end if;
  insert into public.ai_knowledge_sync_sources(source_key,max_source_version,entry_id,entry_version,last_synced_at)
   values(f->>'source_key',(f->>'source_version')::bigint,e.id,e.version,now()) on conflict(source_key) do update
   set max_source_version=excluded.max_source_version,entry_version=excluded.entry_version,last_synced_at=excluded.last_synced_at;
  insert into public.ai_knowledge_sync_events(release_id,source_key,previous_entry,applied_entry_version)
   values(p_release_id,f->>'source_key',v_previous,e.version);
 end loop;
 if r.roadmap is not null then
  perform public.ai_validate_roadmap_metadata(r.roadmap);
  select * into v_roadmap from public.ai_roadmap_public where singleton for update;
  -- History is a version high-water mark, including rolled-back releases.
  if (r.roadmap->>'version')::bigint<=greatest(coalesce(v_roadmap.source_version,0),coalesce((select max(source_version) from public.ai_roadmap_sync_history),0)) then raise exception 'Stale roadmap version'; end if;
  insert into public.ai_roadmap_sync_history(release_id,previous_snapshot,source_version)
   values(p_release_id,case when v_roadmap.singleton is not null then to_jsonb(v_roadmap) else null end,(r.roadmap->>'version')::bigint);
  insert into public.ai_roadmap_public(singleton,document,source_release,source_version) values(true,r.roadmap,p_release_id,(r.roadmap->>'version')::bigint)
   on conflict(singleton) do update set document=excluded.document,source_release=excluded.source_release,source_version=excluded.source_version,last_synced_at=now();
 end if;
 update public.ai_knowledge_releases set last_synced_at=now() where release_id=p_release_id;
 update public.ai_knowledge_revision set revision=revision+1 where singleton;
 return jsonb_build_object('state','synchronized');
end $$;
revoke all on function public.admin_sync_ai_knowledge_release(text,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_sync_ai_knowledge_release(text,boolean,text) to authenticated;

-- Use in the same transaction as a database rollback, or through the primary-MFA API
-- before disabling the release. Old source versions remain spent and cannot be replayed.
create function public.rollback_ai_knowledge_release_internal(p_release_id text) returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.ai_knowledge_releases; ev public.ai_knowledge_sync_events; e public.ai_knowledge_entries;
 old jsonb; previous_roadmap jsonb;
begin
 perform 1 from public.ai_knowledge_revision where singleton for update;
 select * into r from public.ai_knowledge_releases where release_id=p_release_id for update;
 if not found then raise exception 'Release not found'; end if;
 if r.state='rolled_back' then return; end if;
 update public.ai_knowledge_releases set state='rolled_back',rolled_back_at=now() where release_id=p_release_id;
 -- Never leave a released feature visible through the direct public projection after rollback.
 delete from public.ai_knowledge_public p using public.ai_knowledge_entries entry_row where p.slug=entry_row.slug and entry_row.sync_release=p_release_id;
 for ev in select * from public.ai_knowledge_sync_events where release_id=p_release_id loop
  select * into e from public.ai_knowledge_entries where sync_source=ev.source_key and sync_release=p_release_id for update;
  if not found then continue; end if; -- A newer release superseded it.
  if e.manual_override or e.version<>ev.applied_entry_version then continue; end if; -- Preserve manual editorial content, but hide it.
  old:=ev.previous_entry;
  if old is not null and (old->>'sync_release' is null or exists(select 1 from public.ai_knowledge_releases where release_id=old->>'sync_release' and state='applied' and approved_at is not null)) then
   update public.ai_knowledge_entries set title=old->>'title',category=old->>'category',summary=old->>'summary',content=old->>'content',
    keywords=old->>'keywords',source=old->>'source',status=old->>'status',source_version=(old->>'source_version')::bigint,
    sync_release=old->>'sync_release',public_search_terms=array(select jsonb_array_elements_text(old->'public_search_terms')),
    version=version+1,updated_at=now(),last_synced_at=now() where id=e.id returning * into e;
  else
   update public.ai_knowledge_entries set status='archived',version=version+1,updated_at=now(),last_synced_at=now() where id=e.id returning * into e;
  end if;
  update public.ai_knowledge_sync_sources set entry_version=e.version,last_synced_at=now() where source_key=ev.source_key;
 end loop;
 if exists(select 1 from public.ai_roadmap_public where source_release=p_release_id) then
  select previous_snapshot into previous_roadmap from public.ai_roadmap_sync_history where release_id=p_release_id;
  if previous_roadmap is not null and (previous_roadmap->>'source_release' is null or exists(select 1 from public.ai_knowledge_releases where release_id=previous_roadmap->>'source_release' and state='applied' and approved_at is not null)) then
   update public.ai_roadmap_public set document=previous_roadmap->'document',source_release=previous_roadmap->>'source_release',
    source_version=(previous_roadmap->>'source_version')::bigint,last_synced_at=now() where singleton;
  else delete from public.ai_roadmap_public where singleton;
  end if;
 end if;
 update public.ai_knowledge_revision set revision=revision+1 where singleton;
end $$;
revoke all on function public.rollback_ai_knowledge_release_internal(text) from public,anon,authenticated,service_role;
create function public.admin_rollback_ai_knowledge_release(p_release_id text,p_confirm_public boolean,p_expected_revision text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_actor uuid:=public.ai_knowledge_require_primary(); v_revision text;
begin
 select revision::text into v_revision from public.ai_knowledge_revision where singleton for update;
 if p_confirm_public is distinct from true then raise exception 'Rollback confirmation required'; end if;
 if p_expected_revision is distinct from v_revision then raise exception 'Publication revision conflict' using errcode='40001'; end if;
 perform public.rollback_ai_knowledge_release_internal(p_release_id);
 update public.ai_knowledge_releases set rolled_back_by=v_actor where release_id=p_release_id;
 return jsonb_build_object('state','rolled_back','actor',v_actor);
end $$;
revoke all on function public.admin_rollback_ai_knowledge_release(text,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_rollback_ai_knowledge_release(text,boolean,text) to authenticated;

-- A bounded literal alias search extends existing categories to future named features.
-- Aliases come only from approved metadata; arbitrary user text stays a bound value.
drop function public.public_ai_knowledge(text[],text);
create function public.public_ai_knowledge(p_topics text[],p_revision text default null,p_query text default '')
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_revision text; v_entries jsonb;
begin
 select revision::text into v_revision from public.ai_knowledge_revision where singleton;
 if p_revision=v_revision then return jsonb_build_object('revision',v_revision,'unchanged',true); end if;
 select coalesce(jsonb_agg(to_jsonb(k)-'matched'),'[]'::jsonb) into v_entries from (
  select slug,title,category,summary,source,version,exists(select 1 from unnest(search_terms) t where strpos(lower(left(p_query,500)),lower(t))>0) matched
   from public.ai_knowledge_public
   where category=any(p_topics[1:2]) or exists(select 1 from unnest(search_terms) t where strpos(lower(left(p_query,500)),lower(t))>0)
   order by matched desc,array_position(p_topics,category),slug limit 2
 ) k;
 return jsonb_build_object('revision',v_revision,'entries',v_entries);
end $$;
revoke all on function public.public_ai_knowledge(text[],text,text) from public,anon,authenticated,service_role;
grant execute on function public.public_ai_knowledge(text[],text,text) to anon,authenticated;

create function public.public_ai_roadmap(p_revision text default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_revision text; v_document jsonb;
begin
 select revision::text into v_revision from public.ai_knowledge_revision where singleton;
 if p_revision=v_revision then return jsonb_build_object('revision',v_revision,'unchanged',true); end if;
 select document into v_document from public.ai_roadmap_public where singleton;
 return jsonb_build_object('revision',v_revision,'document',v_document);
end $$;
revoke all on function public.public_ai_roadmap(text) from public,anon,authenticated,service_role;
grant execute on function public.public_ai_roadmap(text) to anon,authenticated;

create function public.admin_ai_knowledge_release_state(p_release_id text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_actor uuid:=public.ai_knowledge_require_primary(); v_releases jsonb; v_selected jsonb; v_revision text;
begin
 select revision::text into v_revision from public.ai_knowledge_revision where singleton;
 select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) into v_releases from (
  select release_id,migration_version,state,registered_at,applied_at,approved_at,last_synced_at,rolled_back_at,
   jsonb_array_length(features) feature_count,(roadmap is not null) has_roadmap
  from public.ai_knowledge_releases order by registered_at desc,release_id limit 30
 ) r;
 if p_release_id is not null then select to_jsonb(r) into v_selected from public.ai_knowledge_releases r where release_id=p_release_id; end if;
 return jsonb_build_object('revision',v_revision,'releases',v_releases,'selected',v_selected);
end $$;
revoke all on function public.admin_ai_knowledge_release_state(text) from public,anon,authenticated,service_role;
grant execute on function public.admin_ai_knowledge_release_state(text) to authenticated;

-- Bootstrap only the already-published roadmap verbatim. This is not approval of new features.
do $bootstrap$ declare d jsonb:='{"version": 1, "article": [{"kind": "heading", "text": "Introduction"}, {"kind": "paragraph", "text": "AI EARN is building a digital ecosystem where artificial intelligence serves as the foundation of a growing economy powered by user participation."}, {"kind": "paragraph", "text": "At the center of AI EARN is a simple concept:"}, {"kind": "paragraph", "text": "**Conversations with AI create diamonds, and diamonds connect the different activities within the ecosystem.**"}, {"kind": "paragraph", "text": "Rather than limiting AI interactions to conversations alone, AI EARN introduces a reward mechanism that allows eligible users to earn diamonds through everyday interactions with artificial intelligence."}, {"kind": "paragraph", "text": "These diamonds are digital rewards within AI EARN, designed to support an expanding range of utilities, including games, community liquidity, marketplace transactions and future ecosystem applications."}, {"kind": "paragraph", "text": "Our long-term objective is to establish an interconnected ecosystem where diamonds are earned, used, exchanged and permanently removed from supply through defined economic mechanisms."}, {"kind": "paragraph", "text": "This roadmap presents the direction of AI EARN''s first major development phase, spanning approximately 12 months."}, {"kind": "section", "text": "1. The Foundation: AI-Powered Diamond Minting"}, {"kind": "paragraph", "text": "AI conversations are the primary source of new diamond creation within AI EARN."}, {"kind": "paragraph", "text": "When users participate in eligible conversations, diamonds are minted according to the platform''s prevailing reward rules and account entitlements."}, {"kind": "paragraph", "text": "AI EARN also supports selected reward-based activities and community tasks that may introduce additional diamonds into the ecosystem."}, {"kind": "paragraph", "text": "These activities form a secondary source of diamond issuance."}, {"kind": "paragraph", "text": "The platform recognizes several legitimate sources of diamond creation:"}, {"kind": "paragraph", "text": "**AI Conversations**"}, {"kind": "paragraph", "text": "The primary mechanism through which new diamonds enter the ecosystem."}, {"kind": "paragraph", "text": "**Reward-Based Tasks**"}, {"kind": "paragraph", "text": "Selected activities that reward eligible participation through additional diamond issuance."}, {"kind": "paragraph", "text": "**Administrative Adjustments**"}, {"kind": "paragraph", "text": "Authorized and audited rewards or corrections issued for legitimate operational purposes."}, {"kind": "paragraph", "text": "Diamond minting is governed by platform rules, eligibility requirements and accounting controls."}, {"kind": "paragraph", "text": "AI EARN does not reserve a dedicated diamond minting allocation exclusively for its founding team or private investors."}, {"kind": "paragraph", "text": "Authorized administrative issuance, where necessary, remains distinguishable from ordinary user rewards and contributes to recorded supply."}, {"kind": "paragraph", "text": "This approach establishes a foundation for transparent diamond creation while allowing the ecosystem to develop additional reward opportunities over time."}, {"kind": "section", "text": "2. Diamond Utility: Beyond Conversations"}, {"kind": "paragraph", "text": "Minting is only one part of the diamond economy."}, {"kind": "paragraph", "text": "The continued development of AI EARN focuses on creating practical uses for diamonds across the ecosystem."}, {"kind": "paragraph", "text": "As additional applications are introduced, diamonds can move between participants and services without requiring new diamonds to be minted for every transaction."}, {"kind": "heading", "text": "Games and Interactive Activities"}, {"kind": "paragraph", "text": "Diamond-based games introduce additional ways for users to participate within AI EARN."}, {"kind": "paragraph", "text": "The ecosystem includes activities such as Predict Number and Diamond Flip, with opportunities to introduce further experiences over time."}, {"kind": "paragraph", "text": "These games operate under their respective participation rules, settlement procedures and financial controls."}, {"kind": "paragraph", "text": "Game outcomes redistribute existing diamonds according to the relevant mechanics."}, {"kind": "paragraph", "text": "Such transfers do not automatically constitute new diamond issuance."}, {"kind": "heading", "text": "Community Liquidity"}, {"kind": "paragraph", "text": "Diamond Flip introduces a community liquidity model in which eligible users can allocate diamonds to support game settlements."}, {"kind": "paragraph", "text": "Liquidity providers participate in the pool''s financial outcomes according to their ownership positions and the applicable rules."}, {"kind": "paragraph", "text": "Providing liquidity involves financial risk. Pool values may rise or fall, and returns are not guaranteed."}, {"kind": "paragraph", "text": "Diamonds committed to liquidity are accounted for separately from those immediately available for spending."}, {"kind": "heading", "text": "Diamond Market"}, {"kind": "paragraph", "text": "AI EARN intends to introduce a peer-to-peer Diamond Market connecting users who wish to acquire diamonds with users willing to sell them."}, {"kind": "paragraph", "text": "Participants will be able to create buy and sell orders, specify preferred prices and trade against available offers."}, {"kind": "paragraph", "text": "The intended marketplace will use Solana USDC for settlement and include mechanisms for funded orders, direct seller payouts and the withdrawal of unused liquidity."}, {"kind": "paragraph", "text": "The purpose is to facilitate voluntary exchange between ecosystem participants."}, {"kind": "paragraph", "text": "For example, users who need diamonds for available platform activities may prefer acquiring them from other participants rather than accumulating them entirely through AI conversations."}, {"kind": "paragraph", "text": "Marketplace transactions transfer existing diamonds and do not create additional supply."}, {"kind": "paragraph", "text": "The introduction of this feature will depend on the completion of its financial infrastructure, security reviews and applicable compliance requirements."}, {"kind": "heading", "text": "Community Raffles and Additional Utilities"}, {"kind": "paragraph", "text": "The roadmap also includes the exploration of community raffles and additional diamond-based experiences."}, {"kind": "paragraph", "text": "Potential raffle activities will require transparent rules, verifiable selection processes, appropriate prize funding and applicable approvals."}, {"kind": "paragraph", "text": "As the ecosystem expands, AI EARN may introduce utilities not specifically described in this roadmap."}, {"kind": "paragraph", "text": "**The objective is to provide meaningful functionality for diamonds across a growing collection of interconnected ecosystem activities.**"}, {"kind": "section", "text": "3. Diamond Supply, Distribution and Transparency"}, {"kind": "paragraph", "text": "Transparency is a central part of the AI EARN diamond economy."}, {"kind": "paragraph", "text": "The platform maintains records of diamond creation, transfers, reservations and permanent burns."}, {"kind": "paragraph", "text": "AI EARN intends to make key supply statistics publicly accessible through this roadmap."}, {"kind": "paragraph", "text": "The live supply dashboard will distinguish between outstanding diamonds, immediately available diamonds and diamonds committed to ecosystem activities."}, {"kind": "heading", "text": "Supply Definitions"}, {"kind": "paragraph", "text": "**Total Supply**"}, {"kind": "paragraph", "text": "The total quantity of diamonds minted since inception, including diamonds permanently burned."}, {"kind": "paragraph", "text": "**Circulating Supply**"}, {"kind": "paragraph", "text": "The portion of total supply that is currently available for immediate use or transfer within the ecosystem."}, {"kind": "paragraph", "text": "**Total Burned**"}, {"kind": "paragraph", "text": "The cumulative quantity of diamonds permanently removed through completed burn operations."}, {"kind": "paragraph", "text": "**Staked / Locked**"}, {"kind": "paragraph", "text": "Diamonds committed to liquidity, accepted wagers, pending withdrawals and other qualifying financial reservations that make them unavailable for immediate spending."}, {"kind": "heading", "text": "Supply Accounting"}, {"kind": "paragraph", "text": "Total Supply = Lifetime Minted."}, {"kind": "paragraph", "text": "Circulating Supply = Total Supply − Total Burned − Staked / Locked."}, {"kind": "paragraph", "text": "Diamonds must never be double-counted across locked categories."}, {"kind": "paragraph", "text": "Staked and reserved diamonds remain part of total supply but are excluded from circulating supply until they become available again."}, {"kind": "paragraph", "text": "The public statistics must reflect recorded financial data rather than predetermined figures."}, {"kind": "heading", "text": "Distribution Principles"}, {"kind": "paragraph", "text": "AI EARN''s diamond economy is primarily based on user participation."}, {"kind": "paragraph", "text": "There is no reserved diamond minting allocation dedicated exclusively to the team or investors."}, {"kind": "paragraph", "text": "Authorized administrative adjustments may occur for verified reward corrections, compensation or other legitimate operational purposes."}, {"kind": "paragraph", "text": "Such adjustments remain subject to appropriate authorization and audit records."}, {"kind": "paragraph", "text": "The ecosystem''s transparency framework will continue developing alongside its financial infrastructure."}, {"kind": "section", "text": "4. Buyback & Burn"}, {"kind": "paragraph", "text": "AI EARN''s existing diamond redemption mechanism forms the foundation of its **Buyback & Burn** model."}, {"kind": "paragraph", "text": "Eligible users may request to exchange diamonds for Solana USDC under the platform''s prevailing redemption conditions."}, {"kind": "paragraph", "text": "When redemption is successfully processed and its corresponding USDC payment is verified, the redeemed diamonds are permanently removed from supply."}, {"kind": "paragraph", "text": "Diamonds reserved for pending withdrawals are not considered burned until the required settlement and verification procedures are completed."}, {"kind": "paragraph", "text": "This distinction supports accurate accounting for outstanding financial obligations and completed burns."}, {"kind": "heading", "text": "Ecosystem Transaction Burns"}, {"kind": "paragraph", "text": "Separate from redemption, selected ecosystem activities may include fees that are permanently burned according to their applicable rules."}, {"kind": "paragraph", "text": "These mechanisms may include game-related and other authorized transaction burns."}, {"kind": "paragraph", "text": "All qualifying burns contribute to the recorded burned supply."}, {"kind": "heading", "text": "Supply Management"}, {"kind": "paragraph", "text": "Buyback & Burn removes diamonds redeemed through the platform''s USDC payment process."}, {"kind": "paragraph", "text": "Transaction burns remove diamonds collected through designated ecosystem operations."}, {"kind": "paragraph", "text": "Both mechanisms reduce outstanding supply once the burn is finalized."}, {"kind": "paragraph", "text": "Neither mechanism guarantees a particular market price, investment return or future appreciation."}, {"kind": "paragraph", "text": "The operation of the redemption system remains subject to prevailing rules, treasury resources and financial sustainability requirements."}, {"kind": "section", "text": "5. Future Diamond Halving"}, {"kind": "paragraph", "text": "As AI EARN develops, the ecosystem intends to introduce a diamond halving mechanism."}, {"kind": "paragraph", "text": "Halving is a planned supply-management measure intended to progressively moderate new diamond issuance."}, {"kind": "paragraph", "text": "Its purpose is to support a sustainable relationship between ecosystem participation, reward issuance, treasury resources and the development of diamond utility."}, {"kind": "paragraph", "text": "The specific schedule, reduction rates, qualifying issuance categories and triggering conditions have not yet been finalized."}, {"kind": "paragraph", "text": "Future decisions may consider ecosystem growth, total issuance, operational sustainability and available treasury resources."}, {"kind": "paragraph", "text": "AI EARN will communicate the applicable rules before a halving takes effect."}, {"kind": "paragraph", "text": "Existing diamond balances will not be automatically reduced merely because new issuance rates change."}, {"kind": "paragraph", "text": "Halving concerns future issuance rather than the removal of previously created diamonds."}, {"kind": "paragraph", "text": "The mechanism forms part of AI EARN''s longer-term approach to supply management."}, {"kind": "section", "text": "6. Phase 1 Development Roadmap"}, {"kind": "paragraph", "text": "Phase 1 outlines approximately 12 months of intended ecosystem development."}, {"kind": "paragraph", "text": "The stages describe development priorities and the broader direction of the platform."}, {"kind": "paragraph", "text": "They do not establish guaranteed delivery dates for individual features."}, {"kind": "heading", "text": "Stage 01 — Ecosystem Foundation"}, {"kind": "paragraph", "text": "**Establishing the AI-powered diamond economy**"}, {"kind": "paragraph", "text": "Key initiatives:"}, {"kind": "list", "text": ["- AI-powered Chat-to-Earn.", "- Diamond minting and wallet accounting.", "- Authentication and account management.", "- Subscription-based reward entitlements.", "- Referral participation.", "- Solana USDC redemption.", "- Supply and burn statistics.", "- Leaderboards and transparency."]}, {"kind": "heading", "text": "Stage 02 — Diamond Utility and Community Participation"}, {"kind": "paragraph", "text": "**Expanding the ways diamonds can be used**"}, {"kind": "paragraph", "text": "Key initiatives:"}, {"kind": "list", "text": ["- Earn More expansion.", "- Community reward tasks.", "- Predict Number.", "- Diamond Flip.", "- Community-provided liquidity.", "- Liquidity management.", "- Transparent game settlement.", "- Financial security improvements."]}, {"kind": "heading", "text": "Stage 03 — Diamond Economy and Marketplace Expansion"}, {"kind": "paragraph", "text": "**Developing exchange and supply-management infrastructure**"}, {"kind": "paragraph", "text": "Key initiatives:"}, {"kind": "list", "text": ["- Peer-to-peer Diamond Market.", "- User-created buy and sell orders.", "- Solana USDC-backed trading.", "- Direct USDC settlement.", "- Unused market liquidity withdrawal.", "- Enhanced supply transparency.", "- Continued Buyback & Burn development.", "- Future diamond halving."]}, {"kind": "heading", "text": "Stage 04 — Community Experiences and NFT Development"}, {"kind": "paragraph", "text": "**Expanding digital participation and community identity**"}, {"kind": "paragraph", "text": "Key initiatives:"}, {"kind": "list", "text": ["- AI EARN Community NFT.", "- Community raffles, subject to applicable approvals.", "- Additional diamond utilities.", "- Community initiatives.", "- Partnerships.", "- Ecosystem participation opportunities."]}, {"kind": "paragraph", "text": "NFT supply, utility and participation conditions will be announced when finalized."}, {"kind": "heading", "text": "Stage 05 — On-Chain Ecosystem Expansion"}, {"kind": "paragraph", "text": "**Introducing the next phase of AI EARN''s digital economy**"}, {"kind": "paragraph", "text": "The intended concluding milestone of Phase 1 is the development and introduction of a native on-chain AI EARN token."}, {"kind": "paragraph", "text": "This represents a proposed expansion beyond the existing internal diamond accounting system."}, {"kind": "paragraph", "text": "The token''s technical architecture, utility and supply structure will be defined in subsequent documentation."}, {"kind": "paragraph", "text": "Its introduction will depend on technical readiness, security, economic design and applicable regulatory considerations."}, {"kind": "paragraph", "text": "No particular launch date is guaranteed."}, {"kind": "section", "text": "7. A Roadmap Designed to Evolve"}, {"kind": "paragraph", "text": "The AI EARN roadmap provides a structured view of ecosystem development."}, {"kind": "paragraph", "text": "It is not a fixed or strictly linear development schedule."}, {"kind": "paragraph", "text": "Features may be developed, tested, introduced, expanded or rescheduled according to technical readiness, financial sustainability, community needs and operational priorities."}, {"kind": "paragraph", "text": "**Development may not follow the exact order in which milestones are illustrated.**"}, {"kind": "paragraph", "text": "Some initiatives may progress simultaneously."}, {"kind": "paragraph", "text": "Others may require additional research, infrastructure or security verification."}, {"kind": "paragraph", "text": "AI EARN may also introduce new utilities, partnerships and community initiatives that are not currently listed."}, {"kind": "paragraph", "text": "The appearance of a feature in a roadmap stage does not guarantee availability within a specific period."}, {"kind": "paragraph", "text": "Confirmed releases and significant changes will be communicated through official platform announcements."}, {"kind": "section", "text": "8. Transparency and Long-Term Sustainability"}, {"kind": "paragraph", "text": "The continued development of AI EARN depends on balancing ecosystem participation with responsible financial operations."}, {"kind": "paragraph", "text": "Eligible conversations and selected tasks create new diamond supply."}, {"kind": "paragraph", "text": "Games, community liquidity, marketplace activities and other utilities allow existing diamonds to circulate within the ecosystem."}, {"kind": "paragraph", "text": "Buyback & Burn and designated transaction burns permanently remove diamonds."}, {"kind": "paragraph", "text": "Future halving policies may moderate new issuance."}, {"kind": "paragraph", "text": "These mechanisms work toward a sustainable ecosystem but do not guarantee appreciation in diamond value or financial returns."}, {"kind": "paragraph", "text": "AI EARN will continue developing auditability, financial controls, user protections and supply reporting as functionality expands."}, {"kind": "paragraph", "text": "Certain activities, including chance-based games, custodial USDC transactions and on-chain assets, may require additional operational safeguards and applicable regulatory approvals."}, {"kind": "section", "text": "9. Looking Ahead"}, {"kind": "paragraph", "text": "AI EARN began with a straightforward idea: allowing people to earn diamonds through conversations with artificial intelligence."}, {"kind": "paragraph", "text": "That principle remains the foundation of the ecosystem."}, {"kind": "paragraph", "text": "The next stage is expanding what diamonds can do."}, {"kind": "paragraph", "text": "Through interactive activities, community liquidity, peer-to-peer exchange, digital community initiatives and future on-chain infrastructure, AI EARN intends to connect its existing reward mechanism to a broader range of utilities."}, {"kind": "paragraph", "text": "The roadmap establishes that direction while allowing development priorities to evolve responsibly."}, {"kind": "paragraph", "text": "**AI conversations remain the foundation. Diamonds connect the ecosystem. Utility drives its continued development.**"}, {"kind": "heading", "text": "Roadmap Notice"}, {"kind": "paragraph", "text": "This roadmap is a forward-looking development outline and may be revised without following the illustrated order."}, {"kind": "paragraph", "text": "Feature availability, technical design, economic mechanisms and schedules remain subject to change."}, {"kind": "paragraph", "text": "Nothing in this roadmap guarantees asset value, investment returns, price appreciation or future feature delivery."}, {"kind": "paragraph", "text": "Financial activities may involve risk and remain subject to applicable rules."}], "milestones": [{"title": "Foundation & Chat-to-Earn", "description": "AI conversations, diamond minting, wallets, subscriptions and referrals.", "icon": "foundation"}, {"title": "Diamond Utility", "description": "Earn More, games, community liquidity and reward-based tasks.", "icon": "utility"}, {"title": "Diamond Economy", "description": "Diamond Market, USDC trading, supply transparency, halving and Buyback & Burn.", "icon": "economy"}, {"title": "Community & NFTs", "description": "Community NFT, raffles, additional diamond utilities and partnerships.", "icon": "community"}, {"title": "On-Chain Expansion", "description": "Native AI EARN token and future on-chain ecosystem infrastructure.", "icon": "chain"}], "facts": [{"key": "foundation", "title": "AI conversations and diamonds", "status": "launched", "terms": ["chat to earn", "conversations", "foundation"], "blocks": [10]}, {"key": "diamond-market", "title": "Diamond Market", "status": "planned", "terms": ["diamond market", "marketplace", "peer-to-peer"], "blocks": [40, 46]}, {"key": "community-nft", "title": "Community NFT utilities", "status": "planned", "terms": ["nft", "community nft"], "blocks": [124]}, {"key": "on-chain-expansion", "title": "Native token and on-chain ecosystem expansion", "status": "planned", "terms": ["native token", "on-chain", "ecosystem expansion", "token vision", "token"], "blocks": [127, 129]}, {"key": "halving", "title": "Diamond halving", "status": "planned", "terms": ["halving"], "blocks": [96, 98]}]}'::jsonb;
begin
 perform public.ai_validate_roadmap_metadata(d);
 insert into public.ai_roadmap_public(singleton,document,source_version) values(true,d,1);
 update public.ai_knowledge_revision set revision=revision+1 where singleton;
end $bootstrap$;
notify pgrst, 'reload schema';
commit;
