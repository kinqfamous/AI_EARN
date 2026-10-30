-- Existing AI EARN profiles may have both a legacy `id` column and the newer
-- `user_id` column. Populate both with auth.users.id during signup.
create or replace function public.create_profile_for_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  requested text;
  candidate text;
  has_legacy_id boolean;
  attempt integer;
begin
  select exists(
    select 1 from pg_attribute
    where attrelid = 'public.profiles'::regclass
      and attname = 'id' and not attisdropped
  ) into has_legacy_id;

  requested := btrim(coalesce(new.raw_user_meta_data->>'username', ''));
  if requested ~ '^[A-Za-z0-9]+(_[A-Za-z0-9]+)*$'
     and char_length(requested) between 3 and 20 then
    perform pg_advisory_xact_lock(hashtextextended(lower(requested), 0));
    if not exists(select 1 from public.profiles where username_normalized = lower(requested)) then
      candidate := requested;
    end if;
  end if;

  for attempt in 0..100 loop
    if candidate is null then
      candidate := case when attempt = 0
        then 'user_' || substr(replace(new.id::text, '-', ''), 1, 10)
        else 'user_' || substr(replace(new.id::text, '-', ''), 1, 8) || attempt::text
      end;
    end if;
    begin
      if has_legacy_id then
        execute 'insert into public.profiles(id,user_id,username) values ($1,$1,$2)'
          using new.id, candidate;
      else
        insert into public.profiles(user_id,username) values (new.id,candidate);
      end if;
      return new;
    exception when unique_violation then
      candidate := null;
      if attempt = 100 then raise; end if;
    end;
  end loop;
  raise exception 'Could not create a unique AI EARN profile';
end $$;

-- Keep exactly the canonical profile trigger; the referral trigger remains separate.
drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
after insert on auth.users
for each row execute function public.create_profile_for_auth_user();
