begin;

create table account_closure_private.requests (
  request_id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique,
  status text not null default 'requested' check (status in ('requested','burned')),
  acknowledged_balance bigint not null check (acknowledged_balance >= 0),
  burn_acknowledged boolean not null check (burn_acknowledged),
  requested_at timestamptz not null default statement_timestamp(),
  reviewed_at timestamptz,
  reviewed_by uuid,
  burned_amount bigint,
  constraint account_deletion_burn_recorded check ((status='burned') = (burned_amount is not null))
);
alter table account_closure_private.requests enable row level security;
revoke all on account_closure_private.requests from public, anon, authenticated, service_role;

-- Only verified application handlers can submit a request. The user remains able
-- to withdraw and settle obligations while a request is waiting for staff review.
create function public.request_account_deletion(p_user_id uuid,p_acknowledged_balance bigint,p_burn_acknowledged boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r account_closure_private.requests%rowtype; balance bigint;
begin
 if p_user_id is null or p_acknowledged_balance is null or p_acknowledged_balance<0 or p_burn_acknowledged is distinct from true then raise exception 'Invalid deletion request' using errcode='22023'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('account-closure:'||p_user_id::text,0));
 if not exists(select 1 from auth.users where id=p_user_id) then raise exception 'Account does not exist' using errcode='22023'; end if;
 select available_diamonds into balance from public.diamond_wallets where user_id=p_user_id for update;
 balance:=coalesce(balance,0);
 if balance<>p_acknowledged_balance then raise exception 'Diamond balance changed; refresh and confirm again' using errcode='22023'; end if;
 insert into account_closure_private.requests(user_id,acknowledged_balance,burn_acknowledged)
 values(p_user_id,balance,true) on conflict(user_id) do update set acknowledged_balance=excluded.acknowledged_balance,
 burn_acknowledged=true,requested_at=statement_timestamp()
 where account_closure_private.requests.status='requested' returning * into r;
 if r.request_id is null then raise exception 'Deletion has already been processed' using errcode='55000'; end if;
 return jsonb_build_object('requestId',r.request_id,'status',r.status,'acknowledgedBalance',r.acknowledged_balance,'requestedAt',r.requested_at);
end $$;
revoke all on function public.request_account_deletion(uuid,bigint,boolean) from public,anon,authenticated;
grant execute on function public.request_account_deletion(uuid,bigint,boolean) to service_role;

create function public.get_account_deletion_request(p_user_id uuid)
returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_object('request',case when r.request_id is null then null else jsonb_build_object('requestId',r.request_id,'status',r.status,
 'acknowledgedBalance',r.acknowledged_balance,'requestedAt',r.requested_at,'reviewedAt',r.reviewed_at,
 'burnedAmount',r.burned_amount) end,'blockers',account_closure_private.financial_blockers(p_user_id),
 'currentBalance',coalesce(w.available_diamonds,0))
 from (select 1) x left join account_closure_private.requests r on r.user_id=p_user_id
 left join public.diamond_wallets w on w.user_id=p_user_id
$$;
revoke all on function public.get_account_deletion_request(uuid) from public,anon,authenticated;
grant execute on function public.get_account_deletion_request(uuid) to service_role;

create function public.admin_list_account_deletion_requests(p_actor uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('requestId',r.request_id,'userId',r.user_id,'status',r.status,
  'acknowledgedBalance',r.acknowledged_balance,'requestedAt',r.requested_at,'reviewedAt',r.reviewed_at,
  'burnedAmount',r.burned_amount,'currentBalance',coalesce(w.available_diamonds,0),
  'blockers',account_closure_private.financial_blockers(r.user_id)) order by r.requested_at)
  from account_closure_private.requests r left join public.diamond_wallets w on w.user_id=r.user_id), '[]'::jsonb);
end $$;
revoke all on function public.admin_list_account_deletion_requests(uuid) from public,anon,authenticated;
grant execute on function public.admin_list_account_deletion_requests(uuid) to service_role;

create function public.admin_approve_account_deletion(p_actor uuid,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r account_closure_private.requests%rowtype; blockers text[]; burned bigint; target_user uuid;
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required' using errcode='42501'; end if;
 select user_id into strict target_user from account_closure_private.requests where request_id=p_request_id;
 -- Use the same account-before-request lock order as request submission.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('account-closure:'||target_user::text,0));
 select * into strict r from account_closure_private.requests where request_id=p_request_id for update;
 if r.status='burned' then return jsonb_build_object('status','burned','burnedAmount',r.burned_amount); end if;
 blockers:=account_closure_private.financial_blockers(r.user_id);
 if cardinality(blockers)>0 then return jsonb_build_object('status','requested','blockers',to_jsonb(blockers)); end if;
 burned:=account_closure_private.burn_remaining_diamonds(r.request_id,r.user_id,r.acknowledged_balance);
 update account_closure_private.requests set status='burned',reviewed_at=statement_timestamp(),reviewed_by=p_actor,burned_amount=burned where request_id=r.request_id;
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
 values(p_actor,'super_admin','account_deletion_diamond_burn','user',r.user_id::text,'Approved account deletion Diamond burn',jsonb_build_object('request_id',r.request_id,'burned_amount',burned));
 return jsonb_build_object('status','burned','burnedAmount',burned);
end $$;
revoke all on function public.admin_approve_account_deletion(uuid,uuid) from public,anon,authenticated;
grant execute on function public.admin_approve_account_deletion(uuid,uuid) to service_role;

commit;
