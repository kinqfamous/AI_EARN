-- Run as the database owner against a disposable database with all Careers migrations.
begin;
do $$
declare
  u uuid:=gen_random_uuid(); other uuid:=gen_random_uuid();
  id uuid:=gen_random_uuid(); idem uuid:=gen_random_uuid(); scan uuid:=gen_random_uuid(); retry uuid:=gen_random_uuid();
  op jsonb; answer jsonb; job jsonb; tier_name text; tier_limit integer; admin_result jsonb;
  save_state text; audit_count integer;
  baseline_burns numeric:=(public.get_public_diamond_totals()->>'totalDiamondsBurned')::numeric;
  admin_config jsonb:=jsonb_build_object('state','live','revision',1,'registration_fee',10,'cv_fee',10,'scan_fee',10,
    'limits',array[5,10,10,20,20,20],'jooble_enabled',true,'himalayas_enabled',true,'daily_provider_budget',100,
    'request_timeout_ms',4500,'pdf_bytes',5242880,'pdf_pages',10);
  path_one text:=u||'/source.pdf'; path_two text:=u||'/replacement.pdf';
begin
  insert into auth.users(id) values(u),(other);
  insert into public.diamond_wallets(user_id,available_diamonds) values(u,50),(other,0);
  insert into public.eligible_chat_earning_events(user_id,chat_request_id,eligible_diamonds,reward_reference,earned_at) values(u,gen_random_uuid(),50,'careers-test',now());
  assert not has_function_privilege('anon','public.careers_read(uuid,text,integer,text,uuid,text)','EXECUTE');
  assert not has_function_privilege('authenticated','public.careers_finish(uuid,uuid,uuid,jsonb,boolean,boolean)','EXECUTE');
  assert not (select b.public from storage.buckets b where b.id='careers-cvs');
  assert not has_table_privilege('authenticated','careers_private.cvs','SELECT');
  begin
    perform public.careers_save_profile(u,idem,'{}',10,false);
    raise exception 'unavailable did not fail';
  exception when raise_exception then assert sqlerrm='CAREERS_UNAVAILABLE'; end;
  begin
    perform public.careers_save_profile(other,idem,'{}',10,true);
    raise exception 'insufficient balance did not fail';
  exception when raise_exception then assert sqlerrm='CAREERS_INSUFFICIENT_DIAMONDS'; end;
  insert into public.admin_staff_roles(user_id,role) values(u,'super_admin');
  admin_result:=public.careers_admin(u,admin_config,'Enable Careers in isolated test',null,null);
  assert admin_result#>>'{settings,state}'='live';
  assert (admin_result#>>'{settings,revision}')::int=2;
  assert public.careers_public()->>'state'='live';
  assert admin_result#>>'{settings,jooble_enabled}'='true';
  assert admin_result#>>'{settings,himalayas_enabled}'='true';
  select count(*) into audit_count from public.admin_audit_logs;
  for save_state in select unnest(array['coming_soon','maintenance','live']) loop
    admin_config:=jsonb_set(admin_config,'{revision}',to_jsonb((admin_result#>>'{settings,revision}')::integer));
    admin_config:=jsonb_set(admin_config,'{state}',to_jsonb(save_state));
    admin_config:=jsonb_set(admin_config,'{registration_fee}','11'::jsonb);
    admin_config:=jsonb_set(admin_config,'{cv_fee}','12'::jsonb);
    admin_config:=jsonb_set(admin_config,'{scan_fee}','13'::jsonb);
    admin_config:=jsonb_set(admin_config,'{limits}','[1,2,3,4,5,6]'::jsonb);
    admin_config:=jsonb_set(admin_config,'{jooble_enabled}',to_jsonb(save_state='live'));
    admin_config:=jsonb_set(admin_config,'{himalayas_enabled}',to_jsonb(save_state<>'coming_soon'));
    admin_result:=public.careers_admin(u,admin_config,'Verify Careers settings save',null,null);
    if admin_result#>>'{settings,state}' is distinct from save_state then raise exception 'state mismatch: expected %, got %, full=%',save_state,admin_result#>>'{settings,state}',admin_result; end if;
    assert admin_result#>>'{stats,state}'=save_state;
    assert admin_result#>'{settings,limits}'='[1,2,3,4,5,6]'::jsonb;
  end loop;
  -- Repeat an identical effective update with the refreshed revision; it must
  -- advance the revision once, retain every setting, and append one audit row.
  admin_config:=jsonb_set(admin_config,'{revision}',to_jsonb((admin_result#>>'{settings,revision}')::integer));
  admin_result:=public.careers_admin(u,admin_config,'Verify repeated Careers save',null,null);
  assert (admin_result#>>'{settings,revision}')::integer= (admin_config->>'revision')::integer+1;
  assert admin_result#>>'{settings,registration_fee}'='11';
  assert admin_result#>>'{settings,cv_fee}'='12';
  assert admin_result#>>'{settings,scan_fee}'='13';
  assert admin_result#>>'{settings,jooble_enabled}'='true';
  assert admin_result#>>'{settings,himalayas_enabled}'='true';
  assert (select count(*) from public.admin_audit_logs)=audit_count+4;
  admin_config:=jsonb_set(admin_config,'{revision}',to_jsonb((admin_result#>>'{settings,revision}')::integer));
  admin_config:=jsonb_set(admin_config,'{registration_fee}','10'::jsonb);
  admin_config:=jsonb_set(admin_config,'{cv_fee}','10'::jsonb);
  admin_config:=jsonb_set(admin_config,'{scan_fee}','10'::jsonb);
  admin_config:=jsonb_set(admin_config,'{limits}','[5,10,10,20,20,20]'::jsonb);
  admin_result:=public.careers_admin(u,admin_config,'Restore Careers test settings',null,null);
  assert admin_result#>>'{settings,state}'='live';
  assert admin_result#>'{settings,limits}'='[5,10,10,20,20,20]'::jsonb;
  perform public.careers_change(u,'draft','{"profile":{},"step":1}',true);
  assert (public.careers_read(u,'profile')#>>'{data,draft,step}')::int=1;
  assert (public.careers_save_profile(u,idem,'{"name":"Sample"}',10,true)->>'charged')::boolean;
  assert not (public.careers_save_profile(u,idem,'{"name":"Different"}',10,true)->>'charged')::boolean;
  assert (public.careers_read(u,'discover')->'data'->>'name')='Sample';
  assert public.careers_read(other,'discover')->'data'='null';
  begin
    perform public.careers_begin(u,id,'cv',1,true);
    raise exception 'fee change not detected';
  exception when raise_exception then assert sqlerrm='CAREERS_FEE_CHANGED'; end;
  op:=public.careers_begin(u,id,'cv',10,true);
  assert op->>'state'='reserved';
  assert (select available_diamonds=30 and reserved_diamonds=10 and burned_diamonds=10 from public.diamond_wallets where user_id=u);
  assert public.get_public_roadmap_supply()->>'status'='verified';
  assert not (public.careers_begin(u,id,'cv',10,true)?'lease');
  begin
    perform public.careers_begin(u,gen_random_uuid(),'scan',10,true);
    raise exception 'second reservation did not fail';
  exception when raise_exception then assert sqlerrm='CAREERS_BUSY'; end;
  answer:=public.careers_finish(u,id,(op->>'lease')::uuid,null,false,true);
  assert answer->>'state'='failed';
  assert (select available_diamonds=40 and reserved_diamonds=0 and burned_diamonds=10 from public.diamond_wallets where user_id=u);
  update careers_private.operations set created_at=now()-interval '10 seconds' where user_id=u;
  id:=gen_random_uuid();
  op:=public.careers_begin(u,id,'cv',10,true);
  answer:=public.careers_finish(u,id,(op->>'lease')::uuid,'{"name":"Sample"}',false,false);
  assert answer->>'state'='completed';
  assert public.careers_finish(u,id,(op->>'lease')::uuid,'{"name":"Different"}',false,false)=answer;
  assert jsonb_array_length(public.careers_read(u,'cv')->'data')=1;
  assert jsonb_array_length(public.careers_read(other,'cv')->'data')=0;
  assert (public.careers_read(u,'discover')->>'limit')::int=5;
  for tier_name,tier_limit in values ('starter',10),('basic',10),('pro',20),('business',20),('elite',20) loop
    insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at)
      values(u,tier_name,'active',now()-interval '1 day',now()+interval '29 days');
    assert (public.careers_read(u,'discover')->>'limit')::int=tier_limit;
    delete from public.user_subscriptions where user_id=u;
  end loop;
  insert into public.user_subscriptions(user_id,plan_id,status,activated_at,expires_at)
  values(u,'starter','active',now()-interval '1 day',now()+interval '29 days'),
   (u,'pro','active',now()-interval '1 day',now()+interval '29 days');
  assert (public.careers_read(u,'discover')->>'limit')::int=20;
  update public.user_subscriptions set status='expired',activated_at=now()-interval '30 days 1 second',expires_at=now()-interval '1 second' where user_id=u and plan_id='pro';
  assert (public.careers_read(u,'discover')->>'limit')::int=10;
  op:=public.careers_begin(u,scan,'scan',10,true);
  job:='[{"fingerprint":"unique","job":{"title":"Engineer"},"score":80,"explanations":[]}]';
  answer:=public.careers_finish(u,scan,(op->>'lease')::uuid,job,true,false);
  assert answer->>'state'='completed' and (answer->>'count')::int=1 and (answer->>'partial')::boolean;
  update careers_private.operations set created_at=now()-interval '10 seconds' where user_id=u;
  op:=public.careers_begin(u,retry,'scan',10,true);
  assert public.careers_finish(u,retry,(op->>'lease')::uuid,job,false,false)->>'state'='empty';
  assert (select available_diamonds=20 and reserved_diamonds=0 and burned_diamonds=30 from public.diamond_wallets where user_id=u);
  assert (public.get_public_diamond_totals()->>'totalDiamondsBurned')::numeric=baseline_burns+30;
  assert public.get_public_roadmap_supply()->>'status'='verified';
  perform public.careers_change(u,'job','{"fingerprint":"unique","status":"applied","notes":"private"}',true);
  perform public.careers_change(u,'job','{"fingerprint":"unique","status":"applied","notes":"private"}',true);
  assert public.careers_public()->>'applications'='1';
  perform public.careers_change(u,'feedback','{"rating":1,"consent":true,"body":"A legitimate negative review."}',true);
  assert public.careers_public()->>'reviews'='1';
  assert public.careers_public()->'testimonials'='[]';
  perform public.careers_file(u,'prepare',path_one,repeat('a',64),true);
  perform public.careers_file(u,'confirm',path_one);
  perform public.careers_file(u,'prepare',path_two,repeat('b',64),true);
  assert public.careers_read(u,'profile')#>>'{data,upload,path}'=path_one;
  assert public.careers_read(other,'profile')#>'{data,upload}'='null';
  assert public.careers_file(u,'confirm',path_two)->'paths' @> jsonb_build_array(path_one);
  assert public.careers_read(u,'profile')#>>'{data,upload,path}'=path_two;
  assert (select available_diamonds=20 from public.diamond_wallets where user_id=u);
  update careers_private.operations set created_at=now()-interval '10 seconds' where user_id=u;
  id:=gen_random_uuid();
  op:=public.careers_begin(u,id,'scan',10,true);
  update careers_private.operations set expires_at=clock_timestamp()-interval '1 second' where user_id=u and operations.id=(op->>'id')::uuid;
  assert public.careers_read(u,'operation',0,'',id)#>>'{data,state}'='failed';
  assert public.careers_finish(u,id,(op->>'lease')::uuid,job,false,false)->>'state'='failed';
  assert (public.get_public_diamond_totals()->>'totalDiamondsBurned')::numeric=baseline_burns+30;
  update careers_private.settings set daily_provider_budget=1;
  assert (public.careers_provider_request('himalayas','sample')->>'allowed')::boolean;
  assert not (public.careers_provider_request('himalayas','sample')->>'allowed')::boolean;
  perform public.careers_provider_request('himalayas','sample','[]',20,false,60);
  assert (public.careers_provider_request('himalayas','sample')->>'allowed')::boolean;
  perform public.careers_file(u,'delete_profile');
  assert public.careers_read(u,'profile')->>'registered'='false';
  assert public.careers_read(u,'profile')->>'entitled'='true';
  assert public.careers_public()->>'reviews'='0';
  perform public.careers_save_profile(u,gen_random_uuid(),'{}',0,true);
  assert (select available_diamonds=20 from public.diamond_wallets where user_id=u);
end $$;
rollback;
