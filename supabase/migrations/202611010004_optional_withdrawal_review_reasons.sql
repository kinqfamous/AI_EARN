-- Keep the database audit rows complete while allowing routine review and
-- verified manual payout actions without requiring the admin to type a reason.
create or replace function public.admin_review_withdrawal(
  p_actor_id uuid,p_withdrawal_id uuid,p_approve boolean,p_reason text
) returns text language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform public.admin_set_withdrawal_actor(p_actor_id,'review');
  return public.review_withdrawal(
    p_withdrawal_id,p_approve,coalesce(nullif(btrim(p_reason),''),'No reason provided (optional)')
  );
end $$;
revoke all on function public.admin_review_withdrawal(uuid,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.admin_review_withdrawal(uuid,uuid,boolean,text) to service_role;

create or replace function public.admin_record_manual_withdrawal(
  p_actor_id uuid, p_withdrawal_id uuid, p_signature text, p_reason text
) returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_request public.withdrawals%rowtype;
  v_reserved bigint;
  v_attempt_number integer;
  v_reason text := coalesce(nullif(btrim(p_reason),''),'No reason provided (optional)');
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Service role required'; end if;
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor_id and role='super_admin') or
     not exists(select 1 from public.withdrawal_admins where user_id=p_actor_id and can_review) then
    raise exception 'Super administrator payout permission required';
  end if;
  if p_signature !~ '^[1-9A-HJ-NP-Za-km-z]{80,100}$' then
    raise exception 'A valid transaction signature is required';
  end if;
  select * into v_request from public.withdrawals where id=p_withdrawal_id for update;
  if not found then raise exception 'Withdrawal not found'; end if;
  if v_request.status='completed' and v_request.verified_payout_signature=p_signature then return 'completed'; end if;
  if v_request.status<>'approved' then raise exception 'Only an approved withdrawal can be paid manually'; end if;
  if exists(select 1 from public.withdrawal_payout_attempts where withdrawal_id=p_withdrawal_id
      and status in ('preparing','submitted','confirming','uncertain','verified_finalized')) then
    raise exception 'An automatic payout attempt must be resolved before recording a manual payment';
  end if;
  select reserved_diamonds into v_reserved from public.diamond_wallets where user_id=v_request.user_id for update;
  if coalesce(v_reserved,0)<v_request.requested_diamonds then raise exception 'Reserved diamonds are missing'; end if;
  select coalesce(max(attempt_number),0)+1 into v_attempt_number from public.withdrawal_payout_attempts where withdrawal_id=p_withdrawal_id;
  insert into public.withdrawal_payout_attempts(
    withdrawal_id,attempt_number,transaction_signature,destination_token_account,
    expected_usdc_base_units,status,submitted_at,finalized_at,verification_result
  ) values (
    p_withdrawal_id,v_attempt_number,p_signature,v_request.destination_token_account,
    v_request.net_usdc_base_units,'verified_finalized',now(),now(),
    jsonb_build_object('method','independent_mainnet_rpc_verification','manual',true)
  );
  update public.diamond_wallets set reserved_diamonds=reserved_diamonds-v_request.requested_diamonds,
    burned_diamonds=burned_diamonds+v_request.requested_diamonds,updated_at=now()
    where user_id=v_request.user_id;
  insert into public.withdrawal_wallet_ledger(user_id,withdrawal_id,event_type,available_delta,reserved_delta,burned_delta)
    values(v_request.user_id,p_withdrawal_id,'withdrawal_burn',0,-v_request.requested_diamonds,v_request.requested_diamonds);
  update public.withdrawals set status='completed',completed_at=now(),verified_payout_signature=p_signature,updated_at=now()
    where id=p_withdrawal_id;
  insert into public.withdrawal_admin_audit(actor_user_id,action,withdrawal_id,previous_status,new_status,reason,metadata)
    values(p_actor_id,'manual_payout_completed',p_withdrawal_id,'approved','completed',v_reason,
      jsonb_build_object('signature',p_signature,'net_usdc_base_units',v_request.net_usdc_base_units::text));
  return 'completed';
end $$;
revoke all on function public.admin_record_manual_withdrawal(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.admin_record_manual_withdrawal(uuid,uuid,text,text) to service_role;
