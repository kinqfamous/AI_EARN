-- Additive earning campaigns. Apply manually to staging after disposable tests.
begin;
create schema if not exists campaign_private;
revoke all on schema campaign_private from public,anon,authenticated,service_role;
create sequence public.quest_number_seq;
create table public.earning_campaigns (
 id uuid primary key default gen_random_uuid(), kind text not null check(kind in ('task','quest','community')),
 quest_number bigint unique, title text not null check(length(title) between 3 and 120),
 description text not null check(length(description) between 3 and 4000 and description !~ '</?[A-Za-z][^>]*>'), instructions text not null default '' check(length(instructions)<=8000 and instructions !~ '</?[A-Za-z][^>]*>'),
 category text not null default 'custom_manual', destination_url text,
 audience text not null default 'everyone' check(audience in ('everyone','subscribers')),
 status text not null default 'draft' check(status in ('draft','pending_review','open','closed','rejected')),
 hidden boolean not null default false, archived boolean not null default false, deleted_at timestamptz,
 creator_id uuid not null references auth.users(id) on delete restrict,
 mint_actor uuid references auth.users(id) on delete restrict,
 first_opened_at timestamptz, ends_at timestamptz, created_at timestamptz not null default clock_timestamp(),
 max_participants integer check(max_participants between 1 and 100000), max_per_user bigint not null check(max_per_user between 1 and 1000000000),
 budget bigint check(budget between 1 and 1000000000), entitled bigint not null default 0 check(entitled>=0),
 check(budget is null or entitled<=budget), check((kind='quest')=(quest_number is not null)),
 check(destination_url is null or destination_url ~ '^https://[^[:space:]]+$')
);
create table public.earning_requirements (
 id uuid primary key default gen_random_uuid(), campaign_id uuid not null references public.earning_campaigns(id) on delete restrict,
 position integer not null check(position>=0), title text not null check(length(title) between 3 and 160),
 type text not null check(type in ('subscription_purchase','referral_milestone','social_submission','custom_manual','internal_chat')),
 reward bigint not null check(reward between 1 and 1000000000), config jsonb not null default '{}',
 unique(campaign_id,position), unique(id,campaign_id)
);
create table public.earning_versions (
 id uuid primary key default gen_random_uuid(), campaign_id uuid not null references public.earning_campaigns(id) on delete restrict,
 actor_id uuid not null references auth.users(id), configuration jsonb not null, created_at timestamptz not null default clock_timestamp()
);
create table public.earning_windows (
 id uuid primary key default gen_random_uuid(), campaign_id uuid not null references public.earning_campaigns(id) on delete restrict,
 opened_at timestamptz not null default clock_timestamp(), closed_at timestamptz, check(closed_at is null or closed_at>=opened_at)
);
create unique index earning_one_open_window on public.earning_windows(campaign_id) where closed_at is null;
create table public.earning_participations (
 campaign_id uuid not null references public.earning_campaigns(id) on delete restrict, user_id uuid not null references auth.users(id) on delete restrict,
 joined_at timestamptz not null default clock_timestamp(), reserved_until timestamptz,
 primary key(campaign_id,user_id)
);
create table public.earning_progress (
 requirement_id uuid not null references public.earning_requirements(id) on delete restrict, user_id uuid not null references auth.users(id),
 current_value bigint not null default 0, updated_at timestamptz not null default clock_timestamp(), primary key(requirement_id,user_id)
);
create table public.earning_submissions (
 id uuid primary key default gen_random_uuid(), campaign_id uuid not null, requirement_id uuid not null,
 user_id uuid not null references auth.users(id) on delete restrict, proof jsonb not null,
 proof_key text, status text not null default 'pending' check(status in ('pending','clarification','unverifiable','approved','rejected','disputed')),
 submitted_at timestamptz not null default clock_timestamp(), reason text,
 foreign key(requirement_id,campaign_id) references public.earning_requirements(id,campaign_id) on delete restrict,
 foreign key(campaign_id,user_id) references public.earning_participations(campaign_id,user_id) on delete restrict,
 unique(requirement_id,user_id), unique(campaign_id,proof_key)
);
create table public.earning_reviews (
 id uuid primary key default gen_random_uuid(), submission_id uuid not null references public.earning_submissions(id) on delete restrict,
 actor_id uuid not null references auth.users(id), decision text not null, reason text, proof_snapshot jsonb not null,
 created_at timestamptz not null default clock_timestamp()
);
create table public.earning_entitlements (
 id uuid primary key default gen_random_uuid(), campaign_id uuid not null, requirement_id uuid not null,
 user_id uuid not null references auth.users(id) on delete restrict, amount bigint not null check(amount>0),
 source_key text not null, qualified_at timestamptz not null, created_at timestamptz not null default clock_timestamp(),
 foreign key(requirement_id,campaign_id) references public.earning_requirements(id,campaign_id) on delete restrict,
 foreign key(campaign_id,user_id) references public.earning_participations(campaign_id,user_id) on delete restrict,
 unique(requirement_id,user_id,source_key)
);
create table public.earning_claims (
 entitlement_id uuid primary key references public.earning_entitlements(id) on delete restrict,
 adjustment_id uuid unique references public.admin_reward_adjustments(id) on delete restrict,
 claimed_at timestamptz not null default clock_timestamp()
);
create table public.community_pricing (
 id bigint generated always as identity primary key, enabled boolean not null default false,
 fee_bps integer not null check(fee_bps between 0 and 9999), packages jsonb not null,
 minimum_reward bigint not null default 5 check(minimum_reward between 1 and 1000000), moderator_reviews boolean not null default true,
 allowed_types text[] not null default array['sponsored_post','independent_review','community_feedback'],
 policy_authorization text, min_participants integer not null check(min_participants>0),
 max_participants integer not null check(max_participants>=min_participants and max_participants<=100000),
 durations integer[] not null, max_funding bigint not null check(max_funding between 1 and 1000000000),
 platform_user_id uuid references auth.users(id) on delete restrict,
 actor_id uuid references auth.users(id), created_at timestamptz not null default clock_timestamp(),
 check(not enabled or platform_user_id is not null),
 check(not (allowed_types && array['follow','like','repost','comment','quote']) or coalesce(length(btrim(policy_authorization)),0)>=20)
);
insert into public.community_pricing(fee_bps,packages,min_participants,max_participants,durations,max_funding)
values(3000,'[{"id":"basic","name":"Basic","reward":5,"requirements":"Original disclosed sponsored post or independent community feedback","enabled":true},{"id":"extended","name":"Extended","reward":10,"requirements":"Detailed original review or substantive feedback with disclosure","enabled":true}]',1,1000,array[24,48,72,168],1000000);
create table public.community_funding (
 campaign_id uuid primary key references public.earning_campaigns(id) on delete restrict,
 pricing_id bigint not null references public.community_pricing(id) on delete restrict, snapshot jsonb not null,
 package_id text not null, duration_hours integer not null check(duration_hours between 1 and 8760),
 quantity integer not null check(quantity>0), reward bigint not null check(reward>0),
 budget bigint not null check(budget>0), fee bigint not null check(fee>=0), total bigint not null check(total=budget+fee),
 escrow bigint not null default 0 check(escrow>=0), paid bigint not null default 0 check(paid>=0),
 refunded bigint not null default 0 check(refunded>=0), fee_refunded bigint not null default 0 check(fee_refunded>=0 and fee_refunded<=fee),
 funded_at timestamptz, activated_at timestamptz, platform_user_id uuid not null references auth.users(id),
 check(budget=quantity*reward), check(escrow+paid+refunded<=total)
);
create table public.community_transfers (
 id uuid primary key default gen_random_uuid(), campaign_id uuid not null references public.community_funding(campaign_id) on delete restrict,
 operation_key text not null unique, event text not null check(event in ('fund','fee','payout','refund','fee_refund')),
 user_id uuid not null references auth.users(id), counterparty_id uuid references auth.users(id),
 amount bigint not null check(amount>0), available_delta bigint not null, reserved_delta bigint not null,
 counterparty_available_delta bigint not null default 0, check(available_delta+reserved_delta+counterparty_available_delta=0),
 actor_id uuid not null references auth.users(id), reason text not null,
 created_at timestamptz not null default clock_timestamp()
);
create table public.community_refund_requests (
 campaign_id uuid primary key references public.community_funding(campaign_id) on delete restrict,
 requested_at timestamptz not null default clock_timestamp(), resolved_at timestamptz, reason text not null
);
create index earning_campaign_discovery on public.earning_campaigns(kind,created_at desc) where deleted_at is null and not hidden and not archived;
create index earning_campaign_creator_time on public.earning_campaigns(creator_id,created_at desc);
create index earning_submissions_queue on public.earning_submissions(status,submitted_at,id);
create index earning_entitlements_owner on public.earning_entitlements(user_id,campaign_id);
create index earning_participations_owner on public.earning_participations(user_id,campaign_id);
create index community_transfers_campaign on public.community_transfers(campaign_id,created_at);
create index community_transfers_reservations on public.community_transfers(user_id) include(reserved_delta);
create index earning_windows_campaign on public.earning_windows(campaign_id,opened_at);
create index earning_requirements_campaign on public.earning_requirements(campaign_id);
create index campaign_purchase_qualification on public.crypto_payments(user_id,block_time) where status='approved';
create index campaign_chat_qualification on public.chat_reward_requests(user_id,completed_at) where status='completed' and reward_diamonds>0;

-- No browser table grants; all reads are explicitly scoped by RPC. No direct financial writes for service_role.
do $$ declare t text; begin
 foreach t in array array['earning_campaigns','earning_requirements','earning_versions','earning_windows','earning_participations','earning_progress','earning_submissions','earning_reviews','earning_entitlements','earning_claims','community_pricing','community_funding','community_transfers','community_refund_requests'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
  execute format('grant select on public.%I to service_role',t);
 end loop;
 foreach t in array array['earning_versions','earning_reviews','earning_entitlements','earning_claims','community_transfers','community_pricing'] loop
  execute format('create trigger campaign_immutable before update or delete on public.%I for each row execute function public.prevent_admin_audit_mutation()',t);
 end loop;
end $$;

create function campaign_private.gate(p_actor uuid,p_staff boolean default false,p_admin boolean default false) returns void
language plpgsql set search_path=pg_catalog,public as $$ begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if p_actor is null or public.admin_user_is_restricted(p_actor) then raise exception 'Account restricted'; end if;
 if p_staff and not exists(select 1 from public.admin_staff_roles where user_id=p_actor and (not p_admin or role='super_admin')) then raise exception 'Staff permission required'; end if;
end $$;
create function campaign_private.audit(p_actor uuid,p_campaign uuid,p_action text,p_values jsonb default '{}') returns void
language sql set search_path=pg_catalog,public as $$
 insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,new_values)
 values(p_actor,coalesce((select role from public.admin_staff_roles where user_id=p_actor),'user'),p_action,'earning_campaign',p_campaign::text,p_action,p_values);
$$;
create function campaign_private.accepting(c public.earning_campaigns) returns boolean language sql volatile as $$
 select c.status='open' and c.deleted_at is null and not c.archived and (c.ends_at is null or c.ends_at>clock_timestamp());
$$;
create function campaign_private.eligible(c public.earning_campaigns,u uuid,t timestamptz) returns boolean
language sql stable set search_path=pg_catalog,public as $$
 select not public.admin_user_is_restricted(u) and (c.audience='everyone' or exists(
  select 1 from public.user_subscriptions where user_id=u and plan_id<>'free' and activated_at<=t and expires_at>t and status in ('active','expired')));
$$;
create function campaign_private.in_window(c public.earning_campaigns,t timestamptz) returns boolean
language sql stable set search_path=pg_catalog,public as $$
 select t>=c.first_opened_at and (c.ends_at is null or t<c.ends_at) and exists(
 select 1 from public.earning_windows where campaign_id=c.id and t>=opened_at and (closed_at is null or t<closed_at));
$$;
create function campaign_private.entitle(c public.earning_campaigns,r public.earning_requirements,u uuid,target bigint,source text,t timestamptz) returns void
language plpgsql set search_path=pg_catalog,public as $$
declare prior bigint; total_user bigint; delta bigint; begin
 select coalesce(sum(amount),0) into prior from public.earning_entitlements where requirement_id=r.id and user_id=u;
 delta:=least(target,r.reward)-prior; if delta<=0 then return; end if;
 select coalesce(sum(amount),0) into total_user from public.earning_entitlements where campaign_id=c.id and user_id=u;
 if total_user+delta>c.max_per_user then raise exception 'Participant reward cap exceeded'; end if;
 update public.earning_campaigns set entitled=entitled+delta where id=c.id and (budget is null or entitled+delta<=budget);
 if not found then raise exception 'Campaign budget exhausted'; end if;
 insert into public.earning_entitlements(campaign_id,requirement_id,user_id,amount,source_key,qualified_at)
 values(c.id,r.id,u,delta,source,t);
 insert into public.user_notifications(recipient_user_id,title,message) values(u,'Reward available',c.title||': '||delta||' diamonds are available to claim.');
end $$;

-- Authoritative historical checks allow timely completed work to qualify after expiry.
create function campaign_private.qualify(c public.earning_campaigns,u uuid) returns void
language plpgsql set search_path=pg_catalog,public as $$
declare r public.earning_requirements; n bigint; t timestamptz; e record; best bigint;
begin
 if c.kind='community' or c.first_opened_at is null then return; end if;
 for r in select * from public.earning_requirements where campaign_id=c.id order by position loop
 n:=0; t:=null;
 if r.type='subscription_purchase' then
  best:=0;
  for e in select p.signature,p.block_time,p.reviewed_at,i.plan_id from public.crypto_payments p join public.payment_intents i on i.id=p.intent_id
   where p.user_id=u and i.user_id=u and p.status='approved' and i.status='approved' and p.block_time is not null and p.reviewed_at is not null
   and p.block_time>=c.first_opened_at and p.block_time<=clock_timestamp() loop
   if campaign_private.in_window(c,e.block_time) and campaign_private.in_window(c,e.reviewed_at)
    and campaign_private.eligible(c,u,e.reviewed_at) then
    n:=coalesce((r.config->'plan_rewards'->>e.plan_id)::bigint,0);
    if n>best then best:=n; t:=e.reviewed_at; end if;
   end if;
  end loop;
  if best>0 then perform campaign_private.entitle(c,r,u,best,'tier:'||best,t); end if;
  n:=best;
 elsif r.type='referral_milestone' then
  select count(*),max(q.done_at) into n,t from (
   select rel.referred_user_id,greatest(rel.attributed_at,a.created_at,a.email_confirmed_at,min(ch.completed_at)) done_at
   from public.referral_relationships rel join auth.users a on a.id=rel.referred_user_id
   join public.chat_reward_requests ch on ch.user_id=a.id and ch.status='completed' and ch.reward_diamonds>0 and ch.completed_at>=c.first_opened_at
   where rel.referrer_user_id=u and rel.referred_user_id<>u and rel.status='active'
    and a.created_at>=c.first_opened_at and a.email_confirmed_at>=c.first_opened_at and rel.attributed_at>=c.first_opened_at
    and not public.admin_user_is_restricted(a.id)
   group by rel.referred_user_id,rel.attributed_at,a.created_at,a.email_confirmed_at
  ) q where campaign_private.in_window(c,q.done_at) and campaign_private.eligible(c,u,q.done_at);
  if n>=coalesce((r.config->>'target')::bigint,5) then perform campaign_private.entitle(c,r,u,r.reward,'milestone',t); end if;
 elsif r.type='internal_chat' then
  select min(completed_at) into t from public.chat_reward_requests where user_id=u and status='completed' and reward_diamonds>0
   and campaign_private.in_window(c,completed_at) and campaign_private.eligible(c,u,completed_at);
  if t is not null then n:=1; perform campaign_private.entitle(c,r,u,r.reward,'internal_chat',t); end if;
 end if;
 insert into public.earning_progress(requirement_id,user_id,current_value) values(r.id,u,n)
 on conflict(requirement_id,user_id) do update set current_value=excluded.current_value,updated_at=clock_timestamp();
 end loop;
end $$;

create function campaign_private.transfer(c public.earning_campaigns,f public.community_funding,p_actor uuid,p_event text,p_key text,p_to uuid,p_amount bigint,p_reason text) returns void
language plpgsql set search_path=pg_catalog,public as $$
begin
 if exists(select 1 from public.community_transfers where operation_key=p_key) then
  if not exists(select 1 from public.community_transfers where operation_key=p_key and campaign_id=c.id and event=p_event and amount=p_amount and actor_id=p_actor and reason=p_reason) then raise exception 'Idempotency key conflict'; end if;
  return;
 end if;
 if p_amount<=0 or p_to is null then raise exception 'Invalid transfer'; end if;
 -- Stable wallet order avoids creator/participant/treasury deadlocks.
 insert into public.diamond_wallets(user_id) values(c.creator_id),(p_to) on conflict do nothing;
 perform 1 from public.diamond_wallets where user_id in(c.creator_id,p_to) order by user_id for update;
 if p_event='fund' then
  update public.diamond_wallets set available_diamonds=available_diamonds-p_amount,reserved_diamonds=reserved_diamonds+p_amount,updated_at=clock_timestamp()
   where user_id=c.creator_id and available_diamonds>=p_amount;
  if not found then raise exception 'Insufficient available diamonds'; end if;
  update public.community_funding set escrow=escrow+p_amount,funded_at=clock_timestamp() where campaign_id=c.id;
  insert into public.community_transfers(campaign_id,operation_key,event,user_id,amount,available_delta,reserved_delta,actor_id,reason)
  values(c.id,p_key,p_event,c.creator_id,p_amount,-p_amount,p_amount,p_actor,p_reason);
 elsif p_event='fee_refund' then
  update public.diamond_wallets set available_diamonds=available_diamonds-p_amount,updated_at=clock_timestamp()
   where user_id=f.platform_user_id and available_diamonds>=p_amount;
  if not found then raise exception 'Insufficient platform funds'; end if;
  update public.diamond_wallets set available_diamonds=available_diamonds+p_amount,updated_at=clock_timestamp() where user_id=c.creator_id;
  update public.community_funding set fee_refunded=fee_refunded+p_amount where campaign_id=c.id and fee_refunded+p_amount<=fee;
  if not found then raise exception 'Fee refund exceeds fee'; end if;
  insert into public.community_transfers(campaign_id,operation_key,event,user_id,counterparty_id,amount,available_delta,reserved_delta,counterparty_available_delta,actor_id,reason)
  values(c.id,p_key,p_event,c.creator_id,f.platform_user_id,p_amount,p_amount,0,-p_amount,p_actor,p_reason);
 else
  update public.community_funding set escrow=escrow-p_amount,paid=paid+case when p_event='payout' then p_amount else 0 end,
    refunded=refunded+case when p_event='refund' then p_amount else 0 end where campaign_id=c.id and escrow>=p_amount;
  if not found then raise exception 'Insufficient escrow'; end if;
  update public.diamond_wallets set reserved_diamonds=reserved_diamonds-p_amount,updated_at=clock_timestamp() where user_id=c.creator_id and reserved_diamonds>=p_amount;
  if not found then raise exception 'Escrow reconciliation failed'; end if;
  update public.diamond_wallets set available_diamonds=available_diamonds+p_amount,updated_at=clock_timestamp() where user_id=p_to;
  insert into public.community_transfers(campaign_id,operation_key,event,user_id,counterparty_id,amount,available_delta,reserved_delta,counterparty_available_delta,actor_id,reason)
  values(c.id,p_key,p_event,c.creator_id,p_to,p_amount,case when p_to=c.creator_id then p_amount else 0 end,-p_amount,case when p_to=c.creator_id then 0 else p_amount end,p_actor,p_reason);
 end if;
 perform campaign_private.audit(p_actor,c.id,'community_'||p_event,jsonb_build_object('amount',p_amount,'operation',p_key,'reason',p_reason));
end $$;

create function public.earning_command(p_actor uuid,p_action text,p_id uuid default null,p_values jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_c public.earning_campaigns; v_r public.earning_requirements; v_f public.community_funding; pr public.community_pricing;
 v_s public.earning_submissions; v_e public.earning_entitlements; v jsonb; pkg jsonb; item jsonb;
 n bigint; b bigint; v_total bigint; cap bigint; pos integer; ident uuid; ts timestamptz:=clock_timestamp(); v_reason text:=left(coalesce(p_values->>'reason',''),1000);
 staff boolean; administrator boolean; v_proof_key text; target_status text;
begin
 perform campaign_private.gate(p_actor);
 select exists(select 1 from public.admin_staff_roles where user_id=p_actor),exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') into staff,administrator;
 if p_action='pricing' then
  perform campaign_private.gate(p_actor,true,true);
  select * into pr from public.community_pricing order by id desc limit 1 for update;
  v:=p_values;
  if jsonb_typeof(v->'packages')<>'array' or jsonb_array_length(v->'packages') not between 1 and 20 then raise exception 'Invalid packages'; end if;
  for item in select * from jsonb_array_elements(v->'packages') loop
   if coalesce(item->>'id','') !~ '^[a-z0-9_]{1,40}$' or coalesce((item->>'reward')::bigint,0) not between 1 and 1000000 or (item->>'reward')::bigint<coalesce((v->>'minimum_reward')::bigint,pr.minimum_reward) or length(coalesce(item->>'requirements',''))<3 then raise exception 'Invalid package'; end if;
  end loop;
  for item in select * from jsonb_array_elements(v->'packages') loop
   if item ? 'proof_fields' and (jsonb_typeof(item->'proof_fields') is distinct from 'array' or jsonb_array_length(item->'proof_fields') not between 1 and 5) then raise exception 'Invalid package proof fields'; end if;
   if exists(select 1 from jsonb_array_elements_text(coalesce(item->'proof_fields','[]')) x where x not in ('public_url','x_post_url','x_username','response','confirmation')) then raise exception 'Unsupported proof field'; end if;
  end loop;
  if exists(select 1 from jsonb_array_elements(v->'packages') x group by x->>'id' having count(*)>1) then raise exception 'Duplicate package'; end if;
  if exists(select 1 from jsonb_array_elements_text(v->'durations') x where x::integer not between 1 and 8760) or jsonb_array_length(v->'durations')=0 then raise exception 'Invalid durations'; end if;
  if exists(select 1 from jsonb_array_elements_text(v->'allowed_types') x where x not in ('sponsored_post','independent_review','community_feedback','follow','like','repost','comment','quote')) then raise exception 'Unsupported category'; end if;
  insert into public.community_pricing(enabled,fee_bps,packages,minimum_reward,moderator_reviews,allowed_types,policy_authorization,min_participants,max_participants,durations,max_funding,platform_user_id,actor_id)
  values(coalesce((v->>'enabled')::boolean,false),(v->>'fee_bps')::integer,v->'packages',coalesce((v->>'minimum_reward')::bigint,pr.minimum_reward),coalesce((v->>'moderator_reviews')::boolean,pr.moderator_reviews),array(select jsonb_array_elements_text(v->'allowed_types')),v->>'policy_authorization',
   (v->>'min_participants')::integer,(v->>'max_participants')::integer,array(select jsonb_array_elements_text(v->'durations')::integer),(v->>'max_funding')::bigint,(v->>'platform_user_id')::uuid,p_actor) returning * into pr;
  perform campaign_private.audit(p_actor,null,'community_pricing',to_jsonb(pr)); return to_jsonb(pr);
 end if;
 if p_action in ('create_task','create_quest','edit','community_quote') then
  v:=p_values;
  if p_action<>'community_quote' then perform campaign_private.gate(p_actor,true,true); end if;
  if p_action='edit' then
   select * into v_c from public.earning_campaigns where id=p_id for update;
   if not found or v_c.status<>'draft' or v_c.first_opened_at is not null or v_c.kind='community' then raise exception 'Only unpublished drafts can be edited'; end if;
   if exists(select 1 from public.earning_participations where campaign_id=v_c.id) then raise exception 'Draft has dependencies'; end if;
   delete from public.earning_requirements where campaign_id=v_c.id;
   update public.earning_campaigns set title=v->>'title',description=v->>'description',instructions=coalesce(v->>'instructions',''),destination_url=nullif(v->>'destination_url',''),
    category=coalesce(v->>'category','general'),hidden=coalesce((v->>'hidden')::boolean,false),audience=v->>'audience',max_per_user=(v->>'max_per_user')::bigint,budget=(v->>'budget')::bigint,max_participants=(v->>'max_participants')::integer,ends_at=(v->>'ends_at')::timestamptz where id=v_c.id returning * into v_c;
  else
   if p_action='community_quote' then
    perform pg_advisory_xact_lock(hashtextextended('community-quote:'||p_actor,0));
    if (select count(*) from public.earning_campaigns where creator_id=p_actor and kind='community' and created_at>clock_timestamp()-interval '1 hour')>=20 then raise exception 'Community quote limit reached'; end if;
    select * into pr from public.community_pricing order by id desc limit 1 for share;
    if not pr.enabled then raise exception 'Community funding is not enabled'; end if;
    if not (v->>'category'=any(pr.allowed_types)) then raise exception 'Category requires authorization'; end if;
    select x into pkg from jsonb_array_elements(pr.packages) x where x->>'id'=v->>'package_id' and (x->>'enabled')::boolean;
    if pkg is null then raise exception 'Package unavailable'; end if;
    n:=(v->>'quantity')::bigint;
    if n not between pr.min_participants and pr.max_participants or not ((v->>'duration_hours')::integer=any(pr.durations)) then raise exception 'Invalid campaign quantity or duration'; end if;
    b:=n*(pkg->>'reward')::bigint; v_total:=(b*10000+9999-pr.fee_bps)/(10000-pr.fee_bps);
    if v_total>pr.max_funding then raise exception 'Funding limit exceeded'; end if;
    if lower(v->>'title') ~ '(^|[^a-z])(official|ai earn|aiearn)([^a-z]|$)' then raise exception 'Choose a community title without official impersonation'; end if;
    v:=v||jsonb_build_object('audience','everyone','max_per_user',pkg->'reward','max_participants',n,'budget',b,'ends_at',null);
   end if;
   insert into public.earning_campaigns(kind,quest_number,title,description,instructions,category,destination_url,audience,creator_id,mint_actor,max_per_user,budget,max_participants,ends_at)
   values(case p_action when 'community_quote' then 'community' when 'create_quest' then 'quest' else 'task' end,
    case when p_action='create_quest' then nextval('public.quest_number_seq') end,v->>'title',v->>'description',coalesce(v->>'instructions',''),coalesce(v->>'category','custom_manual'),nullif(v->>'destination_url',''),
    coalesce(v->>'audience','everyone'),p_actor,case when p_action<>'community_quote' then p_actor end,(v->>'max_per_user')::bigint,(v->>'budget')::bigint,(v->>'max_participants')::integer,(v->>'ends_at')::timestamptz) returning * into v_c;
  end if;
  update public.earning_campaigns set hidden=coalesce((v->>'hidden')::boolean,false) where id=v_c.id returning * into v_c;
  if p_action='community_quote' then
   insert into public.community_funding(campaign_id,pricing_id,snapshot,package_id,duration_hours,quantity,reward,budget,fee,total,platform_user_id)
   values(v_c.id,pr.id,to_jsonb(pr),pkg->>'id',(v->>'duration_hours')::integer,n,(pkg->>'reward')::bigint,b,v_total-b,v_total,pr.platform_user_id) returning * into v_f;
   v:=v||jsonb_build_object('requirements',jsonb_build_array(jsonb_build_object('title',pkg->>'requirements','type','social_submission','reward',pkg->'reward','config',jsonb_build_object('proof_fields',coalesce(pkg->'proof_fields',jsonb_build_array('public_url','x_username','response')),'disclosure',true))));
  end if;
  if jsonb_typeof(v->'requirements')<>'array' or jsonb_array_length(v->'requirements') not between 1 and 20 then raise exception 'Configure 1 to 20 requirements'; end if;
  if v_c.kind='task' and jsonb_array_length(v->'requirements')<>1 then raise exception 'A task has one requirement'; end if;
  cap:=0; pos:=0;
  for item in select * from jsonb_array_elements(v->'requirements') loop
   if item->>'type'='subscription_purchase' then
    if jsonb_typeof(item->'config'->'plan_rewards')<>'object' then raise exception 'Configure eligible plan rewards'; end if;
    if exists(select 1 from jsonb_each_text(item->'config'->'plan_rewards') x where x.key not in ('starter','basic','pro','business','elite') or x.value::bigint not between 1 and (item->>'reward')::bigint) then raise exception 'Invalid plan reward'; end if;
   end if;
   if item->>'type'='referral_milestone' and coalesce((item->'config'->>'target')::integer,0) not between 1 and 1000 then raise exception 'Invalid referral target'; end if;
   if item->>'type' in ('social_submission','custom_manual') and (jsonb_typeof(item->'config'->'proof_fields') is distinct from 'array' or jsonb_array_length(item->'config'->'proof_fields')=0) then raise exception 'Configure proof fields'; end if;
   if exists(select 1 from jsonb_array_elements_text(coalesce(item->'config'->'proof_fields','[]')) x where x not in ('public_url','x_post_url','response','x_username','confirmation')) then raise exception 'Unsupported proof field'; end if;
   insert into public.earning_requirements(campaign_id,position,title,type,reward,config) values(v_c.id,pos,item->>'title',item->>'type',(item->>'reward')::bigint,coalesce(item->'config','{}'));
   pos:=pos+1; cap:=cap+(item->>'reward')::bigint;
  end loop;
  if cap<>v_c.max_per_user then raise exception 'Participant cap must equal requirement reward maxima'; end if;
  insert into public.earning_versions(campaign_id,actor_id,configuration) values(v_c.id,p_actor,v);
  perform campaign_private.audit(p_actor,v_c.id,p_action,v);
  return jsonb_build_object('campaign',to_jsonb(v_c),'quote',case when v_c.kind='community' then to_jsonb(v_f) end);
 end if;
 -- Resolve claim and review targets without trusting a supplied campaign id.
 if p_action='claim' then
  select * into v_e from public.earning_entitlements where id=p_id and user_id=p_actor;
  if not found then raise exception 'Entitlement not found'; end if; p_id:=v_e.campaign_id;
 elsif p_action in ('review','resubmit','appeal') then
  select * into v_s from public.earning_submissions where id=p_id;
  if not found then raise exception 'Submission not found'; end if; p_id:=v_s.campaign_id;
 end if;
 select * into v_c from public.earning_campaigns where id=p_id for update;
 if not found then raise exception 'Campaign not found'; end if;
 ts:=clock_timestamp();
 select * into v_f from public.community_funding where campaign_id=v_c.id for update;
 if p_action in ('review','resubmit','appeal') then select * into v_s from public.earning_submissions where id=v_s.id for update; end if;
 if p_action='fund' then
  if v_c.kind<>'community' or v_c.creator_id<>p_actor or p_values->>'confirmed' is distinct from 'true' then raise exception 'Funding confirmation required'; end if;
  if v_f.funded_at is not null then return to_jsonb(v_c); end if;
  if v_c.status<>'draft' or v_c.deleted_at is not null or v_c.created_at<ts-interval '15 minutes' then raise exception 'Quote expired'; end if;
  select * into pr from public.community_pricing order by id desc limit 1 for share;
  if not pr.enabled or v_f.pricing_id<>pr.id then raise exception 'Pricing changed; request a new quote'; end if;
  perform campaign_private.transfer(v_c,v_f,p_actor,'fund','fund:'||v_c.id,v_c.creator_id,v_f.total,'Creator confirmed quoted financial terms');
  update public.earning_campaigns set status='pending_review' where id=v_c.id returning * into v_c;
 elsif p_action in ('open','close','hide','unhide','archive','restore','delete','approve_campaign','reject_campaign','pause','refund','fee_refund') then
  perform campaign_private.gate(p_actor,true,p_action not in ('pause'));
  if p_action in ('open','approve_campaign') then
   if v_c.deleted_at is not null or v_c.archived or (v_c.ends_at is not null and v_c.ends_at<=ts) then raise exception 'Campaign cannot reopen'; end if;
   if v_c.status='open' then return to_jsonb(v_c); end if;
   if v_c.kind='community' then
    if v_f.activated_at is not null then
     if p_action<>'open' or v_c.status<>'closed' or v_f.refunded>0 then raise exception 'Campaign cannot resume after refund'; end if;
    else
    if p_action<>'approve_campaign' or v_c.status<>'pending_review' or v_f.funded_at is null or v_f.activated_at is not null then raise exception 'Funded review required'; end if;
    if v_c.creator_id=p_actor then raise exception 'Creator cannot approve own campaign'; end if;
    if v_f.fee>0 then perform campaign_private.transfer(v_c,v_f,p_actor,'fee','fee:'||v_c.id,v_f.platform_user_id,v_f.fee,'Fee recognized on activation'); end if;
    update public.community_funding set activated_at=ts where campaign_id=v_c.id;
    update public.earning_campaigns set ends_at=ts+make_interval(hours=>v_f.duration_hours) where id=v_c.id;
    end if;
   elsif p_action<>'open' or v_c.status not in ('draft','closed') then raise exception 'Invalid opening transition'; end if;
   update public.earning_campaigns set status='open',first_opened_at=coalesce(first_opened_at,ts) where id=v_c.id returning * into v_c;
   insert into public.earning_windows(campaign_id,opened_at) values(v_c.id,ts);
   if v_c.kind='community' and v_f.activated_at is null then insert into public.user_notifications(recipient_user_id,title,message) values(v_c.creator_id,'Community task approved',v_c.title||' is now active.'); end if;
  elsif p_action='reject_campaign' then
   if v_c.kind<>'community' or v_c.status<>'pending_review' or v_f.activated_at is not null or length(v_reason)<3 then raise exception 'Invalid rejection'; end if;
   perform campaign_private.transfer(v_c,v_f,p_actor,'refund','reject:'||v_c.id,v_c.creator_id,v_f.escrow,v_reason);
   update public.earning_campaigns set status='rejected' where id=v_c.id returning * into v_c;
   insert into public.user_notifications(recipient_user_id,title,message) values(v_c.creator_id,'Community task rejected',v_reason||' Your funding was refunded in full.');
  elsif p_action='refund' then
   if v_c.kind<>'community' or v_c.status='open' and (v_c.ends_at is null or v_c.ends_at>ts) then raise exception 'Close campaign before refund'; end if;
   if exists(select 1 from public.earning_submissions where campaign_id=v_c.id and status in ('pending','clarification','unverifiable','disputed')) then raise exception 'Unresolved submissions block refund'; end if;
   if exists(select 1 from public.earning_participations p where p.campaign_id=v_c.id and p.reserved_until>ts and not exists(select 1 from public.earning_submissions sub where sub.campaign_id=v_c.id and sub.user_id=p.user_id)) then raise exception 'Reserved slots block refund'; end if;
   select coalesce(sum(ent.amount),0) into n from public.earning_entitlements ent left join public.earning_claims cl on cl.entitlement_id=ent.id where ent.campaign_id=v_c.id and cl.entitlement_id is null;
   b:=v_f.escrow-n;
   if b>0 then perform campaign_private.transfer(v_c,v_f,p_actor,'refund','unused:'||v_c.id||':'||v_f.refunded,v_c.creator_id,b,coalesce(nullif(v_reason,''),'Unused campaign budget')); end if;
   update public.community_refund_requests set resolved_at=ts where campaign_id=v_c.id;
  elsif p_action='fee_refund' then
   if v_c.kind<>'community' or v_f.activated_at is null or length(v_reason)<8 or p_values->>'operation_id' is null then raise exception 'Audited fee refund required'; end if;
   -- Lock treasury with the creator in deterministic order before transfer.
   insert into public.diamond_wallets(user_id) values(v_f.platform_user_id) on conflict do nothing;
   perform 1 from public.diamond_wallets where user_id in(v_c.creator_id,v_f.platform_user_id) order by user_id for update;
   perform campaign_private.transfer(v_c,v_f,p_actor,'fee_refund','fee_refund:'||v_c.id||':'||(p_values->>'operation_id'),v_c.creator_id,(p_values->>'amount')::bigint,v_reason);
  else
   if p_action in ('close','pause','archive','delete') then
    update public.earning_windows set closed_at=ts where campaign_id=v_c.id and closed_at is null;
    update public.earning_campaigns set status=case when status='draft' then 'draft' else 'closed' end where id=v_c.id;
   end if;
   if p_action='hide' then update public.earning_campaigns set hidden=true where id=v_c.id;
   elsif p_action='unhide' then update public.earning_campaigns set hidden=false where id=v_c.id and deleted_at is null;
   elsif p_action='archive' then update public.earning_campaigns set archived=true where id=v_c.id;
   elsif p_action='restore' then update public.earning_campaigns set archived=false,deleted_at=null,status=case when first_opened_at is null then 'draft' else 'closed' end where id=v_c.id;
   elsif p_action='delete' then
    -- Version/audit history is required even for drafts, so deletion is always safe soft deletion.
    update public.earning_campaigns set hidden=true,deleted_at=ts where id=v_c.id;
   end if;
  end if;
  perform campaign_private.audit(p_actor,v_c.id,p_action,p_values);
 elsif p_action in ('join','refresh','submit') then
  if p_action='join' or p_action='submit' then
   if not campaign_private.accepting(v_c) or not campaign_private.eligible(v_c,p_actor,ts) then raise exception 'Campaign closed or participant ineligible'; end if;
  end if;
  if p_action='join' then
   if v_c.kind='community' and v_c.creator_id=p_actor then raise exception 'Creator cannot participate'; end if;
   if exists(select 1 from public.earning_participations where campaign_id=v_c.id and user_id=p_actor and (v_c.kind<>'community' or reserved_until>ts)) then return to_jsonb(v_c); end if;
   if v_c.kind='community' then
    if exists(select 1 from public.earning_submissions where campaign_id=v_c.id and user_id=p_actor) then raise exception 'Participation already submitted'; end if;
    select count(*) into n from public.earning_participations p where campaign_id=v_c.id and (reserved_until>ts or exists(select 1 from public.earning_submissions sub where sub.campaign_id=v_c.id and sub.user_id=p.user_id and sub.status<>'rejected'));
   else select count(*) into n from public.earning_participations where campaign_id=v_c.id; end if;
   if v_c.max_participants is not null and n>=v_c.max_participants then raise exception 'All reward slots are reserved'; end if;
   insert into public.earning_participations(campaign_id,user_id,reserved_until) values(v_c.id,p_actor,case when v_c.kind='community' then least(ts+interval '30 minutes',v_c.ends_at) end)
    on conflict(campaign_id,user_id) do update set reserved_until=excluded.reserved_until;
  end if;
  if not exists(select 1 from public.earning_participations where campaign_id=v_c.id and user_id=p_actor) then raise exception 'Join campaign first'; end if;
  if p_action='submit' then
   select * into v_r from public.earning_requirements where id=(p_values->>'requirement_id')::uuid and campaign_id=v_c.id;
   if not found or v_r.type not in ('social_submission','custom_manual') then raise exception 'Manual requirement not found'; end if;
   if v_c.kind='community' and not exists(select 1 from public.earning_participations where campaign_id=v_c.id and user_id=p_actor and reserved_until>ts) then raise exception 'Slot reservation expired'; end if;
   v:=p_values->'proof';
   if v is null or length(v::text)>6000 then raise exception 'Invalid proof'; end if;
   if exists(select 1 from jsonb_array_elements_text(v_r.config->'proof_fields') x where coalesce(v->>x,'')='') then raise exception 'Required proof missing'; end if;
   if v ? 'x_username' and v->>'x_username' !~ '^[A-Za-z0-9_]{1,15}$' then raise exception 'Invalid X username'; end if;
   if v ? 'x_post_url' and v->>'x_post_url' !~ '^https://x[.]com/[A-Za-z0-9_]{1,15}/status/[1-9][0-9]{0,29}$' then raise exception 'Invalid X post URL'; end if;
   if v ? 'public_url' and v->>'public_url' !~ '^https://[^[:space:]<>]+$' then raise exception 'Invalid public URL'; end if;
   v_proof_key:=case when v ? 'x_post_url' then 'x:'||substring(v->>'x_post_url' from '/status/([0-9]+)') when v->>'public_url' ~ '^https://(www[.]|mobile[.])?(x[.]com|twitter[.]com)/([A-Za-z0-9_]+/status/|i/web/status/)[1-9][0-9]*' then 'x:'||substring(v->>'public_url' from '/status/([0-9]+)') else nullif(v->>'public_url','') end;
   insert into public.earning_submissions(campaign_id,requirement_id,user_id,proof,proof_key) values(v_c.id,v_r.id,p_actor,v,v_proof_key);
   perform campaign_private.audit(p_actor,v_c.id,'submit',jsonb_build_object('requirement',v_r.id));
  end if;
  perform campaign_private.qualify(v_c,p_actor);
 elsif p_action in ('resubmit','appeal') then
  if v_s.user_id<>p_actor then raise exception 'Submission ownership required'; end if;
  if p_action='appeal' then
   if v_s.status not in ('rejected','unverifiable') or length(v_reason)<8 then raise exception 'Explain dispute'; end if;
   if v_c.kind='community' and v_s.status='rejected' then
    select count(*) into n from public.earning_participations part where part.campaign_id=v_c.id and part.user_id<>p_actor
     and (part.reserved_until>ts or exists(select 1 from public.earning_submissions sub where sub.campaign_id=v_c.id and sub.user_id=part.user_id and sub.status<>'rejected'));
    if n>=v_f.quantity then raise exception 'All reward slots are reserved'; end if;
    select coalesce(sum(ent.amount),0) into b from public.earning_entitlements ent left join public.earning_claims cl on cl.entitlement_id=ent.id where ent.campaign_id=v_c.id and cl.entitlement_id is null;
    if v_f.escrow<b+v_f.reward then raise exception 'Campaign escrow no longer backs appeal'; end if;
   end if;

   update public.earning_submissions set status='disputed',reason=v_reason where id=v_s.id;
  else
   if v_s.status<>'clarification' or exists(select 1 from public.earning_reviews where submission_id=v_s.id and decision='resubmit') then raise exception 'Resubmission not allowed'; end if;
   -- Clarifications add text; original evidence is preserved for post-deadline review.
   if length(v_reason)<3 then raise exception 'Clarification required'; end if;
   update public.earning_submissions set status='pending',reason=v_reason where id=v_s.id;
  end if;
  insert into public.earning_reviews(submission_id,actor_id,decision,reason,proof_snapshot) values(v_s.id,p_actor,p_action,v_reason,v_s.proof);
 elsif p_action='review' then
  perform campaign_private.gate(p_actor,true);
  if not administrator and not (select moderator_reviews from public.community_pricing order by id desc limit 1) then raise exception 'Staff permission required'; end if;
  if (v_c.kind='community' and v_c.creator_id=p_actor) or v_s.user_id=p_actor then raise exception 'Self review prohibited'; end if;
  if v_s.status not in ('pending','disputed','clarification','unverifiable') then raise exception 'Review already final'; end if;
  target_status:=p_values->>'decision';
  if target_status not in ('approved','rejected','clarification','unverifiable') or target_status<>'approved' and length(v_reason)<3 then raise exception 'Invalid review or missing reason'; end if;
  select * into v_r from public.earning_requirements where id=v_s.requirement_id;
  if target_status='approved' then
   if v_c.kind='community' then
    select coalesce(sum(ent.amount),0) into b from public.earning_entitlements ent left join public.earning_claims cl on cl.entitlement_id=ent.id where ent.campaign_id=v_c.id and cl.entitlement_id is null;
    if v_f.escrow<b+v_r.reward then raise exception 'Insufficient escrow'; end if;
   end if;
   if not campaign_private.in_window(v_c,v_s.submitted_at) then raise exception 'Submission outside qualification window'; end if;
   perform campaign_private.entitle(v_c,v_r,v_s.user_id,v_r.reward,'submission:'||v_s.id,v_s.submitted_at);
  end if;
  update public.earning_submissions set status=target_status,reason=nullif(v_reason,'') where id=v_s.id;
  insert into public.earning_reviews(submission_id,actor_id,decision,reason,proof_snapshot) values(v_s.id,p_actor,target_status,v_reason,v_s.proof);
  insert into public.user_notifications(recipient_user_id,title,message) values(v_s.user_id,'Submission reviewed',v_c.title||': '||target_status||case when v_reason<>'' then '. '||v_reason else '' end);
  perform campaign_private.audit(p_actor,v_c.id,'review',jsonb_build_object('submission',v_s.id,'decision',target_status,'reason',v_reason));
 elsif p_action='claim' then
  if exists(select 1 from public.earning_claims where entitlement_id=v_e.id) then return jsonb_build_object('claimed',true); end if;
  if v_c.kind='community' then
   perform campaign_private.transfer(v_c,v_f,p_actor,'payout','claim:'||v_e.id,p_actor,v_e.amount,'Approved participant reward');
   insert into public.earning_claims(entitlement_id) values(v_e.id);
  else
   ident:=public.admin_adjust_diamonds(v_c.mint_actor,p_actor,v_e.amount,'support_compensation','Official earning campaign '||v_c.id||' entitlement '||v_e.id,v_e.id);
   insert into public.earning_claims(entitlement_id,adjustment_id) values(v_e.id,ident);
  end if;
  perform campaign_private.audit(p_actor,v_c.id,'claim',jsonb_build_object('entitlement',v_e.id,'amount',v_e.amount));
 elsif p_action='cancel' then
  if v_c.kind<>'community' or v_c.creator_id<>p_actor then raise exception 'Creator required'; end if;
  insert into public.community_refund_requests(campaign_id,reason) values(v_c.id,coalesce(nullif(v_reason,''),'Creator cancellation request')) on conflict do nothing;
  update public.earning_windows set closed_at=ts where campaign_id=v_c.id and closed_at is null;
  update public.earning_campaigns set status=case when status='draft' then 'draft' else 'closed' end where id=v_c.id;
  perform campaign_private.audit(p_actor,v_c.id,'cancel',p_values);
 else raise exception 'Unsupported action'; end if;
 return jsonb_build_object('saved',true,'campaign_id',v_c.id);
end $$;
revoke all on function public.earning_command(uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.earning_command(uuid,text,uuid,jsonb) to service_role;

create function public.earning_snapshot(p_actor uuid,p_scope text default 'public',p_id uuid default null,p_page integer default 0,p_kind text default null,p_filter text default 'all') returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb; staff boolean; begin
 perform campaign_private.gate(p_actor);
 staff:=exists(select 1 from public.admin_staff_roles where user_id=p_actor);
 if p_scope='admin' and not staff then raise exception 'Staff permission required'; end if;
 if p_scope not in ('public','created','participations','claims','admin') or p_page not between 0 and 10000 then raise exception 'Invalid listing'; end if;
 with page as (
  select c.* from public.earning_campaigns c where (p_kind is null or c.kind=p_kind or p_kind='official' and c.kind in ('task','quest')) and (p_id is null or c.id=p_id)
   and (case p_scope when 'admin' then true when 'created' then c.creator_id=p_actor when 'participations' then exists(select 1 from public.earning_participations p where p.campaign_id=c.id and p.user_id=p_actor)
   when 'claims' then exists(select 1 from public.earning_entitlements e where e.campaign_id=c.id and e.user_id=p_actor)
   else (c.status<>'draft' and c.status<>'pending_review' and c.status<>'rejected' and not c.hidden and not c.archived and c.deleted_at is null)
    or (p_id is not null and (c.creator_id=p_actor or exists(select 1 from public.earning_participations p where p.campaign_id=c.id and p.user_id=p_actor))) end)
   and (p_filter='all' or p_filter=c.status or p_filter='hidden' and c.hidden or p_filter='archived' and c.archived or p_filter='deleted' and c.deleted_at is not null)
  order by c.created_at desc,c.id limit 25 offset p_page*25
 ) select coalesce(jsonb_agg(to_jsonb(c)||jsonb_build_object(
  'creator_name',coalesce((select username from public.profiles where user_id=c.creator_id),'Community member'),
  'display_status',case when c.status='open' and c.ends_at<=clock_timestamp() then 'expired' else c.status end,
  'requirements',(select coalesce(jsonb_agg(to_jsonb(r) order by position),'[]') from public.earning_requirements r where r.campaign_id=c.id),
  'participation',(select to_jsonb(p) from public.earning_participations p where p.campaign_id=c.id and p.user_id=p_actor),
  'progress',(select coalesce(jsonb_agg(to_jsonb(p)),'[]') from public.earning_progress p join public.earning_requirements r on r.id=p.requirement_id where r.campaign_id=c.id and p.user_id=p_actor),
  'submissions',(select coalesce(jsonb_agg(to_jsonb(s)),'[]') from public.earning_submissions s where s.campaign_id=c.id and s.user_id=p_actor),
  'entitlements',(select coalesce(jsonb_agg(to_jsonb(e)||jsonb_build_object('claimed',exists(select 1 from public.earning_claims cl where cl.entitlement_id=e.id))),'[]') from public.earning_entitlements e where e.campaign_id=c.id and e.user_id=p_actor),
  'funding',(select case when p_scope='admin' or c.creator_id=p_actor then to_jsonb(f) else jsonb_build_object('quantity',f.quantity,'reward',f.reward,'duration_hours',f.duration_hours) end from public.community_funding f where f.campaign_id=c.id),
  'reserved_slots',(select count(*) from public.earning_participations p where p.campaign_id=c.id and (p.reserved_until>clock_timestamp() or exists(select 1 from public.earning_submissions s where s.campaign_id=c.id and s.user_id=p.user_id and s.status<>'rejected'))),
  'approved_completions',(select count(*) from public.earning_submissions s where s.campaign_id=c.id and s.status='approved')
 ) order by c.created_at desc,c.id),'[]') into result from page c;
 return jsonb_build_object('campaigns',result,'hasMore',jsonb_array_length(result)=25,'serverTime',clock_timestamp(),
  'pricing',(select case when p_scope='admin' then to_jsonb(pr) else to_jsonb(pr)-'platform_user_id'-'actor_id' end from public.community_pricing pr order by id desc limit 1),
  'reviews',case when p_scope='admin' then (select coalesce(jsonb_agg(to_jsonb(q)),'[]') from (
   select s.*,c.title,c.kind,c.creator_id,c.instructions,c.ends_at,r.config,r.reward,r.title requirement_title from public.earning_submissions s join public.earning_campaigns c on c.id=s.campaign_id join public.earning_requirements r on r.id=s.requirement_id
    where (p_kind is null or c.kind=p_kind or p_kind='official' and c.kind in ('task','quest')) and (p_id is null or c.id=p_id) and s.status in ('pending','clarification','unverifiable','disputed') order by s.submitted_at,s.id limit 25 offset p_page*25
  ) q) else '[]'::jsonb end,
  'participants',case when p_scope='admin' and p_id is not null then (select coalesce(jsonb_agg(to_jsonb(q)),'[]') from (
   select p.*,coalesce((select jsonb_agg(to_jsonb(x)) from public.earning_progress x join public.earning_requirements r on r.id=x.requirement_id where r.campaign_id=p_id and x.user_id=p.user_id),'[]') progress
   from public.earning_participations p where p.campaign_id=p_id order by p.joined_at limit 25 offset p_page*25) q) else '[]'::jsonb end,
  'claimRecords',case when p_scope='admin' and p_id is not null then (select coalesce(jsonb_agg(to_jsonb(q)),'[]') from (
   select e.*,cl.adjustment_id,cl.claimed_at from public.earning_entitlements e left join public.earning_claims cl on cl.entitlement_id=e.id where e.campaign_id=p_id order by e.created_at limit 25 offset p_page*25) q) else '[]'::jsonb end,
  'submissionRecords',case when p_scope='admin' and p_id is not null then (select coalesce(jsonb_agg(to_jsonb(q)),'[]') from (
   select s.*,coalesce((select jsonb_agg(to_jsonb(v)) from public.earning_reviews v where v.submission_id=s.id),'[]') reviews from public.earning_submissions s where s.campaign_id=p_id order by s.submitted_at limit 25 offset p_page*25) q) else '[]'::jsonb end,
  'transferRecords',case when p_scope='admin' and p_id is not null then (select coalesce(jsonb_agg(to_jsonb(q)),'[]') from (
   select * from public.community_transfers where campaign_id=p_id order by created_at limit 25 offset p_page*25) q) else '[]'::jsonb end,
  'audit',case when p_scope='admin' and p_id is not null then (select coalesce(jsonb_agg(to_jsonb(q)),'[]') from (select * from public.admin_audit_logs where target_type='earning_campaign' and target_id=p_id::text order by created_at desc limit 25 offset p_page*25) q) else '[]'::jsonb end,
  'refunds',case when p_scope='admin' then (select coalesce(jsonb_agg(to_jsonb(q)),'[]') from (select * from public.community_refund_requests where resolved_at is null order by requested_at limit 25 offset p_page*25) q) else '[]'::jsonb end,
  'counts',case when p_scope='admin' then jsonb_build_object('campaigns',(select count(*) from public.earning_campaigns where status='pending_review'),
   'official',(select count(*) from public.earning_submissions s join public.earning_campaigns c on c.id=s.campaign_id where c.kind='task' and s.status in ('pending','disputed')),
   'quest',(select count(*) from public.earning_submissions s join public.earning_campaigns c on c.id=s.campaign_id where c.kind='quest' and s.status in ('pending','disputed')),
   'community',(select count(*) from public.earning_submissions s join public.earning_campaigns c on c.id=s.campaign_id where c.kind='community' and s.status in ('pending','disputed')),
   'refunds',(select count(*) from public.community_refund_requests where resolved_at is null)) else '{}'::jsonb end,
  'analytics',case when p_scope='admin' then jsonb_build_object('minted',(select coalesce(sum(a.diamond_delta),0) from public.earning_claims cl join public.admin_reward_adjustments a on a.id=cl.adjustment_id),
   'revenue',(select coalesce(sum(case event when 'fee' then amount when 'fee_refund' then -amount else 0 end),0) from public.community_transfers),
   'escrow',(select coalesce(sum(escrow),0) from public.community_funding),
   'paid',(select coalesce(sum(paid),0) from public.community_funding),
   'escrowReconciled',not exists(select 1 from public.community_funding f where f.escrow<>(select coalesce(sum(t.reserved_delta),0) from public.community_transfers t where t.campaign_id=f.campaign_id)),
   'fundingConserved',not exists(select 1 from public.community_funding f where f.funded_at is not null and f.escrow+f.paid+f.refunded+case when f.activated_at is not null then f.fee else 0 end<>f.total)) else '{}'::jsonb end);
end $$;
revoke all on function public.earning_snapshot(uuid,text,uuid,integer,text,text) from public,anon,authenticated;
grant execute on function public.earning_snapshot(uuid,text,uuid,integer,text,text) to service_role;

-- Legacy X lifecycle is extended in place, never copied or re-awarded.
alter table public.social_tasks add column hidden boolean not null default false, add column archived boolean not null default false, add column deleted_at timestamptz;
create function public.earning_legacy_lifecycle(p_actor uuid,p_action text) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$ begin
 perform campaign_private.gate(p_actor,true,true);
 if p_action not in ('hide','unhide','archive','restore','delete') then raise exception 'Invalid legacy action'; end if;
 update public.social_tasks set
  hidden=case when p_action in ('hide','delete') then true when p_action in ('unhide','restore') then false else hidden end,
  archived=case when p_action='archive' then true when p_action='restore' then false else archived end,
  deleted_at=case when p_action='delete' then clock_timestamp() when p_action='restore' then null else deleted_at end,
  is_open=case when p_action in ('archive','delete') then false else is_open end,updated_at=clock_timestamp() where id='x_follow_promote';
 perform campaign_private.audit(p_actor,null,'legacy_'||p_action,jsonb_build_object('task','x_follow_promote'));
end $$;
revoke all on function public.earning_legacy_lifecycle(uuid,text) from public,anon,authenticated;
grant execute on function public.earning_legacy_lifecycle(uuid,text) to service_role;

create function campaign_private.legacy_guard() returns trigger language plpgsql as $$ begin
 if new.is_open and (new.deleted_at is not null or new.archived) then raise exception 'Restore legacy task before opening'; end if; return new;
end $$;
create trigger legacy_lifecycle_guard before update on public.social_tasks for each row execute function campaign_private.legacy_guard();

-- Reserve Quest 001 permanently, even if no administrator has been bootstrapped yet.
create table public.earning_templates(id text primary key,configuration jsonb not null);
alter table public.earning_templates enable row level security;
revoke all on public.earning_templates from public,anon,authenticated,service_role;
grant select on public.earning_templates to service_role;
insert into public.earning_templates values('quest001','{"title":"Quest 001 — Grow with AI EARN","description":"Subscribe, invite five verified users, and post about AI EARN. Earn up to 80 diamonds.","instructions":"Complete individual requirements and claim each verified reward.","audience":"everyone","max_per_user":80,"requirements":[{"title":"Subscribe to an eligible plan","type":"subscription_purchase","reward":50,"config":{"plan_rewards":{"starter":20,"basic":30,"pro":40,"business":45,"elite":50}}},{"title":"Invite five verified users","type":"referral_milestone","reward":20,"config":{"target":5}},{"title":"Post about AI EARN on X","type":"social_submission","reward":10,"config":{"proof_fields":["x_post_url","x_username"],"instructions":"Create an original post about AI EARN, tag @AiearnChat, and include appropriate promotional disclosure. Submit the direct public post URL for team review."}}]}');
create function public.earning_seed_quest(p_actor uuid) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v jsonb; begin
 perform campaign_private.gate(p_actor,true,true);
 perform pg_advisory_xact_lock(hashtextextended('quest001-seed',0));
 if exists(select 1 from public.earning_campaigns where quest_number=1) then raise exception 'Quest 001 already exists'; end if;
 if (select is_called from public.quest_number_seq) then raise exception 'Quest numbering has already begun'; end if;
 select configuration into v from public.earning_templates where id='quest001';
 return public.earning_command(p_actor,'create_quest',null,v);
end $$;
revoke all on function public.earning_seed_quest(uuid) from public,anon,authenticated;
grant execute on function public.earning_seed_quest(uuid) to service_role;
-- Seed as draft using the existing primary admin when present.
do $$ declare a uuid; begin
 select user_id into a from public.admin_staff_roles where role='super_admin' order by user_id limit 1;
 if a is not null then perform set_config('request.jwt.claims','{"role":"service_role"}',true); perform public.earning_seed_quest(a); end if;
end $$;
create table public.earning_investigations(
 id uuid primary key default gen_random_uuid(),payment_signature text not null,entitlement_id uuid not null references public.earning_entitlements(id) on delete restrict,
 reason text not null,created_at timestamptz not null default clock_timestamp(),unique(payment_signature,entitlement_id));
alter table public.earning_investigations enable row level security;
revoke all on public.earning_investigations from public,anon,authenticated,service_role;
grant select on public.earning_investigations to service_role;
create trigger campaign_immutable before update or delete on public.earning_investigations for each row execute function public.prevent_admin_audit_mutation();
create function campaign_private.payment_reversal() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$ begin
 if old.status='approved' and new.status<>'approved' then
  insert into public.earning_investigations(payment_signature,entitlement_id,reason)
  select new.signature,e.id,'Previously approved purchase changed status; investigate existing entitlement and claim without balance mutation'
  from public.earning_entitlements e join public.earning_requirements r on r.id=e.requirement_id
  where e.user_id=new.user_id and r.type='subscription_purchase' on conflict do nothing;
 end if; return new;
end $$;
create trigger campaign_payment_reversal after update of status on public.crypto_payments for each row execute function campaign_private.payment_reversal();
notify pgrst,'reload schema';
commit;
