begin;

create or replace function public.sync_email_campaign_statuses()
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  update public.email_campaigns set status='queued'
  where status='scheduled' and scheduled_at<=now();

  -- A terminal campaign is either failed or completed. Check for pending
  -- recipients once before choosing the final status.
  update public.email_campaigns c
  set status=case when exists (
    select 1 from public.campaign_recipients r where r.campaign_id=c.id and r.status='failed'
  ) then 'failed' else 'completed' end,
      completed_at=now()
  where c.status in ('queued','sending') and not exists (
    select 1 from public.campaign_recipients r where r.campaign_id=c.id and r.status in ('queued','sending')
  );
end $$;

commit;
