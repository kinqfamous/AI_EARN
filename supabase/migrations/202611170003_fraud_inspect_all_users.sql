-- On-demand account enumeration for an explicit primary-admin inspection.
-- Read-only over auth.users; no recurring job and no operational side effects.
begin;
create function public.fraud_account_batch(p_actor_id uuid,p_after uuid default null,p_limit integer default 25)
returns table(user_id uuid)
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
 if coalesce(coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb->>'role','') <> 'service_role'
 then raise exception 'Service role required'; end if;
 if not exists(select 1 from public.admin_staff_roles r where r.user_id=p_actor_id and r.role='super_admin')
 then raise exception 'Primary administrator required'; end if;
 if p_limit is null or p_limit not between 1 and 50 then raise exception 'Invalid account batch size'; end if;
 return query select u.id from auth.users u where p_after is null or u.id>p_after order by u.id limit p_limit;
end $$;
revoke all on function public.fraud_account_batch(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.fraud_account_batch(uuid,uuid,integer) to service_role;
notify pgrst,'reload schema';
commit;
