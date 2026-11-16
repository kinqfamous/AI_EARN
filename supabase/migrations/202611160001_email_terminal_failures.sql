-- Required before the updated email worker. No financial tables or permissions change.
-- Terminal invalid messages must remain inspectable without consuming every future batch.
begin;
set local lock_timeout = '5s';
alter table public.email_outbox add column terminal_failure boolean not null default false;

create or replace function public.claim_email_outbox(p_limit integer default 25)
returns setof public.email_outbox language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 update public.email_outbox set status='failed',locked_at=null,last_error='MAX_ATTEMPTS_AFTER_EXPIRED_WORKER_LEASE'
  where status='sending' and attempts>=8 and locked_at<now()-interval '10 minutes';
 update public.campaign_recipients r set status='failed',error='MAX_ATTEMPTS_AFTER_EXPIRED_WORKER_LEASE'
  where r.status in ('queued','sending') and exists(select 1 from public.email_outbox e where e.campaign_recipient_id=r.id and e.status='failed' and e.last_error='MAX_ATTEMPTS_AFTER_EXPIRED_WORKER_LEASE');
 return query with picked as (
   select id from public.email_outbox where not terminal_failure
    and (status in ('queued','failed') or (status='sending' and locked_at<now()-interval '10 minutes'))
    and available_at<=now() and attempts<8
   order by created_at for update skip locked limit greatest(1,least(p_limit,100))
 ), claimed as (
   update public.email_outbox e set status='sending',locked_at=now(),attempts=attempts+1 from picked where e.id=picked.id returning e.*
 ) select * from claimed;
end $$;
revoke all on function public.claim_email_outbox(integer) from public,anon,authenticated;
grant execute on function public.claim_email_outbox(integer) to service_role;
commit;
