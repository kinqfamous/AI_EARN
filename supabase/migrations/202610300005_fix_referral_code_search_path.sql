-- Repair signup failures on Supabase projects where pgcrypto lives in `extensions`.
-- The referral auth trigger calls this SECURITY DEFINER function when a user signs up.
create extension if not exists pgcrypto;

create or replace function public.generate_referral_code()
returns text
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  bytes bytea;
  suffix text := '';
  i integer;
begin
  bytes := gen_random_bytes(8);
  for i in 0..7 loop
    suffix := suffix || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1);
  end loop;
  return 'EARN' || suffix;
end $$;
revoke all on function public.generate_referral_code() from public, anon, authenticated;

notify pgrst, 'reload schema';
