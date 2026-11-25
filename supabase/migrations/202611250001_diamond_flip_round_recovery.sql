-- The consolidation migration revoked the existing server-only finalizer grant.
-- Keep that entry point working during rollout and for older API deployments.
grant execute on function public.diamond_flip_finalize(uuid) to service_role;

-- Ownership is checked before touching a financial row. The existing finalizer
-- owns the lock order and makes concurrent settlement attempts idempotent.
create function public.diamond_flip_recover_round(p_user uuid, p_id uuid)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public
set lock_timeout = '1500ms'
as $$
declare
  f public.diamond_flip_flips%rowtype;
begin
  select * into f from public.diamond_flip_flips where id=p_id and user_id=p_user;
  if not found then return jsonb_build_object('status','not_found'); end if;

  -- Abandon serializes with acceptance and can only expire a prepared row.
  if f.status='prepared' and f.created_at<clock_timestamp()-interval '15 minutes' then
    perform public.diamond_flip_abandon(p_user,p_id);
    select * into strict f from public.diamond_flip_flips where id=p_id and user_id=p_user;
  end if;
  if f.status='accepted' then
    perform public.diamond_flip_finalize(f.id);
    select * into strict f from public.diamond_flip_flips where id=p_id and user_id=p_user;
  end if;
  if f.status<>'completed' then return jsonb_build_object('status',f.status); end if;

  return jsonb_build_object('status','completed','flip',jsonb_build_object(
    'id',f.id,'status',f.status,'choice',f.choice,'outcome',f.outcome,
    'wager',f.wager::text,'fee',f.fee::text,'payout',f.payout::text,'feeBps',f.fee_bps,
    'commitment',f.commitment,'seed_reveal',f.seed_reveal,'client_seed',f.client_seed,
    'created_at',f.created_at,'last_error',f.last_error,'protocol',f.protocol_version,'receipt',f.accepted_receipt
  ));
end
$$;

revoke all on function public.diamond_flip_recover_round(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.diamond_flip_recover_round(uuid,uuid) to service_role;

notify pgrst, 'reload schema';
