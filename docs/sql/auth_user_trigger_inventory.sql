-- Read-only inventory of all triggers attached to auth.users, including
-- internal triggers, with the exact trigger and function definitions.
select
  trigger_schema.nspname as table_schema,
  trigger_table.relname as table_name,
  trigger_row.tgname as trigger_name,
  trigger_row.tgisinternal as is_internal,
  trigger_function_schema.nspname as function_schema,
  trigger_function.proname as function_name,
  pg_get_triggerdef(trigger_row.oid, true) as trigger_definition,
  pg_get_functiondef(trigger_function.oid) as function_definition
from pg_trigger trigger_row
join pg_class trigger_table on trigger_table.oid = trigger_row.tgrelid
join pg_namespace trigger_schema on trigger_schema.oid = trigger_table.relnamespace
join pg_proc trigger_function on trigger_function.oid = trigger_row.tgfoid
join pg_namespace trigger_function_schema on trigger_function_schema.oid = trigger_function.pronamespace
where trigger_row.tgrelid = 'auth.users'::regclass
order by trigger_row.tgisinternal, trigger_row.tgname;
