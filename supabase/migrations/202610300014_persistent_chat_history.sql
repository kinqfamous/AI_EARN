create table if not exists public.chat_conversations (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  utc_date date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists chat_conversations_user_updated
  on public.chat_conversations(user_id, updated_at desc);
create index if not exists chat_conversations_retention
  on public.chat_conversations(user_id, utc_date);

create table if not exists public.chat_messages (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  content text not null check (char_length(content) between 1 and 8000),
  status text not null default 'complete' check (status in ('pending','streaming','complete','failed','stopped')),
  created_at timestamptz not null default now()
);
create index if not exists chat_messages_conversation_created
  on public.chat_messages(user_id, conversation_id, created_at);

alter table public.chat_conversations enable row level security;
alter table public.chat_messages enable row level security;
revoke all on public.chat_conversations, public.chat_messages from public, anon;
revoke insert, update, delete on public.chat_conversations, public.chat_messages from authenticated;
grant select, delete on public.chat_conversations, public.chat_messages to authenticated;
grant all on public.chat_conversations, public.chat_messages to service_role;

drop policy if exists "users read own chat conversations" on public.chat_conversations;
create policy "users read own chat conversations" on public.chat_conversations
  for select to authenticated using (auth.uid() = user_id);
drop policy if exists "users delete own chat conversations" on public.chat_conversations;
create policy "users delete own chat conversations" on public.chat_conversations
  for delete to authenticated using (auth.uid() = user_id);
drop policy if exists "users read own chat messages" on public.chat_messages;
create policy "users read own chat messages" on public.chat_messages
  for select to authenticated using (auth.uid() = user_id);
drop policy if exists "users delete own chat messages" on public.chat_messages;
create policy "users delete own chat messages" on public.chat_messages
  for delete to authenticated using (auth.uid() = user_id);

create or replace function public.prevent_chat_history_owner_change()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
  if new.user_id <> old.user_id then raise exception 'Chat history owner cannot be changed'; end if;
  if tg_table_name = 'chat_messages' then
    if new.conversation_id <> old.conversation_id then raise exception 'Chat message conversation cannot be changed'; end if;
  end if;
  return new;
end $$;
drop trigger if exists chat_conversations_owner_immutable on public.chat_conversations;
create trigger chat_conversations_owner_immutable before update on public.chat_conversations
  for each row execute function public.prevent_chat_history_owner_change();
drop trigger if exists chat_messages_owner_immutable on public.chat_messages;
create trigger chat_messages_owner_immutable before update on public.chat_messages
  for each row execute function public.prevent_chat_history_owner_change();
revoke all on function public.prevent_chat_history_owner_change() from public, anon, authenticated;

