# AI EARN email system

## What is implemented

- `202611030001_email_system.sql` creates versioned templates, marketing consent, suppressions, campaigns, recipients, transactional outbox, provider logs, and webhook event deduplication.
- `202611030003_marketing_subscription_management.sql` adds consent audit history, recipient-bound opaque action tokens, invitation and unsubscribe RPCs, rate limiting, aggregate subscriber analytics, and per-campaign invitation settings.
- Payment confirmation, subscription activation/expiration, withdrawal request/completion, and password-change messages are enqueued inside the database transaction that records the verified event. Outbox keys make those notifications idempotent.
- `send-emails` claims rows with `FOR UPDATE SKIP LOCKED`, checks suppression and current marketing consent, renders only declared template variables, and calls Resend with a stable idempotency key. Failures use bounded exponential retries; a mail failure cannot roll back the committed financial action.
- `expire-subscriptions` expires due plans. Schedule it at least hourly so expiry notices are generated promptly. Active plans are checked when the notice is rendered.
- `resend-webhook` validates Svix signatures, deduplicates event IDs, logs delivery outcomes, and suppresses bounced/complained addresses.
- Settings stores marketing opt-in separately, starts off, and records subscribe/unsubscribe events and source. Only a verified account can enable consent. Operational notifications remain separate. New unsubscribe links are opaque and do not expire; existing signed links continue to work until their original one-year expiration. A GET only shows a confirmation page; explicit POST and provider one-click POST revoke consent.
- Admin Email Management is Super Admin and MFA gated. Campaigns remain database-filtered to verified recipients with current consent and no suppression. The optional marketing invitation is available only for the existing fixed operational notice, defaults off, and never changes that notice's recipient list. Each invitation is an opaque 32-byte random token, stored as a SHA-256 hash, expires 14 days after scheduled delivery, and requires an explicit confirmation POST. Suppressed and already-subscribed users do not get an invitation.
- Admin analytics show active subscribers, previously opted-in users who remain unsubscribed, unique users who opted in during the rolling last 30 days, and the eligible marketing audience. Users who subscribed more than once within 30 days count once. Unsubscribe history begins with migration `202611030003`; earlier opt-outs cannot be reconstructed because the old preference row cleared its timestamp and source.

Public signup, registered email topics and article announcements use the same worker and campaign queue. Guest recipients must verify their address before joining the marketing audience. [Blog and newsletter operating instructions](blog.md)

Supabase Auth confirmation and recovery templates/SMTP settings are untouched.

## Apply and deploy

1. Review and apply `supabase/migrations/202611030001_email_system.sql`, `supabase/migrations/202611030002_email_app_url_links.sql`, and `supabase/migrations/202611030003_marketing_subscription_management.sql` to the intended Supabase project, in order.
2. Confirm the existing Resend sending domain is verified, then set the Edge Function secret `RESEND_FROM_EMAIL` to an address on that domain (for example, `AI EARN <updates@example.com>`). The existing `RESEND_API_KEY` is reused.
3. Set `EMAIL_UNSUBSCRIBE_SECRET` in the Next.js/Netlify server environment to a long random secret (at least 32 random bytes). The existing `NEXT_PUBLIC_APP_URL` must be set to the canonical HTTPS site URL; production uses `https://aiearn.chat`.
4. Generate a dedicated scheduler secret with at least 32 random bytes. Set it as `EMAIL_CRON_SECRET` in the Supabase Edge Function secrets and in the Netlify production environment. Do not reuse a Supabase key. Keep `SUPABASE_SERVICE_ROLE_KEY` only for trusted Edge Function database operations; Netlify scheduled functions call the Edge Functions with the public Supabase key and the dedicated scheduler secret.
5. Deploy the Edge Functions `send-emails`, `expire-subscriptions`, and `resend-webhook`. `send-emails` and `expire-subscriptions` have `verify_jwt = false` because their handlers enforce `EMAIL_CRON_SECRET`; the Resend webhook also has JWT verification disabled because it authenticates Svix signatures. Set `RESEND_WEBHOOK_SECRET` from the Resend webhook endpoint configuration.
6. `netlify/functions/send-emails-scheduled.mjs` schedules `send-emails` every five minutes; `netlify/functions/expire-subscriptions-scheduled.mjs` schedules `expire-subscriptions` hourly. Netlify Scheduled Functions run only for published deploys. Before publishing these schedules, inspect Netlify Scheduled Functions and Supabase Cron for existing email/expiry jobs, and disable any duplicate schedule. Keep the scheduler credential out of SQL and job definitions. The separate urgent wakeup uses a dedicated Vault credential.
7. Configure the Resend webhook for delivered, bounced, complained, and delivery-delayed email events, targeting the deployed `resend-webhook` function URL.

The Edge Functions use Supabase's standard `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` function secrets. Also copy the existing `NEXT_PUBLIC_APP_URL` value into the Edge Function secrets so dashboard links resolve to the same app origin. The Netlify scheduler needs `SUPABASE_URL` (or `NEXT_PUBLIC_SUPABASE_URL`), the public anon/publishable key, and `EMAIL_CRON_SECRET`; it must not use the service-role key. Do not add or use `NEXT_PUBLIC_SITE_URL`, and do not alter Supabase Auth custom SMTP settings.

### Scheduler deployment after review

Use one random 64-character hex value (32 random bytes) for both `EMAIL_CRON_SECRET` entries. Generate a local temporary ignored file with restrictive permissions:

```sh
umask 077
printf 'EMAIL_CRON_SECRET=%s\n' "$(openssl rand -hex 32)" > .env.email-cron
```

Set the secret through Supabase CLI and enter the same value from this local file in the Netlify production environment settings. Delete `.env.email-cron` after both settings have been saved. Avoid putting the literal value in shell history, SQL, or logs.

After linking the CLI to the intended project, set the new Edge Function secret and deploy only after review:

```sh
npx supabase secrets set --env-file .env.email-cron
npx supabase functions deploy send-emails --no-verify-jwt
npx supabase functions deploy expire-subscriptions --no-verify-jwt
```

`.env.email-cron` should contain only `EMAIL_CRON_SECRET=<generated-value>` and must be removed after the command. Existing Supabase secrets, including `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, and `NEXT_PUBLIC_APP_URL`, remain configured as before. The repository config explicitly disables gateway JWT verification only for these two functions; the handler rejects requests without the dedicated secret. Keep the single Netlify schedule for each function. The urgent sender wakeup is triggered by an outbox insert and has no separate schedule. In Netlify, add the same `EMAIL_CRON_SECRET` and confirm the public Supabase URL/key are present. Publishing a deploy activates the two declared Netlify schedules; first check for and clear old duplicate email/expiry schedules in the Netlify UI and Supabase **Integrations → Cron / Jobs**.

`public.expire_due_subscriptions()` can be called repeatedly: it updates only rows still `active` whose `expires_at <= now()`, and returns the count updated. Its `SECURITY DEFINER` function has a fixed safe `search_path`; execution is revoked from `PUBLIC`, `anon`, and `authenticated`, and granted to `service_role` (the database owner can also execute its own function). The subscription status trigger enqueues the expiration notice only on `active` → `expired`; the `email_outbox.event_key` uniqueness makes repeated enqueue attempts idempotent. The trigger catches enqueue exceptions and emits a warning rather than aborting the subscription status change, so inspect database logs as well as the outbox for expiry notices. No payment, withdrawal, or subscription payment verification logic is changed by this scheduler.

Netlify Scheduled Functions have a 30-second execution limit; the sender claims up to 25 rows per batch and uses bounded concurrent database work and paced provider starts. The 22-second scheduled work budget is below the relay's 25-second timeout. Confirm actual throughput before relying on it for a large backlog. The outbox claim uses `FOR UPDATE SKIP LOCKED`, stale `sending` leases can be reclaimed, and Resend receives a stable per-outbox idempotency key to make retrying safe.

## Controlled checks

- Run `npm run test:email-system`, `npm run test:email-scheduling`, `npm run test:marketing-subscription`, and `npm run typecheck` for local contract and frontend checks. These tests do not invoke Supabase, Resend, or financial paths.
- Apply the migration to staging first. Confirm the six requested transactional template IDs plus the fixed operational notice template exist, and that every new email table has RLS enabled.
- Use the Admin Email Management **Send test email** action while signed in as a verified Super Admin with MFA. It only accepts that admin's verified registered address and queues a `[TEST]` message. The scheduled sender must be running.
- To test campaign targeting, create a staging test account, explicitly enable Marketing & Community Updates in Settings, and use that account as an eligible subscriber. Verify the campaign recipient count excludes opted-out/unverified/suppressed accounts. Do not use production campaigns as tests.
- Simulate a payment confirmation in staging through the verified payment recording path; confirm one payment email and one upgrade email. For expiry, create an active staging subscription whose expiration is due and invoke `expire_due_subscriptions`.
- For a withdrawal request, use a disposable staging account and confirm its diamond balance is reserved before the email is queued. For a paid withdrawal, use the existing staged payout-verification fixture/path and verify the finalized signature and diamond burn precede the email. Do not send real USDC or bypass payout verification.
- Change a staging user's password through Supabase Auth and confirm the security email is queued. Use the fixed operational notice test for verified-user service notices. Verify one outbox row per event key, then check Resend's event log and the Admin delivery log.
- Test an invitation in staging: scanner-style GET must leave consent unchanged; explicit confirmation should subscribe once; expiry, tampering, reuse, already-subscribed, and suppressed cases should not grant consent. Confirm an invitation never makes an opted-out account a marketing campaign recipient.
- Test unsubscribe with both the visible link and a simulated `List-Unsubscribe=One-Click` POST from a staging marketing email. Confirm the preference is false, the audit event is recorded, hard suppression remains, and a subsequent campaign excludes the account. Test a link preview/GET and confirm it does not change consent.
- Compare the four Admin Marketing Email Analytics counters against staging SQL aggregates. Review `email_consent_events` for consent source and verify that old opt-outs before migration are not represented in history.
- For webhook checks, use Resend's signed test event. Invalid signatures and replayed event IDs must be rejected or acknowledged as duplicates without duplicate logs.

## Operational notes

The sender runs on the Netlify recovery schedule or an authenticated post-commit wakeup. Apply the campaign-status and dispatch migrations, then configure the dedicated urgent Edge and Vault values before publishing the five-minute Netlify schedule. See the [optimization report](audits/aiearn-email-delivery-optimization.md) for verified setup order and local test coverage. Transactional triggers enqueue only when the database has the verified email and confirmation timestamp. Bounces and complaints suppress that address globally. Marketing opt-outs are checked again at send time, including messages that were scheduled earlier.

The campaign editor supports a safe subset of rich-text HTML. General campaigns target only consented subscribers. Verified-user operational notices use a fixed template with predefined service/status choices; financial and security emails are generated from committed server-side events. Super Admin and MFA checks apply to campaign management.
