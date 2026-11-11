-- READ ONLY. Run by an authorized operator against staging first.
-- Results requiring review are diagnostics, never permission to repair history.
begin read only;

-- Existing source uniqueness is also checked transactionally by migration 004.
select source_chat_request_id,count(*) representations
from public.referral_commission_events
group by source_chat_request_id having count(*)>1;

-- Detect historical summaries not backed by the events assigned to that batch.
-- This can identify the old cross-date race; investigate any legacy/import exceptions.
select s.id,s.settlement_date_utc,s.total_eligible_source_diamonds,
 coalesce(sum(e.eligible_source_diamonds),0) assigned_source_diamonds
from public.referral_daily_settlements s
left join public.referral_commission_events e on e.settlement_id=s.id
where s.status='complete'
group by s.id
having s.total_eligible_source_diamonds<>coalesce(sum(e.eligible_source_diamonds),0);

select status,count(*) from public.referral_daily_settlements group by status;

-- Quantify historical chat issuance omitted by event-only minting definitions.
with historical as (
 select l.diamonds::numeric amount from public.chat_reward_ledger l
 where not exists(select 1 from public.eligible_chat_earning_events e
  where e.user_id=l.user_id and e.chat_request_id=l.chat_request_id)
 union all
 select r.reward_diamonds::numeric from public.chat_reward_requests r
 where r.status='completed' and r.free_reward and r.reward_diamonds>0
  and not exists(select 1 from public.eligible_chat_earning_events e
   where e.user_id=r.user_id and e.chat_request_id=r.chat_request_id)
  and not exists(select 1 from public.chat_reward_ledger l
   where l.user_id=r.user_id and l.chat_request_id=r.chat_request_id)
) select coalesce(sum(amount),0) historical_fallback_minting from historical;

select count(*) allocation_accounting_discrepancies
from public.subscription_reward_allocations a
left join public.chat_reward_requests r using(user_id,chat_request_id)
left join public.eligible_chat_earning_events e using(user_id,chat_request_id)
where a.status='completed' and
 (r.status is distinct from 'completed' or r.reward_diamonds is distinct from a.diamonds
  or e.eligible_diamonds is distinct from a.diamonds);

select coalesce(sum(available_diamonds),0) available,
 coalesce(sum(reserved_diamonds),0) reserved,coalesce(sum(burned_diamonds),0) wallet_burn_counter
from public.diamond_wallets;
select public.get_public_diamond_totals();
select effective_at from public.subscription_reward_policy_activation;
select id,effective_at from public.membership_reward_policy_schedules order by effective_at;
rollback;
