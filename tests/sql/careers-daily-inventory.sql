do $$
declare
  actor uuid:='00000000-0000-4000-8000-000000000088';
  first jsonb;
  lease uuid;
  health jsonb;
  fingerprint text:=repeat('8',64);
  expiry timestamptz;
  remote_expiry timestamptz:=clock_timestamp()+interval '3 hours';
begin
  insert into public.admin_staff_roles values(actor,'super_admin');
  update careers_private.settings set state='live',available_jobs_enabled=true,jooble_enabled=true,himalayas_enabled=true;
  update careers_private.available_refresh set until_at=clock_timestamp()-interval '1 second';
  first:=public.careers_daily_inventory_claim();
  lease:=(first->>'lease')::uuid;
  assert lease is not null;
  assert first->'providers'='["jooble","himalayas"]'::jsonb;
  assert public.careers_daily_inventory_claim()->>'skipped'='already_attempted';
  begin
    perform public.careers_available_refresh(actor,'jooble','NG','Finance','Test manual overlap');
    raise exception 'Manual overlap bypassed the lease';
  exception when raise_exception then
    assert sqlerrm='CAREERS_REFRESH_BUSY';
  end;
  perform public.careers_available_refresh(null,'jooble','NG','Daily inventory','Test scheduled inventory',
    lease,jsonb_build_array(jsonb_build_object('fingerprint',fingerprint,'job',jsonb_build_object(
      'provider','jooble','id','daily-1','title','Finance manager','company','Example employer',
      'arrangement','on-site','url','https://ng.jooble.org/daily-1'))));
  perform public.careers_daily_inventory_result(lease,'jooble',null,1);
  insert into careers_private.jobs(fingerprint,job)
    values(repeat('7',64),'{"provider":"himalayas","id":"remote-preserved","title":"Remote educator","company":"Example","arrangement":"remote","url":"https://himalayas.app/remote-preserved"}');
  insert into careers_private.available_inventory(fingerprint,visible_until) values(repeat('7',64),remote_expiry);
  perform public.careers_available_refresh(null,'himalayas','ZZ','Daily inventory','Test scheduled inventory',
    lease,'[]','CAREERS_PROVIDER_TIMEOUT');
  perform public.careers_daily_inventory_result(lease,'himalayas','CAREERS_PROVIDER_TIMEOUT',0);
  perform public.careers_daily_inventory_result(lease);
  select visible_until into expiry from careers_private.available_inventory i where i.fingerprint=repeat('8',64);
  assert expiry>clock_timestamp()+interval '25 hours';
  assert (public.careers_daily_inventory_claim()->>'skipped')='already_attempted';
  health:=public.careers_inventory_health(actor);
  assert health @> '[{"provider":"jooble","status":"finished"},{"provider":"himalayas","error":"CAREERS_PROVIDER_TIMEOUT"}]';
  begin
    perform public.careers_available_refresh(null,'jooble','NG','Daily inventory','Test stale scheduled lease',
      lease,'[]');
    raise exception 'Expired lease allowed another refresh';
  exception when raise_exception then
    assert sqlerrm='CAREERS_FORBIDDEN';
  end;
  assert (select visible_until=remote_expiry from careers_private.available_inventory i where i.fingerprint=repeat('7',64));
  assert (select visible_until=expiry from careers_private.available_inventory i where i.fingerprint=repeat('8',64));
  assert not has_function_privilege('authenticated','public.careers_daily_inventory_claim()','execute');
end $$;
