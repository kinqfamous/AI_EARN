alter table public.withdrawal_settings
  add column if not exists support_email text check (
    support_email is null or (length(support_email) <= 254 and support_email ~* '^[A-Z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+$')
  );

create or replace function public.update_withdrawal_settings(p_values jsonb, p_reason text)
returns public.withdrawal_settings language plpgsql security definer set search_path = public, pg_temp as $$
declare v_before public.withdrawal_settings%rowtype; v_after public.withdrawal_settings%rowtype;
begin
  if not public.withdrawal_is_admin('configure') then raise exception 'Withdrawal configuration permission required'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 8 then raise exception 'Change reason required'; end if;
  if p_values is null or p_values = '{}'::jsonb or exists (
    select 1 from jsonb_object_keys(p_values) as setting_keys(key)
    where key not in ('withdrawals_enabled', 'payout_execution_enabled', 'min_withdrawal_diamonds',
      'max_daily_withdrawal_diamonds', 'withdrawal_fee_bps', 'diamonds_per_usdc', 'processing_notice_hours','support_email')
  ) then raise exception 'Invalid settings update'; end if;
  if p_values ? 'support_email' and p_values->>'support_email' is not null and p_values->>'support_email' !~* '^[A-Z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+$' then raise exception 'Invalid support email'; end if;
  select * into v_before from public.withdrawal_settings where id = 1 for update;
  update public.withdrawal_settings set
    withdrawals_enabled = coalesce((p_values ->> 'withdrawals_enabled')::boolean, withdrawals_enabled),
    payout_execution_enabled = coalesce((p_values ->> 'payout_execution_enabled')::boolean, payout_execution_enabled),
    min_withdrawal_diamonds = coalesce((p_values ->> 'min_withdrawal_diamonds')::bigint, min_withdrawal_diamonds),
    max_daily_withdrawal_diamonds = coalesce((p_values ->> 'max_daily_withdrawal_diamonds')::bigint, max_daily_withdrawal_diamonds),
    withdrawal_fee_bps = coalesce((p_values ->> 'withdrawal_fee_bps')::integer, withdrawal_fee_bps),
    diamonds_per_usdc = coalesce((p_values ->> 'diamonds_per_usdc')::bigint, diamonds_per_usdc),
    processing_notice_hours = coalesce((p_values ->> 'processing_notice_hours')::integer, processing_notice_hours),
    support_email = case when p_values ? 'support_email' then nullif(btrim(p_values->>'support_email'),'') else support_email end,
    updated_by = auth.uid(), updated_at = now()
    where id = 1 returning * into v_after;
  insert into public.withdrawal_admin_audit(actor_user_id, action, previous_status, new_status, reason, metadata)
    values (auth.uid(), 'settings_update', null, null, p_reason,
      jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_after)));
  return v_after;
end $$;
revoke all on function public.update_withdrawal_settings(jsonb, text) from public, anon, authenticated;

create or replace function public.admin_update_withdrawal_settings(p_actor_id uuid,p_values jsonb,p_reason text)
returns public.withdrawal_settings language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if p_values ? 'support_email' and not exists(select 1 from public.admin_staff_roles where user_id=p_actor_id and role='super_admin') then
    raise exception 'Super Admin permission required to change public support email';
  end if;
  perform public.admin_set_withdrawal_actor(p_actor_id,'configure');
  return public.update_withdrawal_settings(p_values,p_reason);
end $$;
revoke all on function public.admin_update_withdrawal_settings(uuid,jsonb,text) from public, anon, authenticated;
grant execute on function public.admin_update_withdrawal_settings(uuid,jsonb,text) to service_role;
