begin;
do $$
declare
  browser_user uuid:=gen_random_uuid();
  paid_user uuid:=gen_random_uuid();
  admin_user uuid:=gen_random_uuid();
  empty_user uuid:=gen_random_uuid();
  multi_paid_user uuid:=gen_random_uuid();
  cfg jsonb; result jsonb; batch jsonb; saved text; paid_scan jsonb; scan_id uuid:=gen_random_uuid();
  current_day date:=(clock_timestamp() at time zone 'UTC')::date;
  plan text;
begin
  insert into auth.users(id) values(browser_user),(paid_user),(admin_user),(empty_user),(multi_paid_user);
  insert into public.diamond_wallets(user_id,available_diamonds) values(browser_user,50);
  insert into public.admin_staff_roles(user_id,role) values(admin_user,'super_admin');
  select to_jsonb(s) into cfg from careers_private.settings s where id=true;
  assert not has_function_privilege('authenticated','public.careers_available_jobs(uuid,boolean,boolean)','execute');
  assert not has_function_privilege('authenticated','public.careers_available_refresh(uuid,text,text,text,text,uuid,jsonb,text,integer)','execute');
  assert not has_table_privilege('authenticated','careers_private.available_inventory','select');
  begin
    perform public.careers_available_refresh(browser_user,'himalayas','CA','developer','Fixture refresh');
    raise exception 'Unexpected refresh permission';
  exception when raise_exception then assert sqlerrm='CAREERS_FORBIDDEN'; end;
  begin
    perform public.careers_available_jobs(browser_user,false,true);
    raise exception 'Unexpected Coming Soon access';
  exception when raise_exception then assert sqlerrm='CAREERS_UNAVAILABLE'; end;
  assert public.careers_available_jobs(empty_user,true,true)->>'allowance'='2';
  perform public.careers_admin(admin_user,cfg||'{"state":"live","jooble_enabled":true,"himalayas_enabled":true}', 'Enable fixture Careers');

  -- An empty feed snapshots the allowance but leaves every slot unused.
  result:=public.careers_available_jobs(empty_user,false,true);
  assert jsonb_array_length(result->'jobs')=0;
  assert public.careers_available_jobs(empty_user,false,true)->'jobs'='[]'::jsonb;

  select jsonb_agg(jsonb_build_object('fingerprint',lpad(to_hex(i),64,'0'),'job',jsonb_build_object(
   'provider','himalayas','id','fixture-'||i,'title','Developer','company','Fixture company',
   'arrangement','remote','countries',case when i%2=0 then '["US","CA"]'::jsonb else '["GB"]'::jsonb end,
   'expiresAt',case when i=15 then now()-interval '1 minute' else now()+interval '1 day' end,
   'url',case when i=16 then 'javascript:alert(1)' else 'https://himalayas.app/fixture/'||i end)))
  into batch from generate_series(1,20) i;
  result:=public.careers_available_refresh(admin_user,'himalayas','CA','Developer','Fixture refresh');
  begin
    perform public.careers_available_refresh(admin_user,'himalayas','CA','Developer','Fixture refresh');
    raise exception 'Unexpected overlapping refresh';
  exception when raise_exception then assert sqlerrm='CAREERS_REFRESH_BUSY'; end;
  result:=public.careers_available_refresh(admin_user,'himalayas','CA','Developer','Fixture refresh',(result->>'lease')::uuid,batch||jsonb_build_array(batch->0));
  assert result @> '{"new":18,"duplicates":1,"expired":1,"rejected":1}';
  assert (select count(*) from public.admin_audit_logs where action_type like 'careers_inventory_refresh_%')=2;
  assert public.careers_public()->>'availableInventory'='18';
  assert public.careers_public()->>'scans'='0';
  result:=public.careers_available_jobs(empty_user,false,true);
  assert result @> '{"used":2,"allowance":2,"remaining":0}';
  assert jsonb_array_length(result->'jobs')=2;
  assert result=public.careers_available_jobs(empty_user,false,true);
  assert not has_function_privilege('authenticated','public.careers_stock_himalayas(jsonb)','execute');
  assert public.careers_stock_himalayas(jsonb_build_array(jsonb_build_object('fingerprint',repeat('e',64),'job',
    '{"provider":"himalayas","id":"unmatched","title":"Nurse","company":"Fixture hospital","url":"https://himalayas.app/fixture/unmatched","expiresAt":"2099-01-01T00:00:00Z"}'::jsonb)))=1;
  assert public.careers_public()->>'availableInventory'='19';
  assert public.careers_public()->>'scans'='0';
  execute 'update careers_private.available_refresh set until_at=now()-interval ''1 second'' where id=true';
  result:=public.careers_available_refresh(admin_user,'jooble','NG','Developer','Fixture local refresh');
  result:=public.careers_available_refresh(admin_user,'jooble','NG','Developer','Fixture local refresh',(result->>'lease')::uuid,
    jsonb_build_array(jsonb_build_object('fingerprint',repeat('a',64),'job',
      '{"provider":"jooble","id":"local-job","title":"Developer","company":"Fixture company","arrangement":"on-site","countries":["NG"],"url":"https://ng.jooble.org/jdp/1"}'::jsonb)));
  assert result @> '{"new":1}';
  assert (select visible_until>clock_timestamp()+interval '23 hours' from careers_private.available_inventory where fingerprint=repeat('a',64)),
    'listings without provider expiry should remain eligible for one daily refresh window';

  -- The feed picks from the shared pool without country, preference or profile inputs.
  assert (select count(*) from careers_private.available_inventory i join careers_private.jobs j using(fingerprint)
    where i.visible_until>clock_timestamp() and not careers_private.listing_closed(j.job)
      and j.job->>'url' ~ '^https://[^/@?#[:space:]]+([/?#]|$)'
      and j.job->>'provider' in ('jooble','himalayas')
      and case j.job->>'provider' when 'jooble' then (select jooble_enabled from careers_private.settings where id=true)
        when 'himalayas' then (select himalayas_enabled from careers_private.settings where id=true) else false end
      and not exists(select 1 from careers_private.discoveries d where d.user_id=browser_user and d.fingerprint=j.fingerprint))>0, 'fixture did not populate eligible inventory';
  result:=public.careers_available_jobs(browser_user,false,true);
  assert result @> '{"tier":"Free","allowance":2,"used":2,"remaining":0}', 'feed allowance metadata incorrect: '||result::text;
  assert jsonb_array_length(result->'jobs')=2, 'feed did not allocate two available jobs: '||result::text;
  assert not exists(select from jsonb_array_elements(result->'jobs') j where j ? 'score' or j ? 'explanations'), 'feed exposed personalized matching fields';
  saved:=result#>>'{jobs,0,fingerprint}';
  assert result=public.careers_available_jobs(browser_user,false,true), 'the daily feed response changed on a repeated open';
  assert (select count(*) from careers_private.available_selections where user_id=browser_user and day=current_day)=1;
  assert (select count(*) from careers_private.available_allocations where user_id=browser_user and day=current_day)=2;
  perform public.careers_change(browser_user,'job',jsonb_build_object('fingerprint',saved,'status','saved','notes','Private note'),false);
  perform public.careers_change(browser_user,'job',jsonb_build_object('fingerprint',saved,'status','applied','notes','Private note'),false);
  assert public.careers_read(browser_user,'discover')->>'registered'='false';
  assert public.careers_read(browser_user,'jobs',0,'applied')#>>'{data,0,source}'='available';
  assert jsonb_array_length(public.careers_read(paid_user,'jobs')->'data')=0;
  assert public.careers_public()->>'applications'='1';
  assert (select available_diamonds=50 and reserved_diamonds=0 and burned_diamonds=0 from public.diamond_wallets where user_id=browser_user);

  foreach plan in array array['starter','basic','pro','business','elite'] loop
    declare plan_user uuid:=gen_random_uuid(); begin
      insert into auth.users(id) values(plan_user);
      insert into user_subscriptions values(plan_user,'active',now()-interval '1 day',now()+interval '1 day',plan);
      result:=public.careers_available_jobs(plan_user,false,true);
      assert result->>'allowance'='10';
      assert jsonb_array_length(result->'jobs')=least(10,(result->>'used')::int);
    end;
  end loop;
  insert into user_subscriptions values
    (multi_paid_user,'active',now()-interval '1 day',now()+interval '1 day','starter'),
    (multi_paid_user,'active',now()-interval '1 day',now()+interval '1 day','elite');
  result:=public.careers_available_jobs(multi_paid_user,false,true);
  assert result->>'allowance'='10' and result->>'used'='10', 'multiple subscriptions must share one paid allowance';
  insert into user_subscriptions values
    (browser_user,'active',now()-interval '1 day',now()+interval '1 day','starter'),
    (browser_user,'active',now()-interval '1 day',now()+interval '1 day','elite');
  result:=public.careers_available_jobs(browser_user,false,true);
  assert result @> '{"tier":"Free","allowance":2,"used":2,"remaining":0}';
  update user_subscriptions set expires_at=now()-interval '1 second' where user_id=browser_user;
  perform public.careers_save_profile(browser_user,gen_random_uuid(),'{}',10,false);
  paid_scan:=public.careers_begin(browser_user,scan_id,'scan',10,false);
  result:=public.careers_finish(browser_user,scan_id,(paid_scan->>'lease')::uuid,
    jsonb_build_array(jsonb_build_object('fingerprint',saved,'job',(select job from careers_private.jobs where fingerprint=saved),'score',99,'explanations','[]'::jsonb)),false,false);
  assert result @> '{"state":"empty","count":0}';
  assert (select available_diamonds=40 and reserved_diamonds=0 and burned_diamonds=10 from public.diamond_wallets where user_id=browser_user);

  update careers_private.available_allocations set day=current_day-1 where user_id=browser_user;
  update careers_private.available_selections set day=current_day-1 where user_id=browser_user;
  result:=public.careers_available_jobs(browser_user,false,true);
  assert result @> '{"used":2,"allowance":2,"remaining":0}';
  assert not exists(select from jsonb_array_elements(result->'jobs') j where j->>'fingerprint'=saved), 'new UTC day should avoid prior discoveries when inventory permits';
  assert not exists(select from careers_private.available_selections where user_id=browser_user and day<>current_day);
  assert public.careers_read(browser_user,'jobs',0,'applied')#>>'{data,0,fingerprint}'=saved;

  select to_jsonb(s) into cfg from careers_private.settings s where id=true;
  result:=public.careers_admin(admin_user,cfg||'{"available_free_limit":3,"available_paid_limit":15}', 'Change fixture limits');
  assert result#>'{settings,available_free_limit}'='3';
  assert public.careers_public()->>'availablePaidLimit'='15';
  -- Existing daily snapshots do not expand when configuration changes mid-day.
  assert public.careers_available_jobs(browser_user,false,true)->>'allowance'='2';
  result:=public.careers_admin(admin_user,result->'settings'||'{"available_jobs_enabled":false}', 'Disable fixture browsing');
  assert public.careers_available_jobs(browser_user,false,true)='{"enabled":false}';
  perform public.careers_admin(admin_user,result->'settings'||'{"state":"maintenance","available_jobs_enabled":true}', 'Enable fixture maintenance');
  begin
    perform public.careers_available_jobs(browser_user,true,true);
    raise exception 'Unexpected Maintenance access';
  exception when raise_exception then assert sqlerrm='CAREERS_UNAVAILABLE'; end;
end $$;
rollback;
