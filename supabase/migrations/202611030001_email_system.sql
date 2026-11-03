-- Durable transactional email, consent, campaigns, and delivery audit.
create extension if not exists pgcrypto;

create table if not exists public.email_templates (
  id text primary key,
  category text not null check (category in ('transactional','marketing')),
  subject text not null,
  html_body text not null,
  text_body text not null,
  allowed_variables text[] not null default '{}',
  version integer not null default 1 check (version > 0),
  updated_at timestamptz not null default now()
);
create table if not exists public.email_template_versions (
  template_id text not null references public.email_templates(id), version integer not null,
  snapshot jsonb not null, changed_by uuid references auth.users(id), created_at timestamptz not null default now(),
  primary key(template_id,version)
);
create table if not exists public.email_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  marketing_opt_in boolean not null default false,
  consent_at timestamptz,
  consent_source text,
  updated_at timestamptz not null default now(),
  check ((marketing_opt_in and consent_at is not null) or not marketing_opt_in)
);
create table if not exists public.email_suppressions (
  email text primary key, reason text not null, source text not null, created_at timestamptz not null default now()
);
create table if not exists public.email_campaigns (
  id uuid primary key default gen_random_uuid(), created_by uuid not null references auth.users(id),
  audience text not null check (audience in ('verified_users','marketing_subscribers')),
  subject text not null, html_body text not null, text_body text not null,
  status text not null default 'preparing' check (status in ('preparing','scheduled','queued','sending','completed','cancelled','failed')),
  scheduled_at timestamptz, created_at timestamptz not null default now(), completed_at timestamptz
);
create table if not exists public.campaign_recipients (
  id uuid primary key default gen_random_uuid(), campaign_id uuid not null references public.email_campaigns(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade, email text not null,
  status text not null default 'queued' check (status in ('queued','sending','sent','delivered','bounced','complained','failed','suppressed')),
  provider_id text, error text, sent_at timestamptz, unique(campaign_id,user_id)
);
create table if not exists public.email_outbox (
  id uuid primary key default gen_random_uuid(), event_key text not null unique,
  user_id uuid not null references auth.users(id) on delete restrict, recipient_email text not null,
  template_id text not null references public.email_templates(id), template_version integer not null,
  variables jsonb not null default '{}', status text not null default 'queued' check (status in ('queued','sending','sent','failed','suppressed')),
  campaign_recipient_id uuid references public.campaign_recipients(id),
  campaign_id uuid references public.email_campaigns(id),
  attempts integer not null default 0, available_at timestamptz not null default now(), locked_at timestamptz,
  provider_id text, last_error text, created_at timestamptz not null default now(), sent_at timestamptz
);
create index if not exists email_outbox_ready on public.email_outbox(available_at,created_at) where status in ('queued','failed');
create table if not exists public.email_delivery_logs (
  id uuid primary key default gen_random_uuid(), outbox_id uuid references public.email_outbox(id),
  campaign_recipient_id uuid references public.campaign_recipients(id), recipient_email text not null,
  provider text not null default 'resend', provider_id text, event_type text not null,
  detail jsonb not null default '{}', created_at timestamptz not null default now()
);
create index if not exists email_delivery_logs_recent on public.email_delivery_logs(created_at desc);
create unique index if not exists email_delivery_logs_webhook_event_unique
 on public.email_delivery_logs((detail->>'event_id')) where detail ? 'event_id';
create table if not exists public.email_webhook_events (
  event_id text primary key, event_type text not null, provider_id text, received_at timestamptz not null default now()
);

alter table public.email_templates enable row level security;
alter table public.email_template_versions enable row level security;
alter table public.email_preferences enable row level security;
alter table public.email_suppressions enable row level security;
alter table public.email_campaigns enable row level security;
alter table public.campaign_recipients enable row level security;
alter table public.email_outbox enable row level security;
alter table public.email_delivery_logs enable row level security;
alter table public.email_webhook_events enable row level security;
revoke all on public.email_templates,public.email_template_versions,public.email_preferences,public.email_suppressions,
 public.email_campaigns,public.campaign_recipients,public.email_outbox,public.email_delivery_logs,public.email_webhook_events from anon,authenticated;
grant select,insert,update on public.email_preferences to service_role;
grant select,insert,update,delete on public.email_templates,public.email_campaigns to service_role;
grant select,insert on public.email_template_versions,public.email_delivery_logs,public.email_webhook_events to service_role;
grant select,insert,update on public.campaign_recipients to service_role;
grant select,insert,update on public.email_outbox to service_role;
grant select,insert,delete on public.email_suppressions to service_role;

create or replace function public.email_template_version_before_update() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 new.version:=old.version+1; new.updated_at:=now();
 return new;
end $$;
create or replace function public.email_template_version_snapshot() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 insert into public.email_template_versions(template_id,version,snapshot)
 values(new.id,new.version,jsonb_build_object('category',new.category,'subject',new.subject,'html_body',new.html_body,'text_body',new.text_body,'allowed_variables',new.allowed_variables));
 return new;
end $$;
drop trigger if exists email_template_versions_capture on public.email_templates;
drop trigger if exists email_template_versions_increment on public.email_templates;
create trigger email_template_versions_increment before update on public.email_templates for each row execute function public.email_template_version_before_update();
create trigger email_template_versions_capture after insert or update on public.email_templates for each row execute function public.email_template_version_snapshot();

create or replace function public.create_email_campaign(p_actor uuid,p_audience text,p_subject text,p_html text,p_text text,p_scheduled_at timestamptz default null)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_campaign uuid; v_role text;
begin
 select role into v_role from public.admin_staff_roles where user_id=p_actor;
 if v_role<>'super_admin' then raise exception 'Super Admin required'; end if;
 -- Arbitrary composed email is only permitted for consented marketing recipients.
 -- Operational mail is sent through event-specific transactional templates.
 if p_audience<>'marketing_subscribers' or length(trim(p_subject)) not between 1 and 160 then raise exception 'Only consented marketing campaigns may be composed'; end if;
 insert into public.email_campaigns(created_by,audience,subject,html_body,text_body,status,scheduled_at)
 values(p_actor,p_audience,p_subject,p_html,p_text,'preparing',p_scheduled_at)
 returning id into v_campaign;
 insert into public.campaign_recipients(campaign_id,user_id,email)
 select v_campaign,u.id,lower(u.email) from auth.users u join public.email_preferences p on p.user_id=u.id and p.marketing_opt_in
  where u.email is not null and u.email_confirmed_at is not null
    and not exists(select 1 from public.email_suppressions s where s.email=lower(u.email));
 return v_campaign;
end $$;
revoke all on function public.create_email_campaign(uuid,text,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.create_email_campaign(uuid,text,text,text,text,timestamptz) to service_role;
create or replace function public.create_operational_email_notice(
 p_actor uuid,p_service text,p_notice text,p_started_at timestamptz,p_expected_at timestamptz default null,p_scheduled_at timestamptz default null
) returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_campaign uuid; v_role text; v_service_name text;
begin
 select role into v_role from public.admin_staff_roles where user_id=p_actor;
 if v_role<>'super_admin' then raise exception 'Super Admin required'; end if;
 if p_service is null or p_service not in ('chat','payments','subscriptions','withdrawals','account_access') then raise exception 'Invalid service'; end if;
 if p_notice is null or p_notice not in ('maintenance_scheduled','service_interruption','service_restored') then raise exception 'Invalid operational notice'; end if;
 if p_started_at is null or (p_expected_at is not null and p_expected_at<p_started_at) then raise exception 'Invalid notice time'; end if;
 v_service_name:=case p_service when 'chat' then 'AI chat' when 'payments' then 'Payments' when 'subscriptions' then 'Subscriptions' when 'withdrawals' then 'Withdrawals' else 'Account access' end;
 insert into public.email_campaigns(created_by,audience,subject,html_body,text_body,status,scheduled_at)
 values(p_actor,'verified_users','AI EARN service notice: '||v_service_name,
  '<div style="font-family:Arial;background:#fff;color:#111;padding:28px;border-top:6px solid #d4af37"><h1>AI EARN</h1><h2>{{notice_label}}</h2><p>Service: {{service_name}}</p><p>Started: {{started_at}}</p><p>{{expected_resolution}}</p><p>This operational notice was sent to verified account addresses.</p></div>',
  'AI EARN service notice: {{notice_label}}. Service: {{service_name}}. Started: {{started_at}}. {{expected_resolution}}. This operational notice was sent to verified account addresses.',
  'preparing',p_scheduled_at) returning id into v_campaign;
 insert into public.campaign_recipients(campaign_id,user_id,email)
 select v_campaign,u.id,lower(u.email) from auth.users u where u.email is not null and u.email_confirmed_at is not null
 and not exists(select 1 from public.email_suppressions s where s.email=lower(u.email));
 return v_campaign;
end $$;
revoke all on function public.create_operational_email_notice(uuid,text,text,timestamptz,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.create_operational_email_notice(uuid,text,text,timestamptz,timestamptz,timestamptz) to service_role;
create or replace function public.count_verified_email_users() returns bigint language sql security definer set search_path=pg_catalog,public as $$
 select count(*) from auth.users where email is not null and email_confirmed_at is not null
$$;
create or replace function public.count_marketing_email_subscribers() returns bigint language sql security definer set search_path=pg_catalog,public as $$
 select count(*) from auth.users u join public.email_preferences p on p.user_id=u.id and p.marketing_opt_in
 where u.email is not null and u.email_confirmed_at is not null and not exists(select 1 from public.email_suppressions s where s.email=lower(u.email))
$$;
revoke all on function public.count_verified_email_users(),public.count_marketing_email_subscribers() from public,anon,authenticated;
grant execute on function public.count_verified_email_users(),public.count_marketing_email_subscribers() to service_role;

insert into public.email_templates(id,category,subject,html_body,text_body,allowed_variables) values
('payment_confirmation','transactional','Payment confirmed — AI EARN','<div style="font-family:Arial;background:#fff;color:#111;padding:28px;border-top:6px solid #f4c430"><h1>AI EARN</h1><h2>Payment confirmed</h2><p>Your {{tier}} subscription payment of {{price}} USDC was verified.</p><p>Reference: {{signature}}</p></div>','AI EARN: Your {{tier}} subscription payment of {{price}} USDC was verified. Reference: {{signature}}.','{tier,price,signature}'),
('account_upgrade','transactional','Your AI EARN account was upgraded','<div style="font-family:Arial;background:#fff;color:#111;padding:28px;border-top:6px solid #d4af37"><h1>AI EARN</h1><h2>Account upgraded</h2><p>{{tier}} · {{price}} USDC</p><p>Starts {{start_date}} and expires {{expiration_date}}.</p><p>Daily diamond allowance: {{daily_allowance}}.</p></div>','AI EARN account upgraded to {{tier}} for {{price}} USDC. Starts {{start_date}}, expires {{expiration_date}}. Daily allowance: {{daily_allowance}} diamonds.','{tier,price,start_date,expiration_date,daily_allowance}'),
('subscription_expiration','transactional','Your AI EARN subscription expired','<div style="font-family:Arial;background:#fff;color:#111;padding:28px;border-top:6px solid #f4c430"><h1>AI EARN</h1><p>Your {{tier}} subscription expired on {{expiration_date}}. {{active_plans_notice}}</p></div>','Your {{tier}} subscription expired on {{expiration_date}}. {{active_plans_notice}}','{tier,expiration_date,active_plans_notice}'),
('operational_notice','transactional','AI EARN service notice: {{service_name}}','<div style="font-family:Arial;background:#fff;color:#111;padding:28px;border-top:6px solid #d4af37"><h1>AI EARN</h1><h2>{{notice_label}}</h2><p>Service: {{service_name}}</p><p>Started: {{started_at}}</p><p>{{expected_resolution}}</p><p>This operational notice was sent to verified account addresses.</p></div>','AI EARN service notice: {{notice_label}}. Service: {{service_name}}. Started: {{started_at}}. {{expected_resolution}}. This operational notice was sent to verified account addresses.','{service_name,notice_label,started_at,expected_resolution}'),
('withdrawal_requested','transactional','AI EARN withdrawal received','<div style="font-family:Arial;background:#fff;color:#111;padding:28px;border-top:6px solid #d4af37"><h1>AI EARN</h1><p>Withdrawal: {{amount}} USDC · fee {{fee}} USDC · net {{net}} USDC</p><p>Destination: {{wallet}}</p><p>Processing may take up to {{processing_hours}} hours.</p></div>','Withdrawal received: {{amount}} USDC, fee {{fee}} USDC, net {{net}} USDC to {{wallet}}. Processing may take up to {{processing_hours}} hours.','{amount,fee,net,wallet,processing_hours}'),
('withdrawal_paid','transactional','Your AI EARN withdrawal is complete','<div style="font-family:Arial;background:#fff;color:#111;padding:28px;border-top:6px solid #f4c430"><h1>AI EARN</h1><p>{{net}} USDC was sent to {{wallet}}.</p><p><a href="{{solscan_url}}">View finalized transaction</a></p></div>','Your withdrawal of {{net}} USDC to {{wallet}} is complete. Transaction: {{solscan_url}}','{net,wallet,signature,solscan_url}'),
('password_changed','transactional','Your AI EARN password was changed','<div style="font-family:Arial;background:#fff;color:#111;padding:28px;border-top:6px solid #d4af37"><h1>AI EARN</h1><p>Your password was changed. If this was not you, secure your account immediately.</p></div>','Your AI EARN password was changed. If this was not you, secure your account immediately.','{}')
on conflict(id) do nothing;

create or replace function public.enqueue_transactional_email(p_event text,p_user uuid,p_template text,p_vars jsonb)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_email text; v_version integer;
begin
 select lower(email) into v_email from auth.users where id=p_user and email_confirmed_at is not null;
 if v_email is null then return; end if;
 select version into v_version from public.email_templates where id=p_template and category='transactional';
 if v_version is null then return; end if;
 insert into public.email_outbox(event_key,user_id,recipient_email,template_id,template_version,variables)
 values(p_event,p_user,v_email,p_template,v_version,coalesce(p_vars,'{}'::jsonb)) on conflict(event_key) do nothing;
end $$;
revoke all on function public.enqueue_transactional_email(text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.enqueue_transactional_email(text,uuid,text,jsonb) to service_role;

-- These triggers run in the same transaction as each financial state change.
create or replace function public.email_financial_event_trigger() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare n jsonb:=to_jsonb(new); o jsonb:=case when tg_op='INSERT' then '{}'::jsonb else to_jsonb(old) end;
 v_user uuid; v_id text; v_status text; v_template text; v_vars jsonb:='{}'::jsonb; v_plan text; v_price numeric;
begin
 v_user:=nullif(n->>'user_id','')::uuid; v_id:=coalesce(n->>'id',n->>'signature'); v_status:=n->>'status';
 begin
 if tg_table_name='crypto_payments' and v_status='approved' and o->>'status' is distinct from 'approved' and n->>'intent_id' is not null then
   select plan_id,coalesce(final_price_usd_cents::numeric/100,(amount_usdc_base_units::numeric/1000000))
     into v_plan,v_price from public.payment_intents where id=(n->>'intent_id')::uuid;
   perform public.enqueue_transactional_email('payment:'||v_id||':confirmed',v_user,'payment_confirmation',jsonb_build_object('tier',v_plan,'price',to_char(coalesce(v_price,(n->>'amount_usdc_base_units')::numeric/1000000),'FM999999990.00'),'signature',v_id));
 elsif tg_table_name='user_subscriptions' and tg_op='INSERT' and v_status='active' then
   perform public.enqueue_transactional_email('subscription:'||v_id||':activated',v_user,'account_upgrade',jsonb_build_object('tier',n->>'plan_id','price',to_char(coalesce((n->>'price_usdc_cents')::numeric/100,0),'FM999999990.00'),'start_date',n->>'activated_at','expiration_date',n->>'expires_at','daily_allowance',(coalesce((n->>'daily_chat_limit_snapshot')::bigint,0)*coalesce((n->>'diamonds_per_chat_snapshot')::bigint,0))::text));
 elsif tg_table_name='user_subscriptions' and v_status='expired' and o->>'status'='active' then
   perform public.enqueue_transactional_email('subscription:'||v_id||':expired',v_user,'subscription_expiration',jsonb_build_object('tier',n->>'plan_id','expiration_date',n->>'expires_at','active_plans_notice',case when exists(select 1 from public.user_subscriptions s where s.user_id=v_user and s.status='active' and s.expires_at>now() and s.id<>(n->>'id')::uuid) then 'Other active plans remain on your account.' else '' end));
 elsif tg_table_name='withdrawals' and tg_op='INSERT' then
   perform public.enqueue_transactional_email('withdrawal:'||v_id||':requested',v_user,'withdrawal_requested',jsonb_build_object('amount',to_char((n->>'gross_usdc_base_units')::numeric/1000000,'FM999999990.000000'),'fee',to_char((n->>'fee_usdc_base_units')::numeric/1000000,'FM999999990.000000'),'net',to_char((n->>'net_usdc_base_units')::numeric/1000000,'FM999999990.000000'),'wallet',n->>'destination_wallet','processing_hours',coalesce(n->>'processing_notice_hours_snapshot','24')));
 elsif tg_table_name='withdrawals' and v_status='completed' and o->>'status' is distinct from 'completed' and n->>'verified_payout_signature' is not null then
   perform public.enqueue_transactional_email('withdrawal:'||v_id||':paid',v_user,'withdrawal_paid',jsonb_build_object('net',((n->>'net_usdc_base_units')::numeric/1000000)::text,'wallet',n->>'destination_wallet','signature',n->>'verified_payout_signature','solscan_url','https://solscan.io/tx/'||(n->>'verified_payout_signature')));
 end if;
 exception when others then
   raise warning 'Transactional email enqueue failed for table % (SQLSTATE %)',tg_table_name,SQLSTATE;
 end;
 return new;
end $$;
drop trigger if exists email_payment_event on public.payment_intents;
drop trigger if exists email_payment_event on public.crypto_payments;
create trigger email_payment_event after insert or update of status on public.crypto_payments for each row execute function public.email_financial_event_trigger();
drop trigger if exists email_subscription_event on public.user_subscriptions;
create trigger email_subscription_event after insert or update of status on public.user_subscriptions for each row execute function public.email_financial_event_trigger();
drop trigger if exists email_withdrawal_event on public.withdrawals;
create trigger email_withdrawal_event after insert or update of status on public.withdrawals for each row execute function public.email_financial_event_trigger();

create or replace function public.email_password_change_trigger() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if old.encrypted_password is distinct from new.encrypted_password then
   begin
     perform public.enqueue_transactional_email('password:'||new.id::text||':'||txid_current()::text,
       new.id,'password_changed','{}'::jsonb);
   exception when others then
     raise warning 'Password-change email enqueue failed (SQLSTATE %)',SQLSTATE;
   end;
 end if;
 return new;
end $$;
drop trigger if exists email_password_changed on auth.users;
create trigger email_password_changed after update of encrypted_password on auth.users for each row execute function public.email_password_change_trigger();

create or replace function public.claim_email_outbox(p_limit integer default 25)
returns setof public.email_outbox language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 update public.email_outbox set status='failed',locked_at=null,last_error='MAX_ATTEMPTS_AFTER_EXPIRED_WORKER_LEASE'
  where status='sending' and attempts>=8 and locked_at<now()-interval '10 minutes';
 update public.campaign_recipients r set status='failed',error='MAX_ATTEMPTS_AFTER_EXPIRED_WORKER_LEASE'
  where r.status in ('queued','sending') and exists(select 1 from public.email_outbox e where e.campaign_recipient_id=r.id and e.status='failed' and e.last_error='MAX_ATTEMPTS_AFTER_EXPIRED_WORKER_LEASE');
 return query with picked as (
   select id from public.email_outbox where (status in ('queued','failed') or (status='sending' and locked_at<now()-interval '10 minutes')) and available_at<=now()
    and attempts<8
   order by created_at for update skip locked limit greatest(1,least(p_limit,100))
 ), claimed as (
   update public.email_outbox e set status='sending',locked_at=now(),attempts=attempts+1 from picked where e.id=picked.id returning e.*
 ) select * from claimed;
end $$;
revoke all on function public.claim_email_outbox(integer) from public,anon,authenticated;
grant execute on function public.claim_email_outbox(integer) to service_role;

create or replace function public.expire_due_subscriptions() returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_count integer;
begin
 update public.user_subscriptions set status='expired',updated_at=now()
 where status='active' and expires_at<=now();
 get diagnostics v_count=row_count;
 return v_count;
end $$;
revoke all on function public.expire_due_subscriptions() from public,anon,authenticated;
grant execute on function public.expire_due_subscriptions() to service_role;

create or replace function public.sync_email_campaign_statuses() returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 update public.email_campaigns set status='queued' where status='scheduled' and scheduled_at<=now();
 update public.email_campaigns c set status='failed',completed_at=now()
 where c.status in ('queued','sending') and not exists(
   select 1 from public.campaign_recipients r where r.campaign_id=c.id and r.status in ('queued','sending')
 ) and exists(select 1 from public.campaign_recipients r where r.campaign_id=c.id and r.status='failed');
 update public.email_campaigns c set status='completed',completed_at=now()
 where c.status in ('queued','sending') and not exists(
   select 1 from public.campaign_recipients r where r.campaign_id=c.id and r.status in ('queued','sending')
 );
end $$;
revoke all on function public.sync_email_campaign_statuses() from public,anon,authenticated;
grant execute on function public.sync_email_campaign_statuses() to service_role;
