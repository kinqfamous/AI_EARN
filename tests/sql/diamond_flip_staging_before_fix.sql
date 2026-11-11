\set ON_ERROR_STOP on
begin;
insert into auth.users values('61111111-1111-4111-8111-111111111111');
insert into admin_staff_roles values('61111111-1111-4111-8111-111111111111','super_admin');
do $$begin
 begin
 perform public.diamond_flip_admin('61111111-1111-4111-8111-111111111111','{"state":"testing"}','Reproduce staging schema mismatch');
 raise exception 'Expected old_values mismatch was not reproduced';
 exception when undefined_column then
 if sqlerrm not like '%old_values%' then raise; end if;
 end;
 if (select state from public.diamond_flip_config where id=1)<>'hidden' then raise exception 'Failed save was not rolled back'; end if;
end$$;
rollback;
\echo Confirmed: old audit column breaks admin save on canonical schema.
