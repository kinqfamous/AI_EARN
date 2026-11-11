-- Authenticate the actual administrator session at both API and database boundaries.
-- No policy values, schedules or financial rows are changed.
begin;

create function public.reward_policy_mfa_context(p_actor uuid)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_claims text:=current_setting('request.jwt.claims',true); v_jwt jsonb:=auth.jwt();
begin
 if coalesce(v_jwt->>'role','')<>'authenticated' or auth.uid() is distinct from p_actor
   or coalesce(v_jwt->>'aal','')<>'aal2' then raise exception 'Verified Super Admin MFA session required'; end if;
 if coalesce(v_jwt->>'exp','') !~ '^[0-9]{1,12}$' then raise exception 'Unexpired session required'; end if;
 if (v_jwt->>'exp')::bigint<=extract(epoch from clock_timestamp()) then raise exception 'Unexpired session required'; end if;
 if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin')
   or not exists(select 1 from auth.users where id=p_actor and email_confirmed_at is not null)
   or public.admin_user_is_restricted(p_actor) then raise exception 'Super admin required'; end if;
 -- Only owner-executable wrappers reach this bridge after checking trusted JWT claims.
 -- Restore the original claims on normal return; an exception rolls back this local setting.
 perform set_config('request.jwt.claims',jsonb_build_object('role','service_role','sub',p_actor)::text,true);
 return v_claims;
end $$;
revoke all on function public.reward_policy_mfa_context(uuid) from public,anon,authenticated,service_role;

alter function public.admin_publish_subscription_reward_policy(uuid,jsonb,text,timestamptz,jsonb,uuid)
 rename to admin_publish_subscription_reward_policy_internal;
alter function public.admin_cancel_subscription_reward_policy(uuid,uuid,text)
 rename to admin_cancel_subscription_reward_policy_internal;
alter function public.admin_schedule_initial_reward_policy_activation(uuid,timestamptz,text)
 rename to admin_schedule_initial_reward_policy_activation_internal;
alter function public.admin_publish_membership_plan_version(uuid,text,integer,integer,integer,integer,text)
 rename to admin_publish_membership_plan_version_internal;
revoke all on function public.admin_publish_subscription_reward_policy_internal(uuid,jsonb,text,timestamptz,jsonb,uuid),
 public.admin_cancel_subscription_reward_policy_internal(uuid,uuid,text),
 public.admin_schedule_initial_reward_policy_activation_internal(uuid,timestamptz,text),
 public.admin_publish_membership_plan_version_internal(uuid,text,integer,integer,integer,integer,text)
 from public,anon,authenticated,service_role;

create function public.admin_publish_subscription_reward_policy(p_actor uuid,p_policies jsonb,p_reason text,
 p_effective_at timestamptz,p_expected_versions jsonb,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_claims text; v_result jsonb;
begin
 v_claims:=public.reward_policy_mfa_context(p_actor);
 v_result:=public.admin_publish_subscription_reward_policy_internal(p_actor,p_policies,p_reason,p_effective_at,p_expected_versions,p_request_id);
 perform set_config('request.jwt.claims',v_claims,true);
 return v_result;
end $$;
create function public.admin_cancel_subscription_reward_policy(p_actor uuid,p_schedule_id uuid,p_reason text)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_claims text;
begin
 v_claims:=public.reward_policy_mfa_context(p_actor);
 perform public.admin_cancel_subscription_reward_policy_internal(p_actor,p_schedule_id,p_reason);
 perform set_config('request.jwt.claims',v_claims,true);
end $$;
create function public.admin_schedule_initial_reward_policy_activation(p_actor uuid,p_effective_at timestamptz,p_reason text)
returns timestamptz language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_claims text; v_result timestamptz;
begin
 v_claims:=public.reward_policy_mfa_context(p_actor);
 v_result:=public.admin_schedule_initial_reward_policy_activation_internal(p_actor,p_effective_at,p_reason);
 perform set_config('request.jwt.claims',v_claims,true);
 return v_result;
end $$;
create function public.admin_publish_membership_plan_version(p_actor uuid,p_plan_id text,p_price_usdc integer,
 p_daily_chat_limit integer,p_diamonds_per_chat integer,p_monthly_cap integer,p_reason text)
returns bigint language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_claims text; v_result bigint;
begin
 v_claims:=public.reward_policy_mfa_context(p_actor);
 v_result:=public.admin_publish_membership_plan_version_internal(p_actor,p_plan_id,p_price_usdc,p_daily_chat_limit,p_diamonds_per_chat,p_monthly_cap,p_reason);
 perform set_config('request.jwt.claims',v_claims,true);
 return v_result;
end $$;
revoke all on function public.admin_publish_subscription_reward_policy(uuid,jsonb,text,timestamptz,jsonb,uuid),
 public.admin_cancel_subscription_reward_policy(uuid,uuid,text),
 public.admin_schedule_initial_reward_policy_activation(uuid,timestamptz,text),
 public.admin_publish_membership_plan_version(uuid,text,integer,integer,integer,integer,text)
 from public,anon,authenticated,service_role;
grant execute on function public.admin_publish_subscription_reward_policy(uuid,jsonb,text,timestamptz,jsonb,uuid),
 public.admin_cancel_subscription_reward_policy(uuid,uuid,text),
 public.admin_schedule_initial_reward_policy_activation(uuid,timestamptz,text),
 public.admin_publish_membership_plan_version(uuid,text,integer,integer,integer,integer,text) to authenticated;
commit;
