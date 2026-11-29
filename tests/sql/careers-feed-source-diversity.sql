begin;
do $$
declare
  browser uuid:=gen_random_uuid();
  result jsonb;
begin
  insert into auth.users values(browser);
  update careers_private.settings set state='live',available_jobs_enabled=true,
    jooble_enabled=true,himalayas_enabled=true,available_free_limit=2;
  delete from careers_private.available_inventory;
  -- More remote vacancies expire first than fit in the old 500-row sample.
  insert into careers_private.jobs(fingerprint,job)
  select lpad(to_hex(i),64,'0'),jsonb_build_object('provider','himalayas','id','software-'||i,
    'title','Software Engineer','url','https://himalayas.app/jobs/software-'||i)
  from generate_series(1,510) i;
  insert into careers_private.available_inventory(fingerprint,visible_until)
    select lpad(to_hex(i),64,'0'),clock_timestamp()+interval '1 hour' from generate_series(1,510) i;
  insert into careers_private.jobs(fingerprint,job) values
    (repeat('a',64),'{"provider":"jooble","id":"local-sales","title":"Sales Representative","url":"https://ng.jooble.org/jdp/1"}');
  insert into careers_private.available_inventory(fingerprint,visible_until)
    values(repeat('a',64),clock_timestamp()+interval '20 hours');
  result:=public.careers_available_jobs(browser,false,true);
  assert result->'jobs' @> '[{"job":{"provider":"jooble","id":"local-sales"}},{"job":{"provider":"himalayas"}}]',
    'remote stock crowded Jooble out of a two-job feed';
  assert result=public.careers_available_jobs(browser,false,true), 'an existing daily selection changed';

  browser:=gen_random_uuid();
  insert into auth.users values(browser);
  insert into careers_private.jobs(fingerprint,job) values
    (repeat('b',64),'{"provider":"himalayas","id":"remote-support","title":"Customer Support Specialist","url":"https://himalayas.app/jobs/support"}');
  insert into careers_private.available_inventory(fingerprint,visible_until)
    values(repeat('b',64),clock_timestamp()+interval '30 minutes');
  result:=public.careers_available_jobs(browser,false,true);
  assert result->'jobs' @> '[{"job":{"id":"local-sales"}},{"job":{"id":"remote-support"}}]',
    'the first allocation from each source should prefer a non-software vacancy when available';
end $$;
rollback;
