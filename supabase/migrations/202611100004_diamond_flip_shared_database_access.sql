-- One shared financial database. Netlify branch identity is derived by the trusted
-- server and passed only through service-role RPCs; browser roles cannot execute these RPCs.
-- This migration changes availability only. It does not rewrite financial records.

create or replace function game_private.diamond_flip_state(p_testing boolean default false) returns text
language sql stable security definer set search_path=pg_catalog,public as $$
 select case
  when c.state='paused' then 'paused'
  when c.state='hidden' or not c.visible then 'hidden'
  when not game_private.diamond_flip_reconciled()
    or not exists(select 1 from public.diamond_flip_terms where version=c.terms_version) then 'paused'
  -- The approved branch has early access to the shared pool, independent of public launch config.
  when p_testing then 'testing'
  -- The shared testing mode remains Coming Soon on the published production deployment.
  when c.state='testing' then 'coming_soon'
  when c.armed and c.launch_at<=statement_timestamp() and c.readiness_approved then 'live'
  else 'coming_soon'
 end
 from public.diamond_flip_config c where id=1
$$;

create or replace function game_private.diamond_flip_entry_guard(p_user uuid,p_allow boolean,p_testing boolean) returns void
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; s text;
begin
 select * into strict c from public.diamond_flip_config where id=1;
 s:=game_private.diamond_flip_state(p_testing);
 if not game_private.diamond_flip_reconciled() then raise exception 'Pool reconciliation failed'; end if;
 if not p_allow or s not in ('live','testing') then raise exception 'Diamond Flip is not accepting new participation'; end if;
 if public.admin_user_is_restricted(p_user) then raise exception 'Account restricted'; end if;
 if coalesce((select (setting_value->>'enabled')::boolean from public.admin_platform_settings where setting_key='maintenance'),true) then raise exception 'Maintenance enabled'; end if;
 if c.audience='subscribers' and not exists(select 1 from public.user_subscriptions where user_id=p_user and status='active' and plan_id<>'free' and activated_at<=clock_timestamp() and expires_at>clock_timestamp()) then raise exception 'Active paid membership required'; end if;
 if not exists(select 1 from public.diamond_flip_terms_acceptances where user_id=p_user and version=c.terms_version) then raise exception 'Current Diamond Flip terms required'; end if;
end $$;

create or replace function public.diamond_flip_snapshot(p_user uuid,p_testing boolean default false,p_page integer default 0) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare p public.diamond_flip_pool%rowtype; q public.diamond_flip_positions%rowtype; c public.diamond_flip_config%rowtype; b bigint; s text; v_value bigint; v_ok boolean;
begin
 if p_user is null or p_page<0 or p_page>10000 then raise exception 'Invalid history page'; end if;
 select * into strict p from public.diamond_flip_pool where id=1 for share;
 select * into strict c from public.diamond_flip_config where id=1;
 select * into q from public.diamond_flip_positions where user_id=p_user;
 select available_diamonds into b from public.diamond_wallets where user_id=p_user;
 v_ok:=game_private.diamond_flip_reconciled(); s:=game_private.diamond_flip_state(p_testing);
 v_value:=case when p.shares>0 then floor(coalesce(q.shares,0)*p.equity/p.shares)::bigint else 0 end;
 return jsonb_build_object(
 'serverTime',clock_timestamp(),'state',case when s in ('live','testing') and not v_ok then 'paused' else s end,
 'launchAt',c.launch_at,'audience',c.audience,'availabilityVersion',c.availability_version,
 'hasPaidMembership',exists(select 1 from public.user_subscriptions where user_id=p_user and status='active' and plan_id<>'free' and activated_at<=clock_timestamp() and expires_at>clock_timestamp()),
 'terms',jsonb_build_object('version',c.terms_version,'body',(select body from public.diamond_flip_terms where version=c.terms_version)),
 'termsAccepted',exists(select 1 from public.diamond_flip_terms_acceptances where user_id=p_user and version=c.terms_version),
 'minWager',c.min_wager::text,'maxWager',game_private.diamond_flip_max_wager(coalesce(b,0))::text,'wagerIncrement',c.wager_increment::text,'minDeposit',c.min_deposit::text,
 'availableDiamonds',coalesce(b,0)::text,'traderFeeBps',c.fee_bps,'claimFeeBps',c.claim_fee_bps,
 'totalBurned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger where user_id=p_user),
 'pool',jsonb_build_object('equity',p.equity::text,'shares',p.shares::text,'exposure',p.exposure::text,'claimable',p.claimable::text,'withdrawals',p.withdrawals::text,'available',(p.equity-p.exposure)::text,'reconciled',v_ok,'providers',(select count(*) from public.diamond_flip_positions where shares>0)),
 'position',jsonb_build_object('ownershipPercent',coalesce(round(q.shares*100/nullif(p.shares,0),4),0)::text,'value',v_value::text,'shares',coalesce(q.shares,0)::text,'autoReinvest',coalesce(q.auto_reinvest,true),'claimable',coalesce(q.claimable,0)::text,'deposited',coalesce(q.deposited,0)::text,'withdrawn',coalesce(q.withdrawn,0)::text,'claimed',coalesce(q.claimed,0)::text,'claimedNet',coalesce(q.claimed_net,0)::text,'claimFeesBurned',coalesce(q.claim_fees_burned,0)::text,'profitLoss',(v_value+coalesce(q.claimable,0)+coalesce(q.claimed_net,0)+coalesce(q.withdrawn,0)-coalesce(q.deposited,0))::text),
 'withdrawals',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'amount',w.amount::text,'status',case when w.last_error is not null then 'recoverable' when w.status='cooldown' and w.eligible_at<=clock_timestamp() then 'ready' else w.status end,'requested_at',w.requested_at,'eligible_at',w.eligible_at,'completed_at',w.completed_at,'last_error',w.last_error) order by w.requested_at desc) from (select * from public.diamond_flip_withdrawals where user_id=p_user order by requested_at desc limit 50 offset p_page*50) w),'[]'),
 'flips',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'status',f.status,'choice',f.choice,'outcome',f.outcome,'wager',f.wager::text,'fee',f.fee::text,'feeBps',f.fee_bps,'payout',f.payout::text,'commitment',f.commitment,'seed_reveal',f.seed_reveal,'client_seed',f.client_seed,'created_at',f.created_at,'last_error',f.last_error) order by f.created_at desc) from (select * from public.diamond_flip_flips where user_id=p_user and status in ('accepted','completed') order by created_at desc,id desc limit 50 offset p_page*50) f),'[]'),
 'pendingFlips',coalesce((select jsonb_agg(id) from (select id from public.diamond_flip_flips where user_id=p_user and status='accepted' order by accepted_at desc limit 50) pending),'[]'),
 'history',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'event',l.event_type,'available',l.available_delta::text,'pool',l.equity_delta::text,'burn',l.burned_delta::text,'details',l.details,'created_at',l.created_at) order by l.created_at desc,id desc) from (select * from public.diamond_flip_ledger where user_id=p_user order by created_at desc,id desc limit 50 offset p_page*50) l),'[]'));
end $$;

drop function public.diamond_flip_availability(uuid,uuid,boolean);
create function public.diamond_flip_availability(p_user uuid,p_view uuid default null,p_testing boolean default false) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; s text; v_eligible boolean; v_unread boolean;
begin
 select * into strict c from public.diamond_flip_config where id=1;
 s:=game_private.diamond_flip_state(p_testing);
 v_eligible:=s in ('live','testing') and (c.audience='everyone' or exists(select 1 from public.user_subscriptions where user_id=p_user and status='active' and plan_id<>'free' and activated_at<=clock_timestamp() and expires_at>clock_timestamp()));
 if p_view=c.availability_version and v_eligible then
  insert into public.earn_more_activity_views(user_id,activity_id,item_id,content_version) values(p_user,'diamond_flip',c.availability_version::text,'1') on conflict do nothing;
 end if;
 v_unread:=v_eligible and not exists(select 1 from public.earn_more_activity_views where user_id=p_user and activity_id='diamond_flip' and item_id=c.availability_version::text and content_version='1');
 return jsonb_build_object('state',s,'launchAt',c.launch_at,'version',c.availability_version,'unread',v_unread,'visible',c.visible and s<>'hidden');
end $$;

create or replace function public.diamond_flip_diagnostics(p_actor uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare tables_ready boolean; rls_ready boolean; grants_ready boolean; rpcs_ready boolean;
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 select bool_and(c.oid is not null),bool_and(coalesce(c.relrowsecurity,false)),
 bool_and(case when c.oid is null then false else has_table_privilege('service_role',c.oid,'SELECT') and not has_table_privilege('authenticated',c.oid,'SELECT') and not has_table_privilege('authenticated',c.oid,'INSERT') and not has_table_privilege('service_role',c.oid,'UPDATE') end)
 into tables_ready,rls_ready,grants_ready from unnest(array['diamond_flip_config','diamond_flip_pool','diamond_flip_positions','diamond_flip_terms','diamond_flip_terms_acceptances','diamond_flip_flips','diamond_flip_withdrawals','diamond_flip_ledger','diamond_flip_claims']) n left join pg_class c on c.oid=to_regclass('public.'||n);
 select bool_and(case when oid is null then false else has_function_privilege('service_role',oid,'EXECUTE') and not has_function_privilege('authenticated',oid,'EXECUTE') and not has_function_privilege('anon',oid,'EXECUTE') end) into rpcs_ready
 from (select to_regprocedure(signature)::oid as oid from unnest(array['public.diamond_flip_accept_terms(uuid,text)','public.diamond_flip_prepare(uuid,boolean,boolean)','public.diamond_flip_accept(uuid,uuid,bigint,text,text,boolean,boolean,integer)','public.diamond_flip_finalize(uuid)','public.diamond_flip_liquidity(uuid,uuid,text,bigint,boolean,boolean,boolean)','public.diamond_flip_claim_preview(uuid)','public.diamond_flip_claim(uuid,uuid)','public.diamond_flip_snapshot(uuid,boolean,integer)','public.diamond_flip_availability(uuid,uuid,boolean)','public.diamond_flip_tick()','public.diamond_flip_admin(uuid,jsonb,text)']) signature) f;
 return jsonb_build_object('tablesReady',tables_ready,'rlsReady',rls_ready,'tableGrantsReady',grants_ready,'rpcGrantsReady',rpcs_ready,'reconciled',game_private.diamond_flip_reconciled(),'registryReady',exists(select 1 from public.earn_activities where id='diamond_flip' and activity_type='game' and route='/earn-more/diamond-flip'),'auditSchemaReady',exists(select 1 from information_schema.columns where table_schema='public' and table_name='admin_audit_logs' and column_name='previous_values'),'seedPrivate',not has_table_privilege('service_role','game_private.diamond_flip_seeds','SELECT'),'currentTermsReady',exists(select 1 from public.diamond_flip_terms t join public.diamond_flip_config c on c.terms_version=t.version where c.id=1),'currentUserEligible',not public.admin_user_is_restricted(p_actor) and exists(select 1 from public.diamond_flip_terms_acceptances a join public.diamond_flip_config c on c.terms_version=a.version where a.user_id=p_actor and c.id=1) and not coalesce((select (setting_value->>'enabled')::boolean from public.admin_platform_settings where setting_key='maintenance'),true) and exists(select 1 from public.diamond_flip_config c where c.id=1 and (c.audience='everyone' or exists(select 1 from public.user_subscriptions s where s.user_id=p_actor and s.status='active' and s.plan_id<>'free' and s.activated_at<=clock_timestamp() and s.expires_at>clock_timestamp()))));
end $$;

revoke all on function game_private.diamond_flip_state(boolean),game_private.diamond_flip_entry_guard(uuid,boolean,boolean) from public,anon,authenticated,service_role;
revoke all on function public.diamond_flip_snapshot(uuid,boolean,integer),public.diamond_flip_availability(uuid,uuid,boolean),public.diamond_flip_diagnostics(uuid) from public,anon,authenticated;
grant execute on function public.diamond_flip_snapshot(uuid,boolean,integer),public.diamond_flip_availability(uuid,uuid,boolean),public.diamond_flip_diagnostics(uuid) to service_role;

comment on table public.diamond_flip_testers is 'Deprecated after 202611100004: early access uses trusted Netlify deployment identity; no user enrollment is required.';
