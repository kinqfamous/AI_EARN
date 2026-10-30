# AI EARN management access

## What this phase provides

- Server-validated, verified Supabase sessions for management APIs.
- One-time primary administrator bootstrap tied to the verified `AI_EARN_ADMIN_EMAIL` and a database-persisted user ID.
- Database-backed moderator assignment and revocation. Moderator withdrawal access is synchronized as review-only.
- Admin and Moderator overview, paginated user search, account suspension/block controls, and management navigation.
- Append-only audit and enforcement histories; suspension duration is limited to 24 hours, 7 days, or 30 days.
- Super Admin daily chat quota resets, searchable from the staff user directory by email or username, with an immutable reset marker and audit record. The marker resets the app's current browser-local chat count while preserving conversation history.
- Super Admin manual diamond credits or deductions with a specific integer amount, a reason, database ledger entry, and idempotent retry protection. User directory actions preselect the target account.
- `aal2` MFA enforcement for withdrawal approval, retry, refund, payout-absence resolution, and withdrawal settings at both the API and database permission function.
- Account restrictions checked when requesting chat replies and when reserving withdrawal diamonds. Maintenance mode is stored in Supabase, displays a branded page to ordinary visitors, and blocks those same operations. Other protected APIs still need explicit maintenance checks before treating this as a full platform lock.

Payment review, revenue, subscription recovery, and editable per-plan reward settings are **not enabled**. The current repository has no payment-intent persistence or verified payment webhook, and chat history/counting remain browser-local development state. Quota reset updates the count in browsers that load the persisted marker; it does not migrate chat history or replace a future server-authoritative quota ledger. The admin UI reports payment/revenue metrics as unavailable; it does not invent values or allow staff to mark unverified payments as paid. Super Admins can issue idempotent audited manual diamond adjustments, with `aal2` required. The existing withdrawal settings panel continues to support audited conversion-rate, fee, minimum, daily-limit, and availability changes under its current permission gates.

## Existing business-rule conflict

The brief's requested reward-cap defaults conflict with both the existing frontend config and already-applied migration `202610300001_stack_subscription_rewards.sql`. The existing caps are Free 300, Starter 750, Basic 1,200, Pro 4,500, Business 13,500, and Elite 36,000 diamonds; the brief proposes 100, 450, 900, 3,000, 11,500, and 25,000. This implementation preserves the established values and does not rewrite live subscription entitlements. A separately reviewed, versioned reward-settings migration and decision are required before changing them.

## Configure and apply

1. In the project root `.env.local`, set the server-only value:

   ```env
   AI_EARN_ADMIN_EMAIL=admin@example.com
   ```

   Keep `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` server-only as well. Do not prefix them with `NEXT_PUBLIC_`, commit them, or paste their values into chat.

2. Sign in to the Supabase CLI project that is already linked, then apply the additive migration without resetting the database:

   ```bash
   npx supabase db push --linked
   ```

   Review the CLI migration list before confirming. Migrations `202610300007_admin_moderator_rbac.sql` and `202610300008_admin_chat_quota_resets.sql` depend on the existing subscriptions, referrals, profiles, and withdrawals migrations.

3. Restart Next.js after changing `.env.local`:

   ```bash
   npm run dev
   ```

4. Sign into AI EARN with the verified account whose email matches `AI_EARN_ADMIN_EMAIL`, open `/admin`, and choose **Initialize primary admin**. This bootstrap can succeed only once. The primary account is persisted by immutable Auth user ID; a later environment email change does not grant a new account access automatically.

5. Enable MFA for the primary administrator and any moderator who will review withdrawals. Financial actions are rejected unless the Supabase access token has assurance level `aal2`.

6. From `/admin/team`, assign moderators using their registered, verified email. A moderator receives user review, temporary suspension, and withdrawal review access; they cannot manage roles, settings, rewards, permanent blocks, or refunds.

## Primary administrator recovery

If `AI_EARN_ADMIN_EMAIL` changes or the primary account is lost, the one-time bootstrap intentionally stays closed. First verify the replacement email in Supabase Auth and approve the transfer out of band. Then, in the Supabase SQL editor as the database owner, run a reviewed transaction that:

1. Selects the existing `super_admin` user ID and the replacement `auth.users.id` by the exact, verified email.
2. Confirms `email_confirmed_at` is not null and that the replacement account is not blocked.
3. Moves the `admin_staff_roles` `super_admin` row to the replacement ID, updates its withdrawal grants, and appends a recovery event to `admin_audit_logs`.
4. Commits only after checking the affected IDs and grants.

Do not delete the old role and leave it unassigned. Use a transaction and retain the audit entry. This is a manual recovery by a trusted database owner, not an application endpoint.

The following transaction is a recovery template; replace the email and reason only after the out-of-band identity check. Review the selected old and new IDs before committing:

```sql
begin;
do $recovery$
declare
  old_admin uuid;
  new_admin uuid;
  approved_email text := lower('REPLACE_WITH_VERIFIED_ADMIN_EMAIL');
  transfer_reason text := 'Approved primary administrator account recovery';
begin
  select user_id into old_admin from public.admin_staff_roles where role='super_admin' for update;
  select id into new_admin from auth.users
    where lower(email)=approved_email and email_confirmed_at is not null;
  if old_admin is null or new_admin is null or old_admin=new_admin then
    raise exception 'Recovery requires one existing primary admin and a different verified replacement account';
  end if;
  delete from public.admin_staff_roles where user_id=new_admin and role='moderator';
  update public.admin_staff_roles set user_id=new_admin, assigned_by=old_admin, assigned_at=now()
    where user_id=old_admin and role='super_admin';
  delete from public.withdrawal_admins where user_id=old_admin;
  insert into public.withdrawal_admins(user_id,can_review,can_refund,can_configure)
    values(new_admin,true,true,true)
    on conflict(user_id) do update set can_review=true,can_refund=true,can_configure=true;
  insert into public.admin_audit_logs(actor_user_id,actor_role,action_type,target_type,target_id,reason,previous_values,new_values)
    values(old_admin,'super_admin','primary_admin_recovery','staff',new_admin::text,transfer_reason,
      jsonb_build_object('primary_admin_user_id',old_admin),jsonb_build_object('primary_admin_user_id',new_admin));
end
$recovery$;
-- Inspect the new primary role and grants before committing.
select user_id,role,assigned_by,assigned_at from public.admin_staff_roles where role='super_admin';
select user_id,can_review,can_refund,can_configure from public.withdrawal_admins
  where user_id=(select user_id from public.admin_staff_roles where role='super_admin');
commit;
```

## Verification

Run:

```bash
npm run typecheck
npm run lint
npm run test:admin-rbac
npm run test:chat-client
```

The automated RBAC tests cover role capability boundaries, verified-email matching, enforcement decisions, and MFA assurance parsing. Database-level RLS, migration execution, multi-user concurrency, and full payment/payout integration still require a Supabase staging project and are not certified by these local checks. Keep `WITHDRAWALS_ENABLED` and `PAYOUT_EXECUTION_ENABLED` disabled until the payout worker, treasury controls, and reconciliation path are independently reviewed.
