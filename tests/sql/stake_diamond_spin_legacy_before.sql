-- Create real legacy state through the pre-Stake RPCs before applying the new migrations.
insert into auth.users(id,email,email_confirmed_at) values
  ('11111111-1111-4111-8111-111111111111','provider@example.test',now()),
  ('22222222-2222-4222-8222-222222222222','trader@example.test',now()),
  ('33333333-3333-4333-8333-333333333333','admin@example.test',now());
insert into public.diamond_wallets(user_id,available_diamonds)
  select id,10000 from auth.users;
insert into public.admin_staff_roles(user_id,role) values ('33333333-3333-4333-8333-333333333333','super_admin');
update public.diamond_flip_config set state='active',audience='everyone';
select public.diamond_flip_accept_terms(id,(select terms_version from public.diamond_flip_config)) from auth.users;
select public.diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'deposit',2000,true,true);
select public.diamond_flip_set_preference('11111111-1111-4111-8111-111111111111',gen_random_uuid(),false,1);
select public.diamond_flip_liquidity('11111111-1111-4111-8111-111111111111',gen_random_uuid(),'withdraw',100,true,true);
select public.diamond_flip_prepare('22222222-2222-4222-8222-222222222222',true);
select public.diamond_flip_accept('22222222-2222-4222-8222-222222222222',id,100,'heads',repeat('ac',32),true)
  from public.diamond_flip_flips where status='prepared';
create table public.test_legacy_state as select
  (select jsonb_agg(to_jsonb(p)) from public.diamond_flip_positions p) positions,
  (select to_jsonb(p) from public.diamond_flip_pool p) pool,
  (select jsonb_agg(to_jsonb(w)) from public.diamond_flip_withdrawals w) withdrawals,
  (select jsonb_agg(to_jsonb(f)) from public.diamond_flip_flips f) flips,
  (select jsonb_agg(to_jsonb(l) order by l.id) from public.diamond_flip_ledger l) ledger;
