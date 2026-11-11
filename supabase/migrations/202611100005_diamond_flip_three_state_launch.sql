-- Simplify the shared game to Active / Coming Soon / Paused.
-- Financial rows, wallets, pool positions, flips and ledger entries are untouched.

alter table public.diamond_flip_config drop constraint if exists diamond_flip_config_state_check;
update public.diamond_flip_config
set state=case state when 'testing' then 'active' when 'live' then 'active' when 'hidden' then 'paused' else state end,
    visible=true,
    armed=false,
    readiness_approved=false,
    updated_at=clock_timestamp()
where id=1;
alter table public.diamond_flip_config alter column state set default 'active';
alter table public.diamond_flip_config add constraint diamond_flip_config_state_check check(state in ('active','coming_soon','paused'));

create or replace function game_private.diamond_flip_state(p_testing boolean default false) returns text
language sql stable security definer set search_path=pg_catalog,public as $$
 select case
  when c.state='paused' then 'paused'
  when c.state='coming_soon' and c.launch_at is null then 'paused'
  when not game_private.diamond_flip_reconciled()
    or not exists(select 1 from public.diamond_flip_terms where version=c.terms_version) then 'paused'
  when c.state='active' then 'active'
  when c.state='coming_soon' and c.launch_at<=statement_timestamp() then 'active'
  else 'coming_soon'
 end
 from public.diamond_flip_config c where id=1
$$;

create or replace function game_private.diamond_flip_entry_guard(p_user uuid,p_allow boolean,p_testing boolean) returns void
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype;
begin
 select * into strict c from public.diamond_flip_config where id=1;
 if not game_private.diamond_flip_reconciled() then raise exception 'Pool reconciliation failed'; end if;
 if not p_allow or game_private.diamond_flip_state(false)<>'active' then raise exception 'Diamond Flip is not accepting new participation'; end if;
 if public.admin_user_is_restricted(p_user) then raise exception 'Account restricted'; end if;
 if coalesce((select (setting_value->>'enabled')::boolean from public.admin_platform_settings where setting_key='maintenance'),true) then raise exception 'Maintenance enabled'; end if;
 if c.audience='subscribers' and not exists(select 1 from public.user_subscriptions where user_id=p_user and status='active' and plan_id<>'free' and activated_at<=clock_timestamp() and expires_at>clock_timestamp()) then raise exception 'Active paid membership required'; end if;
 if not exists(select 1 from public.diamond_flip_terms_acceptances where user_id=p_user and version=c.terms_version) then raise exception 'Current Diamond Flip terms required'; end if;
end $$;

create or replace function public.diamond_flip_availability(p_user uuid,p_view uuid default null,p_testing boolean default false) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; s text; v_eligible boolean; v_unread boolean;
begin
 select * into strict c from public.diamond_flip_config where id=1;
 s:=game_private.diamond_flip_state(false);
 v_eligible:=s='active' and (c.audience='everyone' or exists(select 1 from public.user_subscriptions where user_id=p_user and status='active' and plan_id<>'free' and activated_at<=clock_timestamp() and expires_at>clock_timestamp()));
 if p_view=c.availability_version and v_eligible then
  insert into public.earn_more_activity_views(user_id,activity_id,item_id,content_version) values(p_user,'diamond_flip',c.availability_version::text,'1') on conflict do nothing;
 end if;
 v_unread:=v_eligible and not exists(select 1 from public.earn_more_activity_views where user_id=p_user and activity_id='diamond_flip' and item_id=c.availability_version::text and content_version='1');
 return jsonb_build_object('state',s,'launchAt',case when s='coming_soon' then c.launch_at else null end,'version',c.availability_version,'unread',v_unread,'visible',true);
end $$;

create or replace function public.diamond_flip_admin(p_actor uuid,p_values jsonb default null,p_reason text default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare c public.diamond_flip_config%rowtype; n public.diamond_flip_config%rowtype; p public.diamond_flip_pool%rowtype; v_effective text; v_config jsonb;
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 select * into strict p from public.diamond_flip_pool where id=1 for update;
 select * into strict c from public.diamond_flip_config where id=1 for update;
 if p_values is not null then
  if length(btrim(coalesce(p_reason,'')))<8 or jsonb_typeof(p_values)<>'object' or exists(select 1 from jsonb_object_keys(p_values) k where k not in ('state','launch_at','audience','min_wager','max_wager','wager_increment','min_deposit','min_pool','single_risk_bps','combined_risk_bps','fee_bps','claim_fee_bps')) then raise exception 'Invalid configuration or audit reason'; end if;
  if exists(select 1 from jsonb_each(p_values) v where v.key in ('fee_bps','claim_fee_bps') and (jsonb_typeof(v.value)<>'number' or v.value::text !~ '^[0-9]+$')) then raise exception 'Fee rates must be integer basis points'; end if;
  if (p_values ? 'fee_bps' and (p_values->>'fee_bps')::numeric>9900) or (p_values ? 'claim_fee_bps' and (p_values->>'claim_fee_bps')::numeric>10000) then raise exception 'Fee rate out of range'; end if;
  select * into n from jsonb_populate_record(c,p_values);
  if n.state not in ('active','coming_soon','paused') then raise exception 'Invalid configuration or audit reason'; end if;
  if n.state='coming_soon' and (not (p_values ? 'launch_at') or n.launch_at is null or n.launch_at<=statement_timestamp()) then raise exception 'Launch time must be in the future'; end if;
  if n.state in ('active','paused') then n.launch_at:=null; end if;
  if n.fee_bps not between 0 and 9900 or n.claim_fee_bps not between 0 and 10000 then raise exception 'Fee rate out of range'; end if;
  if p.exposure>floor(p.equity::numeric*n.combined_risk_bps/10000) or exists(select 1 from public.diamond_flip_flips where status='accepted' and net_wager>floor(p.equity::numeric*n.single_risk_bps/10000)) then raise exception 'Settings must preserve accepted exposure backing'; end if;
  update public.diamond_flip_config set fee_bps=n.fee_bps,claim_fee_bps=n.claim_fee_bps,claim_fee_version=case when n.claim_fee_bps<>c.claim_fee_bps then gen_random_uuid() else c.claim_fee_version end,
   state=n.state,visible=true,armed=false,launch_at=n.launch_at,readiness_approved=false,audience=n.audience,min_wager=n.min_wager,max_wager=n.max_wager,wager_increment=n.wager_increment,min_deposit=n.min_deposit,min_pool=n.min_pool,single_risk_bps=n.single_risk_bps,combined_risk_bps=n.combined_risk_bps,
   availability_version=case when (n.launch_at,n.state) is distinct from (c.launch_at,c.state) then gen_random_uuid() else c.availability_version end,updated_at=clock_timestamp() where id=1 returning * into n;
  update public.earn_activities set enabled=true where id='diamond_flip';
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values) values(p_actor,'super_admin','diamond_flip_config','diamond_flip','1',p_reason,to_jsonb(c),to_jsonb(n));
  c:=n;
 end if;
 v_effective:=game_private.diamond_flip_state(false);
 v_config:=to_jsonb(c);
 if v_effective='active' and c.state='coming_soon' then v_config:=jsonb_set(jsonb_set(v_config,'{state}','"active"'::jsonb),'{launch_at}','null'::jsonb); end if;
 return jsonb_build_object('config',v_config,'pool',jsonb_build_object('equity',p.equity::text,'exposure',p.exposure::text,'claimable',p.claimable::text,'withdrawals',p.withdrawals::text,'shares',p.shares::text),
  'state',v_effective,'reconciled',game_private.diamond_flip_reconciled(),
  'burned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger),
  'traderBurned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger where event_type='settlement'),
  'claimBurned',(select coalesce(sum(burned_delta),0)::text from public.diamond_flip_ledger where event_type='profit_claim'),
  'netPoolResult',(select coalesce(sum(equity_delta),0)::text from public.diamond_flip_ledger where event_type='settlement'),
  'providers',(select count(*) from public.diamond_flip_positions where shares>0),
  'pendingFlips',(select count(*) from public.diamond_flip_flips where status='accepted'),
  'failedFlips',(select count(*) from public.diamond_flip_flips where last_error is not null),
  'withdrawalTotals',(select jsonb_build_object('cooldowns',count(*) filter(where status='cooldown' and eligible_at>clock_timestamp()),'eligible',count(*) filter(where status='cooldown' and eligible_at<=clock_timestamp()),'recoverable',count(*) filter(where last_error is not null),'completed',count(*) filter(where status='completed')) from public.diamond_flip_withdrawals),
  'withdrawals',coalesce((select jsonb_agg(to_jsonb(w)) from (select id,user_id,amount::text,status,requested_at,eligible_at,completed_at,attempts,last_error from public.diamond_flip_withdrawals order by requested_at desc limit 100) w),'[]'),
  'audit',coalesce((select jsonb_agg(to_jsonb(a)) from (select action_type,reason,created_at from public.admin_audit_logs where action_type like 'diamond_flip_%' order by created_at desc limit 50) a),'[]'));
end $$;

create or replace function public.diamond_flip_diagnostics(p_actor uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,game_private as $$
declare tables_ready boolean; rls_ready boolean; grants_ready boolean; rpcs_ready boolean; reconciled boolean; terms_ready boolean; registry_ready boolean; database_ready boolean; financial_ready boolean; reason text;
begin
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then raise exception 'Super administrator required'; end if;
 select bool_and(c.oid is not null),bool_and(coalesce(c.relrowsecurity,false)),
  bool_and(case when c.oid is null then false else has_table_privilege('service_role',c.oid,'SELECT') and not has_table_privilege('authenticated',c.oid,'SELECT') and not has_table_privilege('authenticated',c.oid,'INSERT') and not has_table_privilege('service_role',c.oid,'UPDATE') end)
 into tables_ready,rls_ready,grants_ready from unnest(array['diamond_flip_config','diamond_flip_pool','diamond_flip_positions','diamond_flip_terms','diamond_flip_terms_acceptances','diamond_flip_flips','diamond_flip_withdrawals','diamond_flip_ledger','diamond_flip_claims']) n left join pg_class c on c.oid=to_regclass('public.'||n);
 select bool_and(case when oid is null then false else has_function_privilege('service_role',oid,'EXECUTE') and not has_function_privilege('authenticated',oid,'EXECUTE') and not has_function_privilege('anon',oid,'EXECUTE') end) into rpcs_ready
 from (select to_regprocedure(signature)::oid as oid from unnest(array['public.diamond_flip_accept_terms(uuid,text)','public.diamond_flip_prepare(uuid,boolean,boolean)','public.diamond_flip_accept(uuid,uuid,bigint,text,text,boolean,boolean,integer)','public.diamond_flip_finalize(uuid)','public.diamond_flip_liquidity(uuid,uuid,text,bigint,boolean,boolean,boolean)','public.diamond_flip_claim_preview(uuid)','public.diamond_flip_claim(uuid,uuid)','public.diamond_flip_snapshot(uuid,boolean,integer)','public.diamond_flip_availability(uuid,uuid,boolean)','public.diamond_flip_tick()','public.diamond_flip_admin(uuid,jsonb,text)']) signature) f;
 reconciled:=game_private.diamond_flip_reconciled();
 terms_ready:=exists(select 1 from public.diamond_flip_terms t join public.diamond_flip_config c on c.terms_version=t.version where c.id=1);
 registry_ready:=exists(select 1 from public.earn_activities where id='diamond_flip' and activity_type='game' and route='/earn-more/diamond-flip');
 database_ready:=tables_ready and rls_ready and grants_ready and rpcs_ready and registry_ready;
 financial_ready:=database_ready and reconciled and terms_ready;
 reason:=case when not tables_ready then 'Required Diamond Flip tables are missing.' when not rls_ready or not grants_ready or not rpcs_ready then 'Diamond Flip RLS or server RPC permissions are incomplete.' when not reconciled then 'Pool and ledger reconciliation failed.' when not terms_ready then 'Current Diamond Flip terms are missing.' when not registry_ready then 'Diamond Flip is missing from the Earn More Games registry.' else null end;
 return jsonb_build_object('databaseReady',database_ready,'financialReady',financial_ready,'readinessReason',reason,'reconciled',reconciled,'registryReady',registry_ready,'currentTermsReady',terms_ready,
  'currentUserEligible',not public.admin_user_is_restricted(p_actor) and exists(select 1 from public.diamond_flip_terms_acceptances a join public.diamond_flip_config c on c.terms_version=a.version where a.user_id=p_actor and c.id=1) and not coalesce((select (setting_value->>'enabled')::boolean from public.admin_platform_settings where setting_key='maintenance'),true) and exists(select 1 from public.diamond_flip_config c where c.id=1 and (c.audience='everyone' or exists(select 1 from public.user_subscriptions s where s.user_id=p_actor and s.status='active' and s.plan_id<>'free' and s.activated_at<=clock_timestamp() and s.expires_at>clock_timestamp()))));
end $$;

revoke all on function game_private.diamond_flip_state(boolean),game_private.diamond_flip_entry_guard(uuid,boolean,boolean) from public,anon,authenticated,service_role;
revoke all on function public.diamond_flip_admin(uuid,jsonb,text),public.diamond_flip_availability(uuid,uuid,boolean),public.diamond_flip_diagnostics(uuid) from public,anon,authenticated;
grant execute on function public.diamond_flip_admin(uuid,jsonb,text),public.diamond_flip_availability(uuid,uuid,boolean),public.diamond_flip_diagnostics(uuid) to service_role;
