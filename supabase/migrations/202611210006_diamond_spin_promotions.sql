begin;

create table game_private.diamond_spin_promotions (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references auth.users(id),
  title text not null check (length(btrim(title)) between 1 and 100),
  description text not null check (length(btrim(description)) between 1 and 500),
  capacity integer not null check (capacity between 1 and 100000),
  spins integer not null check (spins between 1 and 100),
  denomination bigint not null check (denomination between 10 and 1000000000000 and denomination % 10 = 0),
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  enabled boolean not null default true,
  eligibility text not null default 'verified' check (eligibility in ('verified','subscribers')),
  claimed integer not null default 0 check (claimed between 0 and capacity),
  created_at timestamptz not null default clock_timestamp()
);
create index diamond_spin_promotions_active on game_private.diamond_spin_promotions(starts_at,ends_at) where enabled;
create table game_private.diamond_spin_promotion_claims (
  promotion_id uuid not null references game_private.diamond_spin_promotions(id),
  user_id uuid not null references auth.users(id),
  claimed_at timestamptz not null default clock_timestamp(),
  primary key (promotion_id,user_id)
);
create table game_private.diamond_spin_promotion_events (
  id bigint generated always as identity primary key,
  promotion_id uuid not null references game_private.diamond_spin_promotions(id),
  user_id uuid not null references auth.users(id),
  outcome text not null,
  created_at timestamptz not null default clock_timestamp()
);
create index diamond_spin_promotion_events_recent on game_private.diamond_spin_promotion_events(created_at desc);
create table game_private.diamond_spin_admin_operations (
  actor_id uuid not null references auth.users(id),
  request_id uuid not null,
  request jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (actor_id,request_id)
);

create function game_private.diamond_spin_admin_guard(p_actor uuid)
returns void language plpgsql set search_path = pg_catalog, public as $$
begin
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin')
    or public.admin_user_is_restricted(p_actor) then raise exception 'Super administrator required'; end if;
end
$$;

create function game_private.diamond_spin_promotion_eligible(p_user uuid,p_eligibility text)
returns boolean language sql stable set search_path = pg_catalog, public as $$
  select not public.admin_user_is_restricted(p_user) and
    exists(select 1 from auth.users where id=p_user and email_confirmed_at is not null) and
    (p_eligibility='verified' or (p_eligibility='subscribers' and
      exists(select 1 from public.user_subscriptions where user_id=p_user and plan_id<>'free' and status='active'
        and activated_at<=statement_timestamp() and expires_at>statement_timestamp())))
$$;

-- Every claim locks one promotion row. Capacity, entitlement issuance and audit commit as one unit.
create function public.diamond_spin_claim_promotion(p_user uuid,p_id uuid,p_enabled boolean)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, game_private as $$
declare
  promo game_private.diamond_spin_promotions%rowtype;
  failure text;
begin
  if p_user is null then raise exception 'Promotion eligibility required'; end if;
  if coalesce((select (setting_value->>'enabled')::boolean from public.admin_platform_settings
    where setting_key='maintenance'),true) then raise exception 'Maintenance enabled'; end if;
  select * into promo from game_private.diamond_spin_promotions where id=p_id for update;
  if not found then raise exception 'Promotion unavailable'; end if;
  if exists(select 1 from game_private.diamond_spin_promotion_claims where promotion_id=p_id and user_id=p_user)
    then return jsonb_build_object('ok',true,'spins',promo.spins,'remaining',promo.capacity-promo.claimed); end if;

  failure := case
    when not promo.enabled or clock_timestamp()<promo.starts_at or clock_timestamp()>=promo.ends_at
      or p_enabled is distinct from true or not game_private.diamond_spin_active() then 'Promotion unavailable'
    when not game_private.diamond_spin_promotion_eligible(p_user,promo.eligibility) then 'Promotion eligibility required'
    when promo.claimed>=promo.capacity then 'Promotion fully claimed'
  end;
  if failure is not null then
    insert into game_private.diamond_spin_promotion_events(promotion_id,user_id,outcome)
      values(p_id,p_user,failure);
    return jsonb_build_object('ok',false,'message',failure);
  end if;

  insert into game_private.diamond_spin_promotion_claims(promotion_id,user_id) values(p_id,p_user);
  update game_private.diamond_spin_promotions set claimed=claimed+1 where id=p_id;
  insert into game_private.diamond_spin_entitlements(user_id,kind,denomination,source,source_id,ordinal)
    select p_user,'free',promo.denomination,'promotion',p_id,i from generate_series(1,promo.spins) i;
  insert into public.user_notifications(recipient_user_id,title,message)
    values(p_user,'Free Diamond Spin promotion','Your complimentary spins are available in Diamond Spin.');
  insert into game_private.diamond_spin_promotion_events(promotion_id,user_id,outcome)
    values(p_id,p_user,'claimed');
  -- Reuse signed network observations made by the existing fraud-monitoring path.
  -- A shared network is an audit signal and does not establish common account ownership.
  if to_regclass('fraud_private.network_observations') is not null then
    insert into game_private.diamond_spin_promotion_events(promotion_id,user_id,outcome)
    select p_id,p_user,'shared network observed' where exists(
      select 1 from fraud_private.network_observations mine
      join fraud_private.network_groups g on g.network_key=mine.network_key
      join fraud_private.network_observations other on other.network_key=mine.network_key and other.user_id<>mine.user_id
      join game_private.diamond_spin_promotion_claims existing on existing.user_id=other.user_id and existing.promotion_id=p_id
      where mine.user_id=p_user and mine.last_seen>=greatest(g.episode_started_at,clock_timestamp()-make_interval(hours=>g.window_hours))
        and other.last_seen>=greatest(g.episode_started_at,clock_timestamp()-make_interval(hours=>g.window_hours))
    );
  end if;
  return jsonb_build_object('ok',true,'spins',promo.spins,'remaining',promo.capacity-promo.claimed-1);
end
$$;

create function public.diamond_spin_promotions(p_user uuid)
returns jsonb language sql stable security definer set search_path = pg_catalog, public, game_private as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'title',p.title,'description',p.description,
    'denomination',p.denomination::text,'spins',p.spins,'remaining',p.capacity-p.claimed,
    'endsAt',p.ends_at,'claimed',c.user_id is not null) order by p.ends_at,p.id),'[]'::jsonb)
  from game_private.diamond_spin_promotions p left join game_private.diamond_spin_promotion_claims c
    on c.promotion_id=p.id and c.user_id=p_user
  where p.enabled and p.starts_at<=statement_timestamp() and p.ends_at>statement_timestamp()
    and game_private.diamond_spin_active() and game_private.diamond_spin_promotion_eligible(p_user,p.eligibility)
$$;

create function public.diamond_spin_admin_search(p_actor uuid,p_query text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, game_private as $$
begin
  perform game_private.diamond_spin_admin_guard(p_actor);
  if length(btrim(coalesce(p_query,''))) not between 2 and 100 then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(to_jsonb(t)) from (
    select u.id,u.email,p.username from auth.users u left join public.profiles p on p.user_id=u.id
    where (strpos(lower(u.email),lower(btrim(p_query)))>0 or strpos(lower(p.username),lower(btrim(p_query)))>0)
      and u.email_confirmed_at is not null and not public.admin_user_is_restricted(u.id)
    order by p.username,u.id limit 20
  ) t),'[]'::jsonb);
end
$$;

create function public.diamond_spin_admin(
  p_actor uuid,p_key uuid default null,p_action text default null,p_values jsonb default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public, game_private as $$
<<admin_operation>>
declare
  result jsonb;
  input jsonb;
  previous jsonb;
  existing game_private.diamond_spin_admin_operations%rowtype;
  settings game_private.diamond_spin_settings%rowtype;
  campaign game_private.diamond_spin_promotions%rowtype;
  recipient uuid;
  recipients uuid[];
  amount bigint;
  total integer;
  state text;
  launch timestamptz;
  requested_version integer;
  reason text;
begin
  perform game_private.diamond_spin_admin_guard(p_actor);
  if p_action is null then
    return jsonb_build_object(
      'reconciled',game_private.stake_reconciled() and game_private.diamond_flip_reconciled(),
      'legacy',(select jsonb_build_object('equity',p.equity::text,'protected',p.claimable::text,
        'pending',p.withdrawals::text,'unstakeErrors',(select count(*) from public.diamond_flip_withdrawals where last_error is not null),
        'pnl',(select coalesce(sum(equity_delta),0)::text from public.diamond_flip_ledger where event_type='settlement'))
        from public.diamond_flip_pool p where id=1),
      'settings',(select to_jsonb(s)||jsonb_build_object('revision',revision::text) from game_private.diamond_spin_settings s where id),
      'pools',(select jsonb_agg(jsonb_build_object('id',id,'title',title,'equity',equity::text,
        'exposure',exposure::text,'capacity',(equity/2-exposure)::text,'protected',protected::text,'pending',pending::text,
        'pnl',(select coalesce(sum(equity_delta),0)::text from game_private.stake_ledger l where l.pool_id=p.id and l.event='pnl')))
        from game_private.stake_pools p),
      'games',(select jsonb_agg(jsonb_build_object('id',g.id,'general',a.general::text,'independent',a.independent::text,
        'liquidity',(a.general::numeric+a.independent)::text,'exposure',a.exposure::text,
        'capacity',greatest(0,div(a.general::numeric+a.independent,2)-a.exposure)::text,'generalEnabled',g.general_enabled,
        'generalWeight',g.general_weight))
        from game_private.stake_games g left join game_private.stake_pools p on p.id=g.pool_id
        cross join public.diamond_flip_pool f
        cross join lateral (select game_private.stake_general_allocation(g.id) general,
          coalesce(p.equity,f.equity) independent,coalesce(p.exposure,f.exposure)::numeric
          + coalesce((select sum(general_risk) from game_private.stake_fundings where game_id=g.id and settled_at is null),0) exposure) a
        where f.id=1),
      'promotions',(select coalesce(jsonb_agg(to_jsonb(t)||jsonb_build_object('denomination',denomination::text)
        order by created_at desc),'[]'::jsonb) from
        (select * from game_private.diamond_spin_promotions order by created_at desc limit 50) t),
      'stats',(select jsonb_build_object('spins',count(*),'burned',coalesce(sum(fee),0)::text,'paidWagered',
        coalesce(sum(wager) filter(where kind='paid'),0)::text,'grossPayout',coalesce(sum(gross),0)::text,
        'playerCredit',coalesce(sum(player_credit),0)::text,'pnl',coalesce(sum(pnl),0)::text)
        from game_private.diamond_spin_results),
      'outstanding',(select jsonb_build_object('admin',count(*) filter(where source='admin'),
        'promotion',count(*) filter(where source='promotion')) from game_private.diamond_spin_entitlements where redeemed_at is null),
      'redemptions',(select coalesce(jsonb_agg(to_jsonb(t) order by created_at desc),'[]'::jsonb) from (
        select r.id,r.user_id,e.source,e.source_id,r.wager::text,r.player_credit::text,r.fee::text,r.matches,r.created_at
        from game_private.diamond_spin_results r join game_private.diamond_spin_entitlements e on e.id=r.entitlement_id
        where e.source in ('admin','promotion') order by r.created_at desc limit 50) t),
      'claims',(select coalesce(jsonb_agg(to_jsonb(t) order by created_at desc),'[]'::jsonb) from (
        select promotion_id,user_id,outcome,created_at from game_private.diamond_spin_promotion_events
        order by created_at desc limit 50) t),
      'audit',(select coalesce(jsonb_agg(to_jsonb(t) order by created_at desc),'[]'::jsonb) from (
        select a.actor_user_id,a.action_type,a.target_id,a.reason,a.new_values,a.created_at from public.admin_audit_logs a
        where action_type like 'diamond_spin_%' order by created_at desc limit 50) t)
    );
  end if;

  if p_key is null or jsonb_typeof(p_values) is distinct from 'object'
    or p_action not in ('grant','promotion','toggle','settings','funding') then raise exception 'Invalid Spin admin request'; end if;
  perform pg_advisory_xact_lock(hashtextextended('diamond-spin-admin:'||p_actor::text,0));
  input := jsonb_build_object('action',p_action,'values',p_values);
  select * into existing from game_private.diamond_spin_admin_operations where actor_id=p_actor and request_id=p_key;
  if found then
    if existing.request<>input then raise exception 'Idempotency key conflict'; end if;
    return existing.result;
  end if;

  if p_action in ('grant','promotion') then
    amount := (p_values->>'denomination')::bigint;
    total := (p_values->>'spins')::integer;
    if amount is null or amount not between 10 and 1000000000000 or amount%10<>0
      or total is null or total not between 1 and 100 then raise exception 'Invalid free spin grant'; end if;
  end if;

  if p_action='grant' then
    if jsonb_typeof(p_values->'users') is distinct from 'array'
      or jsonb_array_length(p_values->'users') not between 1 and 100 then raise exception 'Invalid grant recipients'; end if;
    select array_agg(distinct value::uuid order by value::uuid) into recipients
      from jsonb_array_elements_text(p_values->'users');
    if cardinality(recipients)<>jsonb_array_length(p_values->'users') then raise exception 'Duplicate grant recipients'; end if;
    foreach recipient in array recipients loop
      if not game_private.diamond_spin_promotion_eligible(recipient,'verified') then raise exception 'Verified grant recipients required'; end if;
      insert into game_private.diamond_spin_entitlements(user_id,kind,denomination,source,source_id,ordinal)
        select recipient,'free',amount,'admin',p_key,i from generate_series(1,total) i;
      insert into public.user_notifications(recipient_user_id,title,message)
        values(recipient,'Complimentary Diamond Spin','You received '||total||' free spin(s) worth '||amount||' Diamonds each.');
    end loop;
    result := jsonb_build_object('id',p_key,'users',recipients,'perUser',total,'denomination',amount::text,
      'granted',total*cardinality(recipients));
  elsif p_action='promotion' then
    if (p_values->>'endsAt')::timestamptz<=clock_timestamp() then raise exception 'Promotion end must be in the future'; end if;
    insert into game_private.diamond_spin_promotions(actor_id,title,description,capacity,spins,
      denomination,starts_at,ends_at,eligibility,enabled)
      values(p_actor,p_values->>'title',p_values->>'description',(p_values->>'capacity')::integer,total,
        amount,(p_values->>'startsAt')::timestamptz,(p_values->>'endsAt')::timestamptz,
        coalesce(p_values->>'eligibility','verified'),coalesce((p_values->>'enabled')::boolean,true)) returning * into campaign;
    result := to_jsonb(campaign)||jsonb_build_object('denomination',amount::text);
  elsif p_action='toggle' then
    select * into campaign from game_private.diamond_spin_promotions where id=(p_values->>'id')::uuid for update;
    if not found then raise exception 'Promotion unavailable'; end if;
    previous := to_jsonb(campaign);
    update game_private.diamond_spin_promotions set enabled=(p_values->>'enabled')::boolean
      where id=campaign.id returning * into campaign;
    result := to_jsonb(campaign)||jsonb_build_object('denomination',campaign.denomination::text);
  elsif p_action='settings' then
    perform 1 from game_private.stake_pools where id='general' for update;
    select * into settings from game_private.diamond_spin_settings where id for update;
    if (p_values->>'revision')::bigint is distinct from settings.revision then raise exception 'Spin settings changed'; end if;
    previous := to_jsonb(settings);
    state := p_values->>'state';
    launch := (p_values->>'launchAt')::timestamptz;
    if state<>'coming_soon' then launch := null; end if;
    requested_version := coalesce((p_values->>'modelVersion')::integer,settings.model_version);
    reason := btrim(p_values->>'reason');
    if state is null or state not in ('active','paused','coming_soon') or
      (state='coming_soon' and (launch is null or launch<=clock_timestamp()))
      or reason is null or length(reason) not between 8 and 500 then raise exception 'Invalid Spin settings'; end if;
    if state <> 'paused' and not exists (
      select 1 from public.subscription_reward_policy_activation a
      join public.membership_reward_policy_eligible_versions v on v.plan_id='free'
      where a.singleton and a.effective_at <= coalesce(launch,clock_timestamp())
        and v.effective_at <= coalesce(launch,clock_timestamp())
    ) then raise exception 'Activate the chat reward policy before launching Diamond Spin'; end if;
    update game_private.diamond_spin_settings s set state=admin_operation.state,
      launch_at=case when admin_operation.state='coming_soon' then launch end,
      model_version=requested_version,revision=revision+1 where id returning * into settings;
    result := to_jsonb(settings)||jsonb_build_object('id','settings','revision',settings.revision::text);
  else
    if p_values->>'game'='diamond_flip' then
      perform 1 from public.diamond_flip_pool where id=1 for update;
    end if;
    perform 1 from game_private.stake_pools where id='general' for update;
    reason := btrim(p_values->>'reason');
    if reason is null or length(reason) not between 8 and 500 then raise exception 'Invalid Stake funding settings'; end if;
    select to_jsonb(g) into previous from game_private.stake_games g where id=p_values->>'game';
    if not found then raise exception 'Invalid Stake game'; end if;
    update game_private.stake_games g set general_enabled=(p_values->>'enabled')::boolean,
      general_weight=(p_values->>'weight')::integer
      where id=p_values->>'game' returning to_jsonb(g) into result;
    if result->>'id'='diamond_flip' and (result->>'general_enabled')::boolean then
      update public.diamond_flip_config set claim_fee_bps=1000,claim_fee_version=gen_random_uuid(),
        revision=revision+1,updated_at=clock_timestamp() where id=1 and claim_fee_bps<>1000;
      if found then result := result || jsonb_build_object('claimFeeBps',1000); end if;
    end if;
  end if;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values)
    values(p_actor,'super_admin','diamond_spin_'||p_action,'diamond_spin',result->>'id',
      coalesce(reason,'Diamond Spin '||p_action),previous,result);
  insert into game_private.diamond_spin_admin_operations values (p_actor,p_key,input,result,clock_timestamp());
  return result;
end
$$;

insert into public.earn_activities(id,activity_type,display_name,description,enabled,route)
  values('diamond_spin','game','Diamond Spin','Spin. Match. Win.',false,'/earn-more/diamond-spin');

create function game_private.stake_flip_claim_fee_guard()
returns trigger language plpgsql set search_path = pg_catalog, game_private as $$
begin
  if new.claim_fee_bps<>1000 and exists(select 1 from game_private.stake_games
    where id='diamond_flip' and general_enabled) then raise exception using message = 'Diamond Flip Stake claims burn 10%'; end if;
  return new;
end
$$;
create trigger stake_flip_claim_fee before update of claim_fee_bps on public.diamond_flip_config
for each row execute function game_private.stake_flip_claim_fee_guard();

create function public.diamond_spin_availability()
returns jsonb language sql stable security definer set search_path = pg_catalog, game_private as $$
  select jsonb_build_object('state',case when game_private.diamond_spin_active() then 'active' else state end,
    'launchAt',launch_at) from game_private.diamond_spin_settings where id
$$;

revoke all on game_private.diamond_spin_promotions, game_private.diamond_spin_promotion_claims,
  game_private.diamond_spin_admin_operations, game_private.diamond_spin_promotion_events from public,anon,authenticated,service_role;
revoke all on function game_private.diamond_spin_admin_guard(uuid),
  game_private.diamond_spin_promotion_eligible(uuid,text), game_private.stake_flip_claim_fee_guard(), public.diamond_spin_claim_promotion(uuid,uuid,boolean),
  public.diamond_spin_promotions(uuid), public.diamond_spin_admin_search(uuid,text),
  public.diamond_spin_admin(uuid,uuid,text,jsonb), public.diamond_spin_availability()
  from public,anon,authenticated,service_role;
grant execute on function public.diamond_spin_claim_promotion(uuid,uuid,boolean), public.diamond_spin_promotions(uuid),
  public.diamond_spin_admin_search(uuid,text), public.diamond_spin_admin(uuid,uuid,text,jsonb),
  public.diamond_spin_availability() to service_role;
alter table game_private.diamond_spin_promotions enable row level security;
alter table game_private.diamond_spin_promotion_claims enable row level security;
alter table game_private.diamond_spin_promotion_events enable row level security;
alter table game_private.diamond_spin_admin_operations enable row level security;
notify pgrst, 'reload schema';

commit;
