-- Migration 004 repaired the profile schema, and migration 006 updated the
-- canonical creator for legacy `id` columns. Clean up only auth.users triggers
-- whose functions write to public.profiles or call that profile creator.
-- Referral, terms, and Supabase-owned triggers are intentionally preserved.
do $$
declare
  candidate record;
  function_source text;
begin
  for candidate in
    select trigger_row.tgname, procedure_row.proname, procedure_schema.nspname as function_schema,
      procedure_row.oid as function_oid
    from pg_trigger trigger_row
    join pg_proc procedure_row on procedure_row.oid = trigger_row.tgfoid
    join pg_namespace procedure_schema on procedure_schema.oid = procedure_row.pronamespace
    where trigger_row.tgrelid = 'auth.users'::regclass and not trigger_row.tgisinternal
  loop
    function_source := pg_get_functiondef(candidate.function_oid);
    if candidate.proname = 'create_profile_for_auth_user'
       or function_source ~* '(insert[[:space:]]+into|update[[:space:]]+|delete[[:space:]]+from)[[:space:]]+((public[.])?"?profiles"?)([[:space:]]|\(|$)'
       or function_source ~* 'create_profile_for_auth_user[[:space:]]*\(' then
      raise notice 'Removing legacy profile writer trigger auth.users.% (%.%)',
        candidate.tgname, candidate.function_schema, candidate.proname;
      execute format('drop trigger %I on auth.users', candidate.tgname);
    end if;
  end loop;
end $$;

-- Recreate exactly one canonical profile creator. The installed migration 006
-- function writes auth.users.id to both profile keys on legacy schemas.
drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
after insert on auth.users
for each row execute function public.create_profile_for_auth_user();
