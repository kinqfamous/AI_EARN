-- Set the initial approved diamond-cap defaults without rewriting subscriptions
-- or any earned-diamond / wallet ledger data. A later explicit cap override is
-- preserved: unexpected values abort the migration and require review.
do $$
declare
  v_plan_count integer;
begin
  select count(*) into v_plan_count
  from public.membership_plans
  where id in ('free', 'starter', 'basic', 'pro', 'business', 'elite');

  if v_plan_count <> 6 then
    raise exception 'Expected all six membership plan rows before cap migration';
  end if;

  if exists (
    select 1
    from public.membership_plans p
    join (values
      ('free', 300, 100),
      ('starter', 750, 450),
      ('basic', 1200, 900),
      ('pro', 4500, 3000),
      ('business', 13500, 11500),
      ('elite', 36000, 25000)
    ) as expected(id, prior_seed_cap, approved_default_cap) on expected.id = p.id
    where p.monthly_diamond_cap not in (expected.prior_seed_cap, expected.approved_default_cap)
  ) then
    raise exception 'A membership cap differs from both its prior seed and approved default; inspect for an authorized override before applying';
  end if;
end $$;

update public.membership_plans p
set monthly_diamond_cap = expected.approved_default_cap,
    updated_at = now()
from (values
  ('free', 300, 100),
  ('starter', 750, 450),
  ('basic', 1200, 900),
  ('pro', 4500, 3000),
  ('business', 13500, 11500),
  ('elite', 36000, 25000)
) as expected(id, prior_seed_cap, approved_default_cap)
where p.id = expected.id
  and p.monthly_diamond_cap = expected.prior_seed_cap;

comment on column public.membership_plans.monthly_diamond_cap is
  'Initial cap configuration. Paid caps apply independently during each 30-day subscription period; Free applies over the rolling prior 30 days. Effective values may be changed through a reviewed configuration update.';
