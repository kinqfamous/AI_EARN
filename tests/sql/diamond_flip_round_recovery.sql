begin;

do $$
declare
  round public.diamond_flip_flips%rowtype;
  recovered jsonb;
begin
  assert has_function_privilege('service_role', 'public.diamond_flip_finalize(uuid)', 'execute');
  assert not has_function_privilege('authenticated', 'public.diamond_flip_finalize(uuid)', 'execute');
  assert not has_function_privilege('authenticated', 'public.diamond_flip_recover_round(uuid,uuid)', 'execute');
  assert not has_function_privilege('anon', 'public.diamond_flip_recover_round(uuid,uuid)', 'execute');

  select * into strict round from public.diamond_flip_flips where status='accepted';
  set local role service_role;
  assert public.diamond_flip_recover_round(gen_random_uuid(), round.id) = '{"status":"not_found"}'::jsonb;
  reset role;
  assert (select status='accepted' from public.diamond_flip_flips where id=round.id);
  set local role service_role;
  recovered := public.diamond_flip_recover_round(round.user_id, round.id);
  assert recovered->>'status'='completed';
  assert recovered#>>'{flip,id}'=round.id::text;
  assert recovered#>>'{flip,outcome}' in ('heads','tails');
  assert recovered#>'{flip,wager}'=to_jsonb(round.wager::text);
  assert public.diamond_flip_recover_round(round.user_id, round.id)=recovered;
  reset role;

  assert (select count(*)=1 from public.diamond_flip_ledger where operation_key='settlement:'||round.id);
  assert game_private.stake_reconciled();
end
$$;

rollback;
