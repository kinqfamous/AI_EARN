-- Make plan-specific referral limits available to the public plan catalog.
-- NULL represents an unlimited plan. This does not change attribution rules.
alter table public.membership_plans
  add column if not exists referral_limit integer check (referral_limit >= 0);

update public.membership_plans
set referral_limit = case id
  when 'free' then 5
  when 'starter' then 20
  when 'basic' then 50
  else null
end
where id in ('free','starter','basic','pro','business','elite');
