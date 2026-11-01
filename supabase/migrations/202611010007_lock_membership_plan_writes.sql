-- Membership economics are modified only by audited service-role RPCs.
-- The public catalog is served by /api/plans through the service role.
alter table public.membership_plans enable row level security;
revoke all on table public.membership_plans from public, anon, authenticated;
grant select, insert, update, delete on table public.membership_plans to service_role;
