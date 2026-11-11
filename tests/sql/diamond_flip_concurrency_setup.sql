-- Harness-created container only. Committed fixture for independent connections.
begin;
insert into auth.users(id,email)values('f1000000-0000-4000-8000-000000000001','flip-race-provider@example.invalid');
insert into auth.users(id,email)select extensions.gen_random_uuid(),'flip-race-trader-'||i||'@example.invalid' from generate_series(1,6)i;
insert into diamond_wallets(user_id,available_diamonds)select id,1000 from auth.users where email like 'flip-race-%@example.invalid' on conflict(user_id)do update set available_diamonds=1000;
update admin_platform_settings set setting_value='{"enabled":false}' where setting_key='maintenance';
update diamond_flip_config set state='active',audience='everyone';
select diamond_flip_accept_terms(id,(select terms_version from diamond_flip_config where id=1))from auth.users where email like 'flip-race-%@example.invalid';
select diamond_flip_liquidity('f1000000-0000-4000-8000-000000000001',gen_random_uuid(),'deposit',100,true,true);
commit;
