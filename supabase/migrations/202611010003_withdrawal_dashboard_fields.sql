-- Restore dashboard fields omitted by an older deployed version of this RPC.
-- The admin UI needs payout attempts for reconciliation and an overdue count.
create or replace function public.get_admin_withdrawal_dashboard()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_settings public.withdrawal_settings%rowtype; v_requests jsonb; v_audit jsonb; v_attempts jsonb;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then raise exception 'Service role required'; end if;
  select * into v_settings from public.withdrawal_settings where id = 1;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'userId', user_id, 'destinationWallet', destination_wallet,
    'requestedDiamonds', requested_diamonds::text,
    'grossUsdcBaseUnits', gross_usdc_base_units::text,
    'feeUsdcBaseUnits', fee_usdc_base_units::text,
    'netUsdcBaseUnits', net_usdc_base_units::text,
    'status', status, 'submittedAt', submitted_at, 'approvedAt', approved_at,
    'completedAt', completed_at, 'verifiedPayoutSignature', verified_payout_signature
  ) order by submitted_at desc), '[]'::jsonb) into v_requests
    from (select * from public.withdrawals order by submitted_at desc limit 100) recent;
  select coalesce(jsonb_agg(jsonb_build_object(
    'actorUserId', actor_user_id, 'action', action, 'withdrawalId', withdrawal_id,
    'previousStatus', previous_status, 'newStatus', new_status, 'reason', reason,
    'createdAt', created_at
  ) order by created_at desc), '[]'::jsonb) into v_audit
    from (select * from public.withdrawal_admin_audit order by created_at desc limit 50) recent;
  select coalesce(jsonb_agg(jsonb_build_object(
    'attemptId', id, 'withdrawalId', withdrawal_id, 'attemptNumber', attempt_number,
    'signature', transaction_signature, 'status', status,
    'submittedAt', submitted_at, 'finalizedAt', finalized_at
  ) order by created_at desc), '[]'::jsonb) into v_attempts
    from (select * from public.withdrawal_payout_attempts order by created_at desc limit 100) recent;
  return jsonb_build_object(
    'settings', jsonb_build_object(
      'withdrawalsEnabled', v_settings.withdrawals_enabled,
      'payoutExecutionEnabled', v_settings.payout_execution_enabled,
      'minWithdrawalDiamonds', v_settings.min_withdrawal_diamonds::text,
      'maxDailyWithdrawalDiamonds', v_settings.max_daily_withdrawal_diamonds::text,
      'feeBps', v_settings.withdrawal_fee_bps,
      'diamondsPerUsdc', v_settings.diamonds_per_usdc::text,
      'processingNoticeHours', v_settings.processing_notice_hours,
      'network', v_settings.network, 'usdcMint', v_settings.usdc_mint,
      'updatedAt', v_settings.updated_at, 'updatedBy', v_settings.updated_by
    ),
    'withdrawals', v_requests, 'attempts', v_attempts, 'audit', v_audit,
    'totalReservedDiamonds', (select coalesce(sum(reserved_diamonds), 0)::text from public.diamond_wallets),
    'pendingNetUsdcBaseUnits', (select coalesce(sum(net_usdc_base_units), 0)::text
      from public.withdrawals where status in ('pending_review', 'approved', 'payout_preparing',
        'payout_submitted', 'confirming', 'reconciliation_required')),
    'completedFeeUsdcBaseUnits', (select coalesce(sum(fee_usdc_base_units), 0)::text
      from public.withdrawals where status = 'completed'),
    'overdueRequests', (select count(*)::text from public.withdrawals
      where submitted_at < now() - make_interval(hours => v_settings.processing_notice_hours)
        and status in ('pending_review', 'approved', 'payout_preparing', 'payout_submitted', 'confirming', 'reconciliation_required')),
    'submittedTodayDiamonds', (select coalesce(sum(requested_diamonds), 0)::text from public.withdrawals
      where (submitted_at at time zone 'UTC')::date = (now() at time zone 'UTC')::date)
  );
end $$;
revoke all on function public.get_admin_withdrawal_dashboard() from public, anon, authenticated;
grant execute on function public.get_admin_withdrawal_dashboard() to service_role;
