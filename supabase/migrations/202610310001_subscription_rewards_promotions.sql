-- Forward-only replacement of subscription economics and promotions.
-- Existing subscriptions retain the entitlement snapshot captured below.
begin;

create table if not exists public.membership_plan_versions (
  id bigint generated always as identity primary key,
  plan_id text not null references public.membership_plans(id),
  price_usdc_cents integer not null check (price_usdc_cents >= 0),
  daily_chat_limit integer not null check (daily_chat_limit >= 0),
  diamonds_per_chat integer not null check (diamonds_per_chat >= 0),
  monthly_diamond_cap integer not null check (monthly_diamond_cap >= 0),
  effective_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id),
  change_reason text not null default 'Initial versioned subscription rewards replacement',
  unique(plan_id, effective_at)
);
alter table public.membership_plan_versions enable row level security;
revoke all on public.membership_plan_versions from anon,authenticated;
grant select,insert on public.membership_plan_versions to service_role;
create index if not exists membership_plan_versions_effective on public.membership_plan_versions(plan_id,effective_at desc);

alter table public.user_subscriptions add column if not exists plan_version_id bigint references public.membership_plan_versions(id);
alter table public.user_subscriptions add column if not exists price_usdc_cents integer;
alter table public.user_subscriptions add column if not exists daily_chat_limit_snapshot integer;
alter table public.user_subscriptions add column if not exists diamonds_per_chat_snapshot integer;
alter table public.user_subscriptions add column if not exists monthly_diamond_cap_snapshot integer;

-- Preserve pre-change terms for every existing subscription before publishing defaults.
insert into public.membership_plan_versions(plan_id,price_usdc_cents,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,effective_at,change_reason)
select p.id,p.price_usdc*100,p.daily_chat_limit,p.diamonds_per_chat,p.monthly_diamond_cap,'2000-01-01 00:00:00+00','Legacy configuration preserved before rewards replacement'
from public.membership_plans p where not exists(select 1 from public.membership_plan_versions v where v.plan_id=p.id);
-- Lock pending intent pricing to its pre-migration plan price before current defaults change.
alter table public.payment_intents add column if not exists regular_price_usd_cents integer;
alter table public.payment_intents add column if not exists discount_amount_usd_cents integer not null default 0;
alter table public.payment_intents add column if not exists final_price_usd_cents integer;
alter table public.payment_intents add column if not exists plan_version_id bigint references public.membership_plan_versions(id);
update public.payment_intents i set regular_price_usd_cents=p.price_usdc*100,final_price_usd_cents=p.price_usdc*100
from public.membership_plans p where p.id=i.plan_id and i.final_price_usd_cents is null;
update public.user_subscriptions s set
  plan_version_id=v.id, price_usdc_cents=p.price_usdc*100,
  daily_chat_limit_snapshot=p.daily_chat_limit,diamonds_per_chat_snapshot=p.diamonds_per_chat,
  monthly_diamond_cap_snapshot=p.monthly_diamond_cap
from public.membership_plans p join public.membership_plan_versions v on v.plan_id=p.id and v.effective_at='2000-01-01 00:00:00+00'
where s.plan_id=p.id and s.plan_version_id is null;

-- Publish the new baseline as a new immutable plan version.
insert into public.membership_plan_versions(plan_id,price_usdc_cents,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,effective_at)
values
 ('free',0,10,1,300,now()),('starter',300,19,1,570,now()),('basic',500,16,2,960,now()),
 ('pro',1500,32,3,2880,now()),('business',5000,80,4,9600,now()),('elite',10000,134,5,20100,now());
update public.membership_plans p set
 name=x.name,price_usdc=x.price_usdc,daily_chat_limit=x.daily_chat_limit,
 diamonds_per_chat=x.diamonds_per_chat,monthly_diamond_cap=x.monthly_diamond_cap,updated_at=now()
from (values ('free','Free',0,10,1,300),('starter','Starter',3,19,1,570),('basic','Basic',5,16,2,960),
 ('pro','Pro',15,32,3,2880),('business','Business',50,80,4,9600),('elite','Elite',100,134,5,20100))
as x(id,name,price_usdc,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap) where p.id=x.id;

alter table public.user_subscriptions alter column price_usdc_cents set not null;
alter table public.user_subscriptions alter column daily_chat_limit_snapshot set not null;
alter table public.user_subscriptions alter column diamonds_per_chat_snapshot set not null;
alter table public.user_subscriptions alter column monthly_diamond_cap_snapshot set not null;

create or replace function public.snapshot_subscription_terms()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare v public.membership_plan_versions%rowtype;
begin
 if new.plan_version_id is null then
  select * into v from public.membership_plan_versions where plan_id=new.plan_id and effective_at<=coalesce(new.activated_at,now()) order by effective_at desc,id desc limit 1;
  if not found then raise exception 'No effective plan version exists'; end if;
  new.plan_version_id:=v.id; new.price_usdc_cents:=v.price_usdc_cents;
  new.daily_chat_limit_snapshot:=v.daily_chat_limit; new.diamonds_per_chat_snapshot:=v.diamonds_per_chat;
  new.monthly_diamond_cap_snapshot:=v.monthly_diamond_cap;
 end if;
 return new;
end $$;
drop trigger if exists snapshot_subscription_terms on public.user_subscriptions;
create trigger snapshot_subscription_terms before insert on public.user_subscriptions for each row execute function public.snapshot_subscription_terms();
create or replace function public.prevent_subscription_snapshot_rewrite()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 if new.plan_version_id is distinct from old.plan_version_id or new.price_usdc_cents is distinct from old.price_usdc_cents or new.daily_chat_limit_snapshot is distinct from old.daily_chat_limit_snapshot or new.diamonds_per_chat_snapshot is distinct from old.diamonds_per_chat_snapshot or new.monthly_diamond_cap_snapshot is distinct from old.monthly_diamond_cap_snapshot then raise exception 'Subscription purchase terms are immutable'; end if;
 return new;
end $$;
drop trigger if exists prevent_subscription_snapshot_rewrite on public.user_subscriptions;
create trigger prevent_subscription_snapshot_rewrite before update on public.user_subscriptions for each row execute function public.prevent_subscription_snapshot_rewrite();

create table if not exists public.subscription_promotions (
 id uuid primary key default gen_random_uuid(), name text not null check(length(btrim(name)) between 1 and 120),
 description text, discount_type text not null check(discount_type in ('percentage','fixed_usd')),
 discount_value numeric(10,2) not null check(discount_value>0), start_at timestamptz not null, end_at timestamptz not null,
 status text not null default 'draft' check(status in ('draft','scheduled','active','paused','expired','cancelled')),
 promo_code text, visibility text not null default 'public' check(visibility in ('public','code_only')),
 banner_text text, max_redemptions integer check(max_redemptions is null or max_redemptions>0),
 per_user_limit integer check(per_user_limit is null or per_user_limit>0),
 version integer not null default 1 check(version>0), created_by uuid not null references auth.users(id),
 created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 check(end_at>start_at), check(discount_type<>'percentage' or discount_value<100),
 check((visibility='code_only' and promo_code is not null) or visibility='public')
);
create unique index if not exists subscription_promotions_code_unique on public.subscription_promotions(lower(promo_code)) where promo_code is not null;
create table if not exists public.subscription_promotion_plans (
 promotion_id uuid not null references public.subscription_promotions(id) on delete cascade,
 plan_id text not null references public.membership_plans(id), primary key(promotion_id,plan_id), check(plan_id<>'free')
);
create table if not exists public.subscription_promotion_redemptions (
 id uuid primary key default gen_random_uuid(), promotion_id uuid not null references public.subscription_promotions(id),
 promotion_version integer not null, user_id uuid not null references auth.users(id),
 subscription_id uuid references public.user_subscriptions(id), payment_id uuid references public.payment_intents(id) on delete restrict,
 plan_id text not null references public.membership_plans(id), regular_price_usd_cents integer not null,
 discount_amount_usd_cents integer not null, final_price_usd_cents integer not null,
 redeemed_at timestamptz not null default now(), unique(payment_id)
);
create index if not exists promotion_redemptions_promotion on public.subscription_promotion_redemptions(promotion_id,redeemed_at desc);
create index if not exists promotion_redemptions_user on public.subscription_promotion_redemptions(user_id,redeemed_at desc);
create table if not exists public.subscription_promotion_audit (
 id bigint generated always as identity primary key, promotion_id uuid, actor_user_id uuid not null references auth.users(id),
 action text not null, before_state jsonb, after_state jsonb, created_at timestamptz not null default now()
);
create table if not exists public.subscription_promotion_versions (
 promotion_id uuid not null references public.subscription_promotions(id), version integer not null,
 snapshot jsonb not null, created_by uuid not null references auth.users(id), created_at timestamptz not null default now(),
 primary key(promotion_id,version)
);
alter table public.payment_intents add column if not exists promotion_id uuid references public.subscription_promotions(id);
alter table public.payment_intents add column if not exists promotion_version integer;
alter table public.payment_intents add column if not exists promotion_snapshot jsonb;

alter table public.subscription_promotions enable row level security;
alter table public.subscription_promotion_plans enable row level security;
alter table public.subscription_promotion_redemptions enable row level security;
alter table public.subscription_promotion_audit enable row level security;
alter table public.subscription_promotion_versions enable row level security;
revoke all on public.subscription_promotions,public.subscription_promotion_plans,public.subscription_promotion_redemptions,public.subscription_promotion_audit,public.subscription_promotion_versions from anon,authenticated;
create policy "users read own subscription promotion redemptions" on public.subscription_promotion_redemptions for select to authenticated using (auth.uid()=user_id);
grant select on public.subscription_promotion_redemptions to authenticated;
grant select on public.subscription_promotions,public.subscription_promotion_plans to service_role;
grant select,insert on public.subscription_promotion_redemptions to service_role;
grant select,insert on public.subscription_promotion_audit to service_role;
grant select,insert on public.subscription_promotion_versions to service_role;
revoke update,delete on public.subscription_promotion_versions,public.subscription_promotion_redemptions,public.subscription_promotion_audit from service_role;

-- Admin operations are RPC-backed and enforce role inside the database as well as in the API.
create or replace function public.admin_upsert_subscription_promotion(p_actor uuid,p_payload jsonb,p_id uuid default null)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_role text; v_id uuid; v_old jsonb; v_name text; v_type text; v_value numeric; v_start timestamptz; v_end timestamptz; v_status text;
 v_visibility text; v_code text; v_plans text[]; v_version integer; v jsonb;
begin
 select role into v_role from public.admin_staff_roles where user_id=p_actor;
 if coalesce(v_role,'')<>'super_admin' then raise exception 'Super admin required'; end if;
 perform pg_advisory_xact_lock(hashtextextended('subscription-promotion-admin',0));
 v_name:=p_payload->>'name'; v_type:=p_payload->>'discountType'; v_value:=(p_payload->>'discountValue')::numeric;
 v_start:=(p_payload->>'startAt')::timestamptz; v_end:=(p_payload->>'endAt')::timestamptz;
 v_status:=coalesce(p_payload->>'status','draft'); v_visibility:=coalesce(p_payload->>'visibility','public'); v_code:=nullif(upper(btrim(p_payload->>'promoCode')),'');
 if length(btrim(coalesce(v_name,''))) not between 1 and 120 or v_start is null or v_end<=v_start or v_type not in ('percentage','fixed_usd') or v_value<=0 or (v_type='percentage' and v_value>=100) or v_status not in ('draft','scheduled','active','paused','expired','cancelled') or v_visibility not in ('public','code_only') or (v_visibility='code_only' and v_code is null) then raise exception 'Invalid promotion'; end if;
 select array_agg(value) into v_plans from jsonb_array_elements_text(coalesce(p_payload->'planIds','[]'::jsonb));
 if coalesce(cardinality(v_plans),0)=0 or exists(select 1 from unnest(v_plans) x where x not in ('starter','basic','pro','business','elite')) then raise exception 'Select paid plans only'; end if;
 if exists(select 1 from unnest(v_plans) x join public.membership_plans p on p.id=x where v_type='fixed_usd' and v_value>=p.price_usdc) then raise exception 'Fixed discount must be less than each plan price'; end if;
 if exists(select 1 from public.subscription_promotions p join public.subscription_promotion_plans pp on pp.promotion_id=p.id
   where p.id is distinct from p_id and p.status in ('active','scheduled') and p.start_at<v_end and p.end_at>v_start and pp.plan_id=any(v_plans)) then
   raise exception 'Promotion conflicts with another scheduled or active offer for a selected plan';
 end if;
 if p_id is null then
  insert into public.subscription_promotions(name,description,discount_type,discount_value,start_at,end_at,status,promo_code,visibility,banner_text,max_redemptions,per_user_limit,created_by)
  values(v_name,p_payload->>'description',v_type,v_value,v_start,v_end,v_status,v_code,v_visibility,p_payload->>'bannerText',nullif(p_payload->>'maxRedemptions','')::integer,nullif(p_payload->>'perUserLimit','')::integer,p_actor) returning id into v_id;
  v_version:=1;
 else
  select to_jsonb(p) into v_old from public.subscription_promotions p where id=p_id for update;
  if v_old is null then raise exception 'Promotion not found'; end if;
  select coalesce(max(version),0)+1 into v_version from public.subscription_promotion_versions where promotion_id=p_id;
  v_id:=p_id;
  update public.subscription_promotions set name=v_name,description=p_payload->>'description',discount_type=v_type,discount_value=v_value,start_at=v_start,end_at=v_end,status=v_status,promo_code=v_code,visibility=v_visibility,banner_text=p_payload->>'bannerText',max_redemptions=nullif(p_payload->>'maxRedemptions','')::integer,per_user_limit=nullif(p_payload->>'perUserLimit','')::integer,version=v_version,updated_at=now() where id=v_id;
  delete from public.subscription_promotion_plans where promotion_id=v_id;
 end if;
 insert into public.subscription_promotion_plans(promotion_id,plan_id) select v_id,x from unnest(v_plans) x;
 select to_jsonb(p) into v from public.subscription_promotions p where id=v_id;
 v:=v||jsonb_build_object('planIds',to_jsonb(v_plans));
 insert into public.subscription_promotion_versions(promotion_id,version,snapshot,created_by) values(v_id,v_version,v,p_actor);
 insert into public.subscription_promotion_audit(promotion_id,actor_user_id,action,before_state,after_state) values(v_id,p_actor,case when p_id is null then 'create' else 'update' end,v_old,v);
 return v_id;
end $$;
revoke all on function public.admin_upsert_subscription_promotion(uuid,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.admin_upsert_subscription_promotion(uuid,jsonb,uuid) to service_role;
create or replace function public.admin_delete_subscription_promotion(p_actor uuid,p_promotion_id uuid)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_role text; v_before jsonb;
begin
 select role into v_role from public.admin_staff_roles where user_id=p_actor;
 if coalesce(v_role,'')<>'super_admin' then raise exception 'Super admin required'; end if;
 perform pg_advisory_xact_lock(hashtextextended('subscription-promotion-admin',0));
 select to_jsonb(p) into v_before from public.subscription_promotions p where id=p_promotion_id and status='draft' for update;
 if v_before is null then raise exception 'Only unused draft promotions can be deleted'; end if;
 if exists(select 1 from public.subscription_promotion_redemptions where promotion_id=p_promotion_id) then raise exception 'Promotion has redemptions and must be retained'; end if;
 insert into public.subscription_promotion_audit(promotion_id,actor_user_id,action,before_state) values(p_promotion_id,p_actor,'delete',v_before);
 delete from public.subscription_promotion_plans where promotion_id=p_promotion_id;
 delete from public.subscription_promotion_versions where promotion_id=p_promotion_id;
 delete from public.subscription_promotions where id=p_promotion_id;
end $$;
revoke all on function public.admin_delete_subscription_promotion(uuid,uuid) from public,anon,authenticated;
grant execute on function public.admin_delete_subscription_promotion(uuid,uuid) to service_role;

create or replace function public.admin_publish_membership_plan_version(p_actor uuid,p_plan_id text,p_price_usdc integer,p_daily_chat_limit integer,p_diamonds_per_chat integer,p_monthly_cap integer,p_reason text)
returns bigint language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_role text; v_version bigint;
begin
 select role into v_role from public.admin_staff_roles where user_id=p_actor;
 if coalesce(v_role,'')<>'super_admin' then raise exception 'Super admin required'; end if;
 if p_plan_id not in ('free','starter','basic','pro','business','elite') or p_price_usdc<0 or p_daily_chat_limit<=0 or p_diamonds_per_chat<=0 or p_monthly_cap<>p_daily_chat_limit*p_diamonds_per_chat*30 or length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Invalid plan configuration or change reason'; end if;
 if (p_plan_id='free' and p_price_usdc<>0) or (p_plan_id<>'free' and p_price_usdc<=0) then raise exception 'Invalid plan price'; end if;
 insert into public.membership_plan_versions(plan_id,price_usdc_cents,daily_chat_limit,diamonds_per_chat,monthly_diamond_cap,effective_at,created_by,change_reason)
 values(p_plan_id,p_price_usdc*100,p_daily_chat_limit,p_diamonds_per_chat,p_monthly_cap,now(),p_actor,btrim(p_reason)) returning id into v_version;
 update public.membership_plans set price_usdc=p_price_usdc,daily_chat_limit=p_daily_chat_limit,diamonds_per_chat=p_diamonds_per_chat,monthly_diamond_cap=p_monthly_cap,updated_at=now() where id=p_plan_id;
 return v_version;
end $$;
revoke all on function public.admin_publish_membership_plan_version(uuid,text,integer,integer,integer,integer,text) from public,anon,authenticated;
grant execute on function public.admin_publish_membership_plan_version(uuid,text,integer,integer,integer,integer,text) to service_role;

create or replace function public.get_admin_subscription_promotion_metrics(p_actor uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_role text; v_result jsonb;
begin
 select role into v_role from public.admin_staff_roles where user_id=p_actor;
 if coalesce(v_role,'')<>'super_admin' then raise exception 'Super admin required'; end if;
 select jsonb_build_object(
  'totalPromotions',(select count(*) from public.subscription_promotions),
  'activePromotions',(select count(*) from public.subscription_promotions where status='active' and start_at<=now() and now()<end_at),
  'scheduledPromotions',(select count(*) from public.subscription_promotions where status='scheduled' or (status='active' and start_at>now())),
  'expiredPromotions',(select count(*) from public.subscription_promotions where status='expired' or (status='active' and end_at<=now())),
  'totalRedemptions',(select count(*) from public.subscription_promotion_redemptions),
  'discountGrantedCents',(select coalesce(sum(discount_amount_usd_cents),0)::text from public.subscription_promotion_redemptions),
  'promotionRevenueBaseUnits',(select coalesce(sum(c.amount_usdc_base_units),0)::text from public.subscription_promotion_redemptions r join public.crypto_payments c on c.intent_id=r.payment_id)) into v_result;
 return v_result;
end $$;
revoke all on function public.get_admin_subscription_promotion_metrics(uuid) from public,anon,authenticated;
grant execute on function public.get_admin_subscription_promotion_metrics(uuid) to service_role;

create or replace function public.create_usdc_payment_intent_with_promotion(
 p_user_id uuid,p_plan_id text,p_receiving_wallet text,p_receiving_token_account text,p_expiry_minutes integer,p_idempotency_key uuid,p_promo_code text default null
) returns public.payment_intents language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_intent public.payment_intents; v_plan public.membership_plans; v_promo public.subscription_promotions; v_discount integer:=0; v_final integer; v_base bigint; v_try integer; v_snapshot jsonb;
begin
 if p_expiry_minutes not between 5 and 180 then raise exception 'Invalid expiry'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text,0));
 perform pg_advisory_xact_lock(hashtextextended('subscription-purchase:'||p_user_id::text,0));
 select * into v_plan from public.membership_plans where id=p_plan_id and enabled and id<>'free';
 if not found then raise exception 'Invalid plan'; end if;
 if exists(select 1 from public.user_subscriptions where user_id=p_user_id and plan_id=p_plan_id and status='active' and expires_at>now()) then raise exception 'That plan is already active'; end if;
 update public.user_subscriptions set status='expired',updated_at=now() where user_id=p_user_id and status='active' and expires_at<=now();
 select * into v_intent from public.payment_intents where idempotency_key=p_idempotency_key;
 if found then
  if v_intent.user_id<>p_user_id or v_intent.plan_id<>p_plan_id then raise exception 'Idempotency key conflict'; end if;
  if p_promo_code is not null and length(btrim(p_promo_code))>0 and upper(coalesce(v_intent.promotion_snapshot->>'code',''))<>upper(btrim(p_promo_code)) then raise exception 'Idempotency key is already bound to a different quote'; end if;
  return v_intent;
 end if;
 if (select count(*) from (select plan_id from public.user_subscriptions where user_id=p_user_id and status='active' and activated_at<=now() and expires_at>now() union select plan_id from public.payment_intents where user_id=p_user_id and status='pending' and expires_at>now()) as committed_plans)>=3 then raise exception 'A maximum of three active or pending distinct subscription tiers is allowed'; end if;
 update public.payment_intents set status='expired' where user_id=p_user_id and plan_id=p_plan_id and status='pending' and expires_at<=now();
 select * into v_intent from public.payment_intents where user_id=p_user_id and plan_id=p_plan_id and status='pending' and expires_at>now() order by created_at desc limit 1;
 if found then
  if p_promo_code is not null and length(btrim(p_promo_code))>0 and upper(coalesce(v_intent.promotion_snapshot->>'code',''))<>upper(btrim(p_promo_code)) then raise exception 'A different payment quote is already open; complete it or wait for it to expire before changing the coupon'; end if;
  if (p_promo_code is null or length(btrim(p_promo_code))=0) and exists(select 1 from public.subscription_promotions p join public.subscription_promotion_plans pp on pp.promotion_id=p.id where pp.plan_id=p_plan_id and p.visibility='public' and p.status in ('active','scheduled') and p.start_at<=now() and now()<p.end_at) and v_intent.promotion_id is null then raise exception 'A payment quote is already open; complete it or wait for it to expire before applying the current promotion'; end if;
  return v_intent;
 end if;
 if p_promo_code is not null and length(btrim(p_promo_code))>0 then
  select p.* into v_promo from public.subscription_promotions p join public.subscription_promotion_plans pp on pp.promotion_id=p.id
   where pp.plan_id=p_plan_id and upper(coalesce(p.promo_code,''))=upper(btrim(p_promo_code)) for update of p;
 else
  select p.* into v_promo from public.subscription_promotions p join public.subscription_promotion_plans pp on pp.promotion_id=p.id
   where pp.plan_id=p_plan_id and p.visibility='public' and p.status in ('active','scheduled') and p.start_at<=now() and now()<p.end_at
   order by p.created_at desc limit 1 for update of p;
 end if;
 if not found and p_promo_code is not null and length(btrim(p_promo_code))>0 then raise exception 'Coupon code is invalid'; end if;
 if found then
  if v_promo.status not in ('active','scheduled') or v_promo.start_at>now() or now()>=v_promo.end_at then raise exception 'Promotion is not currently eligible'; end if;
  if v_promo.visibility='code_only' and (p_promo_code is null or upper(btrim(p_promo_code))<>upper(v_promo.promo_code)) then raise exception 'Coupon code is invalid'; end if;
  if v_promo.visibility='public' and p_promo_code is not null and length(btrim(p_promo_code))>0 and upper(btrim(p_promo_code))<>upper(coalesce(v_promo.promo_code,'')) then raise exception 'Coupon code is invalid'; end if;
  if v_promo.max_redemptions is not null and (select count(*) from public.subscription_promotion_redemptions r where r.promotion_id=v_promo.id)+(select count(*) from public.payment_intents i where i.promotion_id=v_promo.id and i.status='pending' and i.expires_at>now())>=v_promo.max_redemptions then raise exception 'Promotion redemption limit reached'; end if;
  if v_promo.per_user_limit is not null and (select count(*) from public.subscription_promotion_redemptions r where r.promotion_id=v_promo.id and r.user_id=p_user_id)+(select count(*) from public.payment_intents i where i.promotion_id=v_promo.id and i.user_id=p_user_id and i.status='pending' and i.expires_at>now())>=v_promo.per_user_limit then raise exception 'Your redemption limit is reached'; end if;
  if v_promo.discount_type='percentage' then v_discount:=floor(v_plan.price_usdc*100*v_promo.discount_value/100)::integer;
  else v_discount:=round(v_promo.discount_value*100)::integer; end if;
  v_snapshot:=jsonb_build_object('id',v_promo.id,'name',v_promo.name,'version',v_promo.version,'discountType',v_promo.discount_type,'discountValue',v_promo.discount_value,'endAt',v_promo.end_at,'code',v_promo.promo_code);
 end if;
 v_final:=v_plan.price_usdc*100-v_discount;
 if v_final<=0 then raise exception 'Promotional price must remain greater than zero'; end if;
 select id into v_intent.plan_version_id from public.membership_plan_versions where plan_id=p_plan_id and effective_at<=now() order by effective_at desc,id desc limit 1;
 for v_try in 1..100 loop
  v_base:=v_final::bigint*10000+1+floor(random()*9999)::bigint;
  begin
   insert into public.payment_intents(idempotency_key,user_id,plan_id,amount_usdc_base_units,receiving_wallet,receiving_token_account,expires_at,regular_price_usd_cents,discount_amount_usd_cents,final_price_usd_cents,promotion_id,promotion_version,promotion_snapshot,plan_version_id)
   values(p_idempotency_key,p_user_id,p_plan_id,v_base,p_receiving_wallet,p_receiving_token_account,now()+make_interval(mins=>p_expiry_minutes),v_plan.price_usdc*100,v_discount,v_final,v_promo.id,v_promo.version,v_snapshot,v_intent.plan_version_id) returning * into v_intent;
   return v_intent;
  exception when unique_violation then null; end;
 end loop;
 raise exception 'Could not allocate a unique payment amount';
end $$;
revoke all on function public.create_usdc_payment_intent_with_promotion(uuid,text,text,text,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.create_usdc_payment_intent_with_promotion(uuid,text,text,text,integer,uuid,text) to service_role;

create or replace function public.record_promotion_redemption_after_approval()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare i public.payment_intents; s public.user_subscriptions;
begin
 if new.status='approved' and new.intent_id is not null then
  select * into i from public.payment_intents where id=new.intent_id;
  if i.promotion_id is not null then
   select * into s from public.user_subscriptions where user_id=i.user_id and plan_id=i.plan_id and activated_at>=i.created_at order by activated_at desc limit 1;
   insert into public.subscription_promotion_redemptions(promotion_id,promotion_version,user_id,subscription_id,payment_id,plan_id,regular_price_usd_cents,discount_amount_usd_cents,final_price_usd_cents)
   values(i.promotion_id,i.promotion_version,i.user_id,s.id,i.id,i.plan_id,i.regular_price_usd_cents,i.discount_amount_usd_cents,i.final_price_usd_cents)
   on conflict(payment_id) do nothing;
  end if;
 end if;
 return new;
end $$;
drop trigger if exists record_promotion_redemption on public.crypto_payments;
create trigger record_promotion_redemption after insert or update of status on public.crypto_payments for each row execute function public.record_promotion_redemption_after_approval();

-- Keep rewards bound to the immutable entitlement purchased with each subscription.
create or replace function public.credit_stacked_chat_reward(p_user_id uuid,p_chat_request_id uuid,p_completed_at timestamptz)
returns integer language plpgsql security definer set search_path=public as $$
declare s record; contribution integer; inserted integer; total integer:=0; v_daily_earned integer; v_day_start timestamptz;
begin
 if p_completed_at>now()+interval '1 minute' then raise exception 'Completion timestamp cannot be in the future'; end if;
 v_day_start:=date_trunc('day',p_completed_at at time zone 'UTC') at time zone 'UTC';
 for s in select id,earned_diamonds,diamonds_per_chat_snapshot,monthly_diamond_cap_snapshot,daily_chat_limit_snapshot
   from public.user_subscriptions where user_id=p_user_id and status='active' and activated_at<=p_completed_at and p_completed_at<expires_at
   order by id for update loop
  select coalesce(sum(diamonds),0)::integer into v_daily_earned from public.chat_reward_ledger where subscription_id=s.id and completed_at>=v_day_start and completed_at<v_day_start+interval '1 day';
  contribution:=least(s.diamonds_per_chat_snapshot,greatest(0,s.monthly_diamond_cap_snapshot-s.earned_diamonds),greatest(0,s.daily_chat_limit_snapshot*s.diamonds_per_chat_snapshot-v_daily_earned));
  if contribution<=0 then continue; end if;
  inserted:=null;
  insert into public.chat_reward_ledger(user_id,chat_request_id,subscription_id,diamonds,completed_at)
  values(p_user_id,p_chat_request_id,s.id,contribution,p_completed_at) on conflict(chat_request_id,subscription_id) do nothing returning diamonds into inserted;
  if inserted is not null then update public.user_subscriptions set earned_diamonds=earned_diamonds+inserted,updated_at=now() where id=s.id; total:=total+inserted; end if;
 end loop;
 if total>0 then
  insert into public.diamond_wallets(user_id,available_diamonds) values(p_user_id,total) on conflict(user_id) do update set available_diamonds=public.diamond_wallets.available_diamonds+excluded.available_diamonds,updated_at=now();
  perform public.record_eligible_chat_earning(p_user_id,p_chat_request_id,total,'chat:'||p_chat_request_id::text,p_completed_at);
 end if;
 return total;
end $$;
revoke all on function public.credit_stacked_chat_reward(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.credit_stacked_chat_reward(uuid,uuid,timestamptz) to service_role;

-- Honor the immutable per-subscription daily allowance and entitlement values.
create or replace function public.reserve_eligible_chat_request(p_user_id uuid,p_chat_request_id uuid,p_utc_date date)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_limit integer; v_used integer; v_reset timestamptz; v_existing public.chat_reward_requests%rowtype; v_found boolean:=false;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if p_user_id is null or p_chat_request_id is null or p_utc_date<>(now() at time zone 'UTC')::date then raise exception 'Invalid chat request'; end if;
 perform pg_advisory_xact_lock(hashtextextended('chat-reward:'||p_user_id::text,0));
 select * into v_existing from public.chat_reward_requests where user_id=p_user_id and chat_request_id=p_chat_request_id for update; v_found:=found;
 if found and v_existing.status='completed' then return jsonb_build_object('state','completed','diamonds',v_existing.reward_diamonds::text); elsif found and v_existing.status='reserved' then return jsonb_build_object('state','reserved'); end if;
 select coalesce(sum(daily_chat_limit_snapshot),0)::integer into v_limit from public.user_subscriptions where user_id=p_user_id and status='active' and activated_at<=now() and expires_at>now();
 if v_limit=0 then select daily_chat_limit into v_limit from public.membership_plans where id='free' and enabled; end if;
 if coalesce(v_limit,0)<=0 then raise exception 'Chat is unavailable for this account'; end if;
 select coalesce((select max(reset_at) from public.admin_chat_quota_resets where user_id=p_user_id and utc_date=p_utc_date),date_trunc('day',now() at time zone 'UTC') at time zone 'UTC') into v_reset;
 select count(*)::integer into v_used from public.chat_reward_requests where user_id=p_user_id and utc_date=p_utc_date and created_at>=v_reset and status in ('reserved','completed');
 if v_used>=v_limit then raise exception 'Daily chat limit reached'; end if;
 if v_found then update public.chat_reward_requests set status='reserved',utc_date=p_utc_date,reward_diamonds=0,free_reward=false,created_at=now(),completed_at=null where user_id=p_user_id and chat_request_id=p_chat_request_id;
 else insert into public.chat_reward_requests(user_id,chat_request_id,utc_date) values(p_user_id,p_chat_request_id,p_utc_date); end if;
 return jsonb_build_object('state','reserved','dailyLimit',v_limit,'used',v_used+1);
end $$;
revoke all on function public.reserve_eligible_chat_request(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.reserve_eligible_chat_request(uuid,uuid,date) to service_role;

create or replace function public.get_authoritative_chat_entitlements(p_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_subs jsonb; v_count integer; v_daily integer; v_rate integer; v_chats integer; v_reset timestamptz; v_free_earned bigint; v_free_cap integer; v_free_rate integer;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if p_user_id is null then raise exception 'User is required'; end if;
 select count(*)::integer,coalesce(sum(s.daily_chat_limit_snapshot),0)::integer,
  coalesce(sum(least(s.diamonds_per_chat_snapshot,greatest(0,s.monthly_diamond_cap_snapshot-s.earned_diamonds))),0)::integer,
  coalesce(jsonb_agg(jsonb_build_object('id',s.id,'planId',s.plan_id,'planName',p.name,'activatedAt',s.activated_at,'expiresAt',s.expires_at,'earnedDiamonds',s.earned_diamonds,'dailyChatLimit',s.daily_chat_limit_snapshot,'diamondsPerEligibleChat',s.diamonds_per_chat_snapshot,'monthlyDiamondCap',s.monthly_diamond_cap_snapshot,'remainingDiamondCapacity',greatest(0,s.monthly_diamond_cap_snapshot-s.earned_diamonds),'eligibleDiamondRate',least(s.diamonds_per_chat_snapshot,greatest(0,s.monthly_diamond_cap_snapshot-s.earned_diamonds))) order by s.activated_at),'[]'::jsonb)
 into v_count,v_daily,v_rate,v_subs from public.user_subscriptions s join public.membership_plans p on p.id=s.plan_id where s.user_id=p_user_id and s.status='active' and s.activated_at<=now() and s.expires_at>now();
 if v_count=0 then
  select daily_chat_limit,diamonds_per_chat,monthly_diamond_cap into v_daily,v_free_rate,v_free_cap from public.membership_plans where id='free' and enabled;
  select coalesce(sum(reward_diamonds),0) into v_free_earned from public.chat_reward_requests where user_id=p_user_id and free_reward and status='completed' and completed_at>now()-interval '30 days';
  v_rate:=least(v_free_rate::bigint,greatest(0,v_free_cap::bigint-v_free_earned))::integer;
 end if;
 select coalesce((select max(reset_at) from public.admin_chat_quota_resets where user_id=p_user_id and utc_date=(now() at time zone 'UTC')::date),date_trunc('day',now() at time zone 'UTC') at time zone 'UTC') into v_reset;
 select count(*)::integer into v_chats from public.chat_reward_requests where user_id=p_user_id and utc_date=(now() at time zone 'UTC')::date and created_at>=v_reset and status in ('reserved','completed');
 return jsonb_build_object('activeSubscriptions',v_subs,'activeSubscriptionCount',v_count,'dailyChatLimit',coalesce(v_daily,0),'eligibleDiamondsPerChat',coalesce(v_rate,0),'dailyChats',v_chats,'isFreeFallback',v_count=0,'dailyResetAt',v_reset);
end $$;
revoke all on function public.get_authoritative_chat_entitlements(uuid) from public,anon,authenticated;
grant execute on function public.get_authoritative_chat_entitlements(uuid) to service_role;

commit;
