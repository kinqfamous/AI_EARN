-- Serialize carry across dates and durably claim each source exactly once.
-- Existing settlements/events are retained; the new source journal begins empty.
begin;
do $$begin
 if exists(select 1 from public.referral_commission_events group by source_chat_request_id having count(*)>1) then
  raise exception 'Duplicate referral sources require administrator review; no records were changed';
 end if;
end $$;
create table public.referral_settlement_sources (
 event_id uuid primary key references public.referral_commission_events(id) on delete restrict,
 source_chat_request_id uuid not null unique references public.eligible_chat_earning_events(chat_request_id) on delete restrict,
 settlement_id uuid not null references public.referral_daily_settlements(id) on delete restrict,
 claimed_at timestamptz not null default clock_timestamp()
);
create index referral_settlement_sources_batch on public.referral_settlement_sources(settlement_id);
alter table public.referral_settlement_sources enable row level security;
revoke all on public.referral_settlement_sources from public,anon,authenticated,service_role;
grant select on public.referral_settlement_sources to service_role;
create trigger referral_settlement_sources_immutable before update or delete on public.referral_settlement_sources
 for each row execute function public.prevent_admin_audit_mutation();

create or replace function public.settle_referral_rewards(p_settlement_date date default (timezone('utc',now())::date-1))
returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_referrer uuid; v_pending bigint; v_source bigint; v_carry bigint; v_total bigint;
 v_whole bigint; v_id uuid; v_done integer:=0;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'Service role required'; end if;
 if p_settlement_date is null or p_settlement_date>=timezone('utc',now())::date then raise exception 'Only completed UTC days may be settled'; end if;
 for v_referrer in
  select distinct referrer_user_id from (
   select referrer_user_id from public.referral_commission_events where settlement_status='pending'
    and earned_at<((p_settlement_date+1)::timestamp at time zone 'UTC')
   union select referrer_user_id from public.referral_daily_settlements where fractional_units_carried_forward>0
  ) candidates order by referrer_user_id
 loop
  perform pg_advisory_xact_lock(hashtextextended('referral-settlement:'||v_referrer::text,0));
  -- A later completed settlement already consumed earlier pending sources/carry.
  -- Late sources are retained for the next new date, never replayed into old carry.
  if exists(select 1 from public.referral_daily_settlements where referrer_user_id=v_referrer
    and settlement_date_utc>=p_settlement_date and status='complete') then continue; end if;
  select coalesce((select fractional_units_carried_forward from public.referral_daily_settlements
   where referrer_user_id=v_referrer and status='complete' and settlement_date_utc<p_settlement_date
   order by settlement_date_utc desc limit 1),0) into v_carry;
  insert into public.referral_daily_settlements(referrer_user_id,settlement_date_utc,status)
   values(v_referrer,p_settlement_date,'processing') on conflict(referrer_user_id,settlement_date_utc) do nothing returning id into v_id;
  if v_id is null then continue; end if;
  -- Row locks and a source primary/unique key protect against competing source claims.
  with candidates as materialized (
   select e.id,e.source_chat_request_id from public.referral_commission_events e
   where e.referrer_user_id=v_referrer and e.settlement_status='pending'
    and e.earned_at<((p_settlement_date+1)::timestamp at time zone 'UTC') order by e.id for update
  ), claimed as (
   insert into public.referral_settlement_sources(event_id,source_chat_request_id,settlement_id)
    select id,source_chat_request_id,v_id from candidates on conflict do nothing returning event_id
  ), settled as (
   update public.referral_commission_events e set settlement_status='settled',settlement_id=v_id,settled_at=now()
    from claimed c where e.id=c.event_id and e.settlement_status='pending'
    returning e.commission_amount_fractional_units,e.eligible_source_diamonds
  ) select coalesce(sum(commission_amount_fractional_units),0),coalesce(sum(eligible_source_diamonds),0)
   into v_pending,v_source from settled;
  v_total:=v_pending+v_carry; v_whole:=v_total/10;
  if v_whole>0 then
   insert into public.referral_reward_ledger(referrer_user_id,settlement_id,diamonds,event_type,claimed_at)
    values(v_referrer,v_id,v_whole,'REFERRAL_COMMISSION',null);
  end if;
  update public.referral_daily_settlements set total_eligible_source_diamonds=v_source,
   total_commission_fractional_units=v_total,whole_diamonds_credited=v_whole,
   fractional_units_carried_forward=v_total%10,status='complete',processed_at=now() where id=v_id;
  v_done:=v_done+1;
 end loop;
 return v_done;
end $$;
revoke all on function public.settle_referral_rewards(date) from public,anon,authenticated;
grant execute on function public.settle_referral_rewards(date) to service_role;
commit;
