-- Community engagement categories no longer require a policy authorization
-- reference before they can be enabled in an audited pricing version.
-- Keep every other pricing constraint and the authorization audit field intact.
do $$
declare
  authorization_constraint text;
begin
  select conname into authorization_constraint
  from pg_constraint
  where conrelid = 'public.community_pricing'::regclass
    and contype = 'c'
    and position('policy_authorization' in pg_get_constraintdef(oid)) > 0
    and position('allowed_types' in pg_get_constraintdef(oid)) > 0
    and position('follow' in pg_get_constraintdef(oid)) > 0
    and position('20' in pg_get_constraintdef(oid)) > 0
  order by conname
  limit 1;

  if authorization_constraint is not null then
    execute format(
      'alter table public.community_pricing drop constraint %I',
      authorization_constraint
    );
  end if;
end;
$$;
