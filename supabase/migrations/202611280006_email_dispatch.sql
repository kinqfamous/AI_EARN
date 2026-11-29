begin;
set local lock_timeout = '5s';

create schema if not exists email_delivery_private;
revoke all on schema email_delivery_private from public, anon, authenticated, service_role;

create table email_delivery_private.sender_lease (
  singleton boolean primary key default true check (singleton),
  run_id uuid not null,
  expires_at timestamptz not null,
  cooling_down boolean not null default false
);
alter table email_delivery_private.sender_lease enable row level security;

-- pg_net can grant PUBLIC access to the request queue. Its headers can contain
-- server credentials, so restrict that relation when the extension is present.
do $$
begin
  if to_regclass('net.http_request_queue') is not null then
    revoke all on table net.http_request_queue from public,anon,authenticated;
  end if;
end $$;

create function email_delivery_private.urgent(template_id text)
returns boolean language sql immutable set search_path='' as $$
  select template_id in ('password_changed','payment_confirmation','withdrawal_requested','withdrawal_paid','account_upgrade');
$$;

-- The outbox is authoritative. pg_net issues the request after commit, and a
-- missing, failed or interrupted wakeup leaves the original row due for recovery.
create function email_delivery_private.wake_urgent()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  endpoint text;
  credential text;
  project_key text;
begin
  if current_setting('aiearn.email_urgent_wakeup',true)='sent' or not exists(
    select 1 from inserted_rows r where r.campaign_id is null and r.status='queued'
      and r.attempts=0 and r.available_at<=clock_timestamp() and email_delivery_private.urgent(r.template_id)
  ) then return null; end if;
  if to_regclass('vault.decrypted_secrets') is null or to_regclass('net.http_request_queue') is null
    or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then
    return null;
  end if;

  if has_table_privilege('anon','net.http_request_queue','SELECT')
    or has_table_privilege('authenticated','net.http_request_queue','SELECT')
    or has_table_privilege('anon','vault.decrypted_secrets','SELECT')
    or has_table_privilege('authenticated','vault.decrypted_secrets','SELECT') then
    raise warning 'Urgent email wakeup requires private Vault and pg_net request relations';
    return null;
  end if;

  select max(decrypted_secret) filter(where name='email_urgent_worker_url'),
         max(decrypted_secret) filter(where name='email_urgent_worker_secret'),
         max(decrypted_secret) filter(where name='email_urgent_project_key')
    into endpoint,credential,project_key
  from vault.decrypted_secrets
  where name in ('email_urgent_worker_url','email_urgent_worker_secret','email_urgent_project_key');

  if endpoint is null or endpoint !~ '^https://[a-z0-9]+[.]supabase[.]co/functions/v1/send-emails$'
    or length(coalesce(credential,''))<32 or coalesce(project_key,'')='' then return null; end if;

  perform net.http_post(url:=endpoint, body:='{}'::jsonb,
    headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||credential,'apikey',project_key,'X-Email-Dispatch-Mode','urgent'),
    timeout_milliseconds:=12000);
  perform set_config('aiearn.email_urgent_wakeup','sent',true);
  return null;
exception when others then
  raise warning 'Urgent email wakeup could not be queued (SQLSTATE %)', SQLSTATE;
  return null;
end $$;

create trigger email_wake_urgent after insert on public.email_outbox
  referencing new table as inserted_rows for each statement execute function email_delivery_private.wake_urgent();

create index email_outbox_lease_recovery on public.email_outbox(locked_at) where status='sending';

create function public.claim_email_dispatch(p_run uuid,p_urgent boolean,p_limit integer,p_recover boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  active email_delivery_private.sender_lease;
  rows jsonb;
begin
  if not pg_try_advisory_xact_lock(hashtext('aiearn-email-dispatch')) then
    return jsonb_build_object('busy',true,'rows','[]'::jsonb);
  end if;
  select * into active from email_delivery_private.sender_lease where singleton;
  if active.expires_at>clock_timestamp() and active.run_id<>p_run then
    return jsonb_build_object('busy',true,'rows','[]'::jsonb,'retry_ms',
      case when active.cooling_down then greatest(0,ceil(extract(epoch from active.expires_at-clock_timestamp())*1000)::integer) end);
  end if;

  if p_recover and not p_urgent then
    with retired as (
      update public.email_outbox set status='failed',terminal_failure=true,locked_at=null,
        last_error='MAX_ATTEMPTS_AFTER_EXPIRED_WORKER_LEASE'
      where status='sending' and attempts>=8 and locked_at<now()-interval '10 minutes'
      returning campaign_recipient_id
    )
    update public.campaign_recipients r set status='failed',error='MAX_ATTEMPTS_AFTER_EXPIRED_WORKER_LEASE'
    where r.status in ('queued','sending') and r.id in (select campaign_recipient_id from retired);
  end if;

  with picked as (
    select e.id,e.created_at,(e.campaign_id is null and email_delivery_private.urgent(e.template_id)) as urgent
    from public.email_outbox e
    where not e.terminal_failure and e.available_at<=now() and e.attempts<8
      and (
        (p_urgent and e.status='queued' and e.attempts=0 and e.campaign_id is null and email_delivery_private.urgent(e.template_id))
        or
        (not p_urgent and (e.status in ('queued','failed') or (e.status='sending' and e.locked_at<now()-interval '10 minutes'))
          and (e.campaign_id is null or not exists(
            select 1 from public.email_campaigns c where c.id=e.campaign_id and c.status in ('preparing','scheduled')
          )))
      )
    order by urgent desc,e.created_at,e.id
    for update of e skip locked limit greatest(1,least(p_limit,25))
  ), claimed as (
    update public.email_outbox e set status='sending',locked_at=now(),attempts=e.attempts+1
    from picked p where e.id=p.id returning e.*,p.urgent
  )
  select coalesce(jsonb_agg(to_jsonb(c)-'urgent' order by c.urgent desc,c.created_at,c.id),'[]'::jsonb)
    into rows from claimed c;

  if jsonb_array_length(rows)>0 and active.run_id is distinct from p_run then
    insert into email_delivery_private.sender_lease(singleton,run_id,expires_at)
    values(true,p_run,clock_timestamp()+interval '30 seconds')
    on conflict(singleton) do update set run_id=excluded.run_id,expires_at=excluded.expires_at,cooling_down=false;
  end if;
  return jsonb_build_object('busy',false,'rows',rows);
end $$;

create function public.release_email_dispatch(p_run uuid,p_cooldown_ms integer default 0)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_cooldown_ms>0 then
    update email_delivery_private.sender_lease set expires_at=clock_timestamp()
      +least(p_cooldown_ms,3600000)*interval '1 millisecond', cooling_down=true
    where singleton and run_id=p_run;
  else
    delete from email_delivery_private.sender_lease where singleton and run_id=p_run;
  end if;
end $$;

revoke all on all functions in schema email_delivery_private from public,anon,authenticated,service_role;
revoke all on function public.claim_email_dispatch(uuid,boolean,integer,boolean),public.release_email_dispatch(uuid,integer) from public,anon,authenticated;
grant execute on function public.claim_email_dispatch(uuid,boolean,integer,boolean),public.release_email_dispatch(uuid,integer) to service_role;
notify pgrst,'reload schema';
commit;
