-- Existing authoritative-table rows predate provenance tracking and cannot be
-- retroactively proven to have come from the AI server.
alter table public.chat_conversations
  add column if not exists provenance text not null default 'unverified'
  check (provenance in ('unverified', 'verified'));
alter table public.chat_messages
  add column if not exists provenance text not null default 'unverified'
  check (provenance in ('unverified', 'verified'));
-- Users delete whole conversations through the account-scoped API. Direct table
-- deletion of individual messages would let a browser rewrite the transcript.
revoke delete on public.chat_conversations,public.chat_messages from authenticated;
drop policy if exists "users delete own chat conversations" on public.chat_conversations;
drop policy if exists "users delete own chat messages" on public.chat_messages;

create or replace function public.prevent_chat_history_owner_change()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
  if new.user_id <> old.user_id then raise exception 'Chat history owner cannot be changed'; end if;
  if new.provenance <> old.provenance then raise exception 'Chat history provenance cannot be changed'; end if;
  if tg_table_name = 'chat_conversations' then
    if new.created_at <> old.created_at or new.utc_date <> old.utc_date or new.title <> old.title then
      raise exception 'Chat conversation identity cannot be changed';
    end if;
  else
    if new.conversation_id <> old.conversation_id or new.role <> old.role or
       new.content <> old.content or new.created_at <> old.created_at then
      raise exception 'Chat message content and identity cannot be changed';
    end if;
    if old.role = 'assistant' or old.status = 'complete' or
       (old.status = 'pending' and new.status not in ('pending','complete')) or
       (old.status <> 'pending' and new.status <> old.status) then
      raise exception 'Chat message status cannot be changed';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.prevent_chat_history_owner_change() from public,anon,authenticated;

create table if not exists public.legacy_chat_imports (
  user_id uuid primary key references auth.users(id) on delete cascade,
  imported_at timestamptz not null default now()
);
create table if not exists public.legacy_chat_conversations (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  utc_date date not null,
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create index if not exists legacy_chat_conversations_user_updated
  on public.legacy_chat_conversations(user_id,updated_at desc);
create table if not exists public.legacy_chat_messages (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid not null references public.legacy_chat_conversations(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  content text not null check (char_length(content) between 1 and 8000),
  status text not null check (status in ('pending','streaming','complete','failed','stopped')),
  created_at timestamptz not null
);
create index if not exists legacy_chat_messages_conversation_created
  on public.legacy_chat_messages(user_id,conversation_id,created_at);

alter table public.legacy_chat_imports enable row level security;
alter table public.legacy_chat_conversations enable row level security;
alter table public.legacy_chat_messages enable row level security;
revoke all on public.legacy_chat_imports,public.legacy_chat_conversations,public.legacy_chat_messages from public,anon,authenticated;
grant select,insert on public.legacy_chat_imports to service_role;
grant select,insert,delete on public.legacy_chat_conversations,public.legacy_chat_messages to service_role;

-- One transaction: the marker and imported rows commit together, or none do.
create or replace function public.import_legacy_chat_history(p_user_id uuid,p_conversations jsonb,p_messages jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_inserted uuid;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if p_user_id is null or jsonb_typeof(p_conversations)<>'array' or jsonb_typeof(p_messages)<>'array' or
     jsonb_array_length(p_conversations)>50 or jsonb_array_length(p_messages)>300 or
     octet_length(p_conversations::text)+octet_length(p_messages::text)>750000 then
    raise exception 'Legacy chat import exceeds limits';
  end if;
  insert into public.legacy_chat_imports(user_id) values(p_user_id)
    on conflict(user_id) do nothing returning user_id into v_inserted;
  if v_inserted is null then return false; end if;
  insert into public.legacy_chat_conversations(id,user_id,title,utc_date,created_at,updated_at)
  select (c->>'id')::uuid,p_user_id,c->>'title',(c->>'utcDate')::date,
    (c->>'createdAt')::timestamptz,(c->>'updatedAt')::timestamptz
  from jsonb_array_elements(p_conversations) c
  where not exists(select 1 from public.chat_conversations existing where existing.id=(c->>'id')::uuid);
  insert into public.legacy_chat_messages(id,user_id,conversation_id,role,content,status,created_at)
  select (m->>'id')::uuid,p_user_id,(m->>'conversationId')::uuid,
    m->>'role',m->>'content',m->>'status',(m->>'createdAt')::timestamptz
  from jsonb_array_elements(p_messages) m
  where exists(select 1 from public.legacy_chat_conversations c
    where c.id=(m->>'conversationId')::uuid and c.user_id=p_user_id);
  return true;
end $$;
revoke all on function public.import_legacy_chat_history(uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.import_legacy_chat_history(uuid,jsonb,jsonb) to service_role;
