begin;
do $$
declare
  abandoned uuid:=gen_random_uuid();
  settled uuid:=gen_random_uuid();
  abandoned_id uuid:=gen_random_uuid();
  settled_id uuid:=gen_random_uuid();
  abandoned_op jsonb;
  settled_op jsonb;
  result jsonb;
  burn_before numeric:=(public.get_public_diamond_totals()->>'careersDiamondsBurned')::numeric;
begin
  assert not has_function_privilege('authenticated','public.careers_reconcile_expired(integer)','execute');
  insert into auth.users(id) values(abandoned),(settled);
  insert into public.diamond_wallets(user_id,available_diamonds,reserved_diamonds,burned_diamonds)
    values(abandoned,30,0,0),(settled,30,0,0);
  insert into careers_private.entitlements(user_id) values(abandoned),(settled);
  insert into careers_private.profiles(user_id,profile) values(abandoned,'{}'),(settled,'{}');
  update careers_private.settings set state='live';

  abandoned_op:=public.careers_begin(abandoned,abandoned_id,'cv',10,true);
  update careers_private.operations set expires_at=clock_timestamp()-interval '1 second'
    where user_id=abandoned and id=abandoned_id;
  update careers_private.settings set state='maintenance';
  result:=public.careers_reconcile_expired(100);
  assert result @> '{"checked":1,"released":1,"settled":0,"errors":0}';
  assert (select state='failed' from careers_private.operations where user_id=abandoned and id=abandoned_id);
  assert (select available_diamonds=30 and reserved_diamonds=0 and burned_diamonds=0
    from public.diamond_wallets where user_id=abandoned);
  assert public.careers_reconcile_expired(100) @> '{"checked":0,"released":0,"settled":0,"errors":0}';
  assert not exists(select 1 from careers_private.financial_burns where reference=(select financial_reference
    from careers_private.operations where user_id=abandoned and id=abandoned_id));

  -- A durable CV means the accepted work succeeded; timeout alone cannot refund it.
  update careers_private.settings set state='live';
  settled_op:=public.careers_begin(settled,settled_id,'cv',10,true);
  insert into careers_private.cvs(user_id,id,cv) values(settled,settled_id,'{"name":"Synthetic saved output"}');
  update careers_private.operations set expires_at=clock_timestamp()-interval '1 second'
    where user_id=settled and id=settled_id;
  update careers_private.settings set state='maintenance';
  result:=public.careers_reconcile_expired(100);
  assert result @> '{"checked":1,"released":0,"settled":1,"errors":0}', 'saved operation was not reconciled as settled: '||result::text;
  assert (select state='completed' and result_count=1 from careers_private.operations where user_id=settled and id=settled_id);
  assert (select available_diamonds=20 and reserved_diamonds=0 and burned_diamonds=10
    from public.diamond_wallets where user_id=settled);
  assert (select count(*)=1 from careers_private.financial_burns where reference=(select financial_reference
    from careers_private.operations where user_id=settled and id=settled_id));

  -- A retry after a lost finish response returns the durable operation receipt.
  result:=public.careers_finish(settled,settled_id,(settled_op->>'lease')::uuid,
    '{"name":"Different retry payload"}'::jsonb,false,false);
  assert result @> jsonb_build_object('id',settled_id,'state','completed','count',1);
  assert public.careers_reconcile_expired(100) @> '{"checked":0,"released":0,"settled":0,"errors":0}';
  assert (select available_diamonds=20 and reserved_diamonds=0 and burned_diamonds=10
    from public.diamond_wallets where user_id=settled);
  assert (public.get_public_diamond_totals()->>'careersDiamondsBurned')::numeric=burn_before+10;

  begin
    perform public.careers_reconcile_expired(251);
    raise exception 'Unbounded recovery batch was accepted';
  exception when raise_exception then assert sqlerrm='CAREERS_INVALID_BATCH'; end;
end $$;
rollback;
