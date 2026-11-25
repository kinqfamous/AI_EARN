do $$
declare
  owner_id uuid:='11111111-1111-4111-8111-111111111111';
  admin_id uuid:='22222222-2222-4222-8222-222222222222';
  roundtrip uuid:=gen_random_uuid();
  user_record record;
  first_id uuid;
  second_id uuid;
  third_id uuid;
  day_utc date:=prompt_private.day();
  lease uuid;
  result jsonb;
  generated jsonb;
  fixture jsonb;
  page_one jsonb;
  page_two jsonb;
  page_three jsonb;
  page_four jsonb;
begin
  assert has_function_privilege('anon','public.prompt_library_catalog(text,text,text,integer)','EXECUTE');
  assert not has_function_privilege('anon','public.prompt_library_action(uuid,uuid,text,uuid)','EXECUTE');
  assert not has_function_privilege('authenticated','public.prompt_library_launch(uuid,uuid,text)','EXECUTE');
  assert not has_function_privilege('authenticated','public.prompt_library_admin(uuid,text,jsonb)','EXECUTE');
  assert not has_table_privilege('anon','prompt_private.prompts','SELECT');
  assert current_setting('timezone')='Pacific/Auckland';
  assert day_utc=(statement_timestamp() at time zone 'UTC')::date;

  insert into auth.users(id) values(owner_id),(admin_id);
  insert into public.admin_staff_roles(user_id,role) values(admin_id,'super_admin');
  begin
    perform public.prompt_library_admin(owner_id);
    raise exception 'Expected admin denial';
  exception when raise_exception then assert sqlerrm='SUPER_ADMIN_REQUIRED';
  end;
  fixture:='{"slug":"budget-plan","title":"Small Business Budget","description":"Plan a practical budget for a small local shop.","body":"Create a private fixture cash flow budget for my local shop and use neutral sample figures.","category":"business","keywords":"cash flow","topic":"cash flow for stores","state":"published","featured":true,"indexable":true}';
  first_id:=(public.prompt_library_admin(admin_id,'write',fixture)->>'id')::uuid;
  second_id:=(public.prompt_library_admin(admin_id,'write',fixture||'{"slug":"study-plan","title":"Physics Revision Plan","body":"Design a spaced revision plan for an introductory physics class with five short practice sessions.","category":"education","topic":"intro physics study","indexable":false}') ->>'id')::uuid;
  third_id:=(public.prompt_library_admin(admin_id,'write',fixture||'{"slug":"third-plan","title":"Career Portfolio Plan","body":"Create a week of low-cost practice tasks to build a portfolio for an entry-level finance role.","category":"career","topic":"career portfolio"}')->>'id')::uuid;
  assert jsonb_array_length(public.prompt_library_catalog('cash flow','business')->'items')=1;
  assert not (public.prompt_library_catalog()->'items'->0 ? 'body');
  assert jsonb_array_length(public.prompt_library_sitemap())=2;

  perform public.prompt_library_action(owner_id,third_id,'save');
  assert jsonb_array_length(public.prompt_library_account(owner_id)->'unlocked')=0;
  assert public.prompt_library_action(owner_id,third_id,'preview')->'content'='null'::jsonb;
  assert jsonb_array_length(public.prompt_library_account(owner_id)->'favorites')=1;
  perform public.prompt_library_action(owner_id,first_id,'open');
  perform public.prompt_library_action(owner_id,first_id,'open');
  assert jsonb_array_length(public.prompt_library_account(owner_id)->'unlocked')=1;
  assert public.prompt_library_action(owner_id,second_id,'launch',roundtrip)->>'launch'=roundtrip::text;
  assert public.prompt_library_action(owner_id,second_id,'launch',roundtrip)->>'launch'=roundtrip::text;
  assert public.prompt_library_launch(owner_id,roundtrip) is not null;
  assert public.prompt_library_launch(owner_id,roundtrip,'tampered body') is null;
  assert public.prompt_library_launch(admin_id,roundtrip) is null;
  begin
    perform public.prompt_library_action(owner_id,third_id,'open');
    raise exception 'Expected quota';
  exception when raise_exception then assert sqlerrm='PROMPT_LIMIT';
  end;

  for user_record in select unnest(array['starter','basic','pro','business','elite']) plan loop
    insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at)
      values(owner_id,user_record.plan,'active',now()-interval '1 day',now()+interval '1 day');
    assert (public.prompt_library_account(owner_id)->>'paid')::boolean;
    assert public.prompt_library_action(owner_id,third_id,'open')->>'content' is not null;
    assert jsonb_array_length(public.prompt_library_account(owner_id)->'unlocked')=2;
    delete from public.user_subscriptions where user_id=owner_id;
  end loop;
  insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at) values
    (owner_id,'starter','active',now()-interval '3 days',now()-interval '1 day'),
    (owner_id,'pro','active',now()-interval '1 day',now()+interval '1 day');
  assert (public.prompt_library_account(owner_id)->>'paid')::boolean;
  update public.user_subscriptions set status='expired' where user_id=owner_id;
  assert not (public.prompt_library_account(owner_id)->>'paid')::boolean;
  insert into public.test_prompt_restricted values(owner_id);
  assert public.prompt_library_launch(owner_id,roundtrip) is null;
  delete from public.test_prompt_restricted;

  perform public.prompt_library_complete(owner_id,roundtrip);
  assert public.prompt_library_launch(owner_id,roundtrip)->>'completed'='false';
  insert into public.chat_reward_requests(user_id,chat_request_id,utc_date,status,completed_at)
    values(owner_id,roundtrip,day_utc,'completed',clock_timestamp());
  perform public.prompt_library_complete(owner_id,roundtrip);
  perform public.prompt_library_complete(owner_id,roundtrip);
  assert public.prompt_library_launch(owner_id,roundtrip)->>'completed'='true';
  perform public.prompt_library_refresh_trending();
  assert public.prompt_library_announcement() is null;
  for position in 1..2 loop
    roundtrip:=gen_random_uuid();
    insert into auth.users values(roundtrip);
    perform public.prompt_library_action(roundtrip,second_id,'launch',roundtrip);
    insert into public.chat_reward_requests(user_id,chat_request_id,utc_date,status,completed_at)
      values(roundtrip,roundtrip,day_utc,'completed',clock_timestamp());
    perform public.prompt_library_complete(roundtrip,roundtrip);
  end loop;
  perform public.prompt_library_refresh_trending();
  assert public.prompt_library_announcement()->>'id'=second_id::text;
  update prompt_private.unlocks set day=day-1 where user_id=owner_id;
  assert jsonb_array_length(public.prompt_library_account(owner_id)->'unlocked')=0;
  perform public.prompt_library_action(owner_id,third_id,'open');
  assert jsonb_array_length(public.prompt_library_account(owner_id)->'unlocked')=1;

  lease:=(public.prompt_library_begin(day_utc)->>'lease')::uuid;
  assert public.prompt_library_begin(day_utc)->>'skipped' is not null;
  assert public.prompt_library_finish(day_utc,lease,null,'{"error":"fixture first failure"}')->>'state'='failed';
  assert jsonb_array_length(public.prompt_library_catalog()->'items')=3;
  lease:=(public.prompt_library_begin(day_utc,admin_id)->>'lease')::uuid;
  select jsonb_agg(jsonb_build_object('slug','generation-'||n,'title','Generated practice '||n,
    'description','A useful exercise for an intermediate learner.',
    'body','Write a concrete instructional exercise with three constraints for case '||n||'.',
    'category','education','keywords','practice','topic','practice exercise '||n))
    into generated from generate_series(1,10) n;
  assert public.prompt_library_finish(day_utc,lease,generated,'{"accepted":10}')->>'published'='10';
  assert jsonb_array_length(public.prompt_library_catalog()->'picks')=10;
  assert not exists(
    select 1 from jsonb_array_elements(public.prompt_library_catalog()->'picks') as p(picked)
    where not exists(select 1 from jsonb_array_elements(public.prompt_library_catalog()->'items') as i(listed)
      where listed->>'id'=picked->>'id')
  ), 'today picks are included in the All Prompts catalog';
  assert public.prompt_library_begin(day_utc)->>'skipped' is not null;
  perform public.prompt_library_admin(admin_id,'settings','{"generate":true,"auto_publish":false,"trending_announcements":false,"free_limit":2}');
  assert public.prompt_library_announcement() is null;
  lease:=(public.prompt_library_begin(day_utc-1)->>'lease')::uuid;
  select jsonb_agg(item||jsonb_build_object('slug','older-'||(item->>'slug'),'title','Older '||(item->>'title'),'body','Older '||(item->>'body'),'topic','Older '||(item->>'topic')))
    into generated from jsonb_array_elements(generated) i(item);
  assert public.prompt_library_finish(day_utc-1,lease,generated,'{"accepted":10}')->>'published'='0';
  assert jsonb_array_length(public.prompt_library_catalog()->'picks')=10;
  perform public.prompt_library_admin(admin_id,'write',fixture||jsonb_build_object('id',first_id,'state','archived'));
  assert jsonb_array_length(public.prompt_library_catalog('','business','budget-plan')->'items')=0;
  assert jsonb_array_length(public.prompt_library_sitemap())=1;
  result:=public.prompt_library_admin(admin_id);
  assert (result->'stats'->>'launches')::integer=3;
  assert (result->'stats'->>'generated')::integer=20;
  assert (select count(*) from public.admin_audit_logs where action_type like 'prompt_library_%')=6;

  -- Exercise less-than-page, exact-page, and multi-page datasets using a
  -- separate category so prior business fixtures do not affect the counts.
  page_one:=public.prompt_library_catalog('no matching pagination prompt','creativity',null,0);
  assert jsonb_array_length(page_one->'items')=0 and (page_one->>'page')::int=1
    and not (page_one->>'hasNext')::boolean, 'empty filtered results return a valid final page';
  insert into prompt_private.prompts(slug,title,description,body,category,keywords,topic,state,published_at)
  select 'pagination-fixture-'||n,'Pagination fixture '||lpad(n::text,2,'0'),
    'A pagination fixture prompt for server browsing.',
    'Please create one concise pagination example for fixture number '||n||' with stable sort ordering.',
    'creativity','server pagination','pagination fixture topic '||n,'published',now()-n*interval '1 second'
  from generate_series(1,14) n;
  page_one:=public.prompt_library_catalog('pagination','creativity',null,0);
  assert jsonb_array_length(page_one->'items')=14 and (page_one->>'page')::int=1
    and (page_one->>'perPage')::int=15 and (page_one->>'hasNext')::boolean=false,
    'fewer than 15 matching prompts form one final page';

  insert into prompt_private.prompts(slug,title,description,body,category,keywords,topic,state,published_at)
    values('pagination-fixture-15','Pagination fixture 15','A pagination fixture prompt for server browsing.',
      'Please create one concise pagination example for fixture number 15 with stable sort ordering.',
      'creativity','server pagination','pagination fixture topic 15','published',now()-interval '15 seconds');
  page_one:=public.prompt_library_catalog('pagination','creativity',null,0);
  assert jsonb_array_length(page_one->'items')=15 and not (page_one->>'hasNext')::boolean,
    'exactly 15 matches produce no next page';

  insert into prompt_private.prompts(slug,title,description,body,category,keywords,topic,state,published_at)
  select 'pagination-fixture-'||n,'Pagination fixture '||lpad(n::text,2,'0'),
    'A pagination fixture prompt for server browsing.',
    'Please create one concise pagination example for fixture number '||n||' with stable sort ordering.',
    'creativity','server pagination','pagination fixture topic '||n,'published',now()-n*interval '1 second'
  from generate_series(16,46) n;
  page_one:=public.prompt_library_catalog('pagination','creativity',null,0);
  page_two:=public.prompt_library_catalog('pagination','creativity',null,15);
  page_three:=public.prompt_library_catalog('pagination','creativity',null,30);
  page_four:=public.prompt_library_catalog('pagination','creativity',null,45);
  assert jsonb_array_length(page_one->'items')=15 and (page_one->>'page')::int=1 and (page_one->>'hasNext')::boolean;
  assert jsonb_array_length(page_two->'items')=15 and (page_two->>'page')::int=2 and (page_two->>'hasNext')::boolean;
  assert jsonb_array_length(page_three->'items')=15 and (page_three->>'page')::int=3 and (page_three->>'hasNext')::boolean;
  assert jsonb_array_length(page_four->'items')=1 and (page_four->>'page')::int=4 and not (page_four->>'hasNext')::boolean;
  assert page_one->'items'->0->>'slug'='pagination-fixture-1' and page_four->'items'->0->>'slug'='pagination-fixture-46',
    'newest prompts sort first and stable pages retain their order';
  assert (select count(*)=46 and count(distinct prompt_id)=46 from (
    select item->>'id' prompt_id from jsonb_array_elements(page_one->'items') as x(item)
    union all select item->>'id' from jsonb_array_elements(page_two->'items') as x(item)
    union all select item->>'id' from jsonb_array_elements(page_three->'items') as x(item)
    union all select item->>'id' from jsonb_array_elements(page_four->'items') as x(item)
  ) pages), 'separate pages contain all matching prompt IDs exactly once';
  assert jsonb_array_length(public.prompt_library_catalog('server pagination','creativity',null,15)->'items')=15,
    'search and category filters are applied consistently on later pages';
end
$$;
