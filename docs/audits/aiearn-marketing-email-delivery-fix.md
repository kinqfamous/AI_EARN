# AI EARN marketing email delivery investigation and fix

**29 November 2026 · Local implementation and isolated validation · Hosted migration still required**

## Confirmed root cause

The known remote Supabase project is missing the newsletter campaign database functions required by the application. The platform owner's recorded `npx supabase db push` stopped while applying `202611290002_blog_newsletter.sql`, with `ERROR: must be owner of table users` on `create index newsletter_confirmed_auth_email on auth.users(...)`. That migration is transactional, so it did not install `public.newsletter_campaign` or the companion newsletter subscriber, recipient, analytics, and delivery-eligibility functions. The subsequent `202611290003_blog_engagement.sql` was not reached either.

The current admin campaign endpoint calls `public.newsletter_campaign`. When that RPC is absent, the endpoint previously returned the generic `EMAIL_CAMPAIGN_CREATE_FAILED`, making the schema mismatch look like an ordinary send failure. Campaign delivery cannot start: no campaign or outbox rows can be created through this path. Resend rejection, bounces, or deliverability are downstream and cannot explain this pre-outbox failure. No provider credentials, private subscriber data, or hosted logs were inspected.

The migration in this checkout has already been corrected to avoid creating an owner-only expression index on managed `auth.users`. Its set-based registered-recipient reads do not require that index. No remote migration was applied as part of this work.

## Lifecycle findings

- Homepage and blog forms submit to `/api/newsletter`; guest signups require explicit consent, same-origin submission, rate limiting, and Turnstile. Registered, verified users update account preferences through the same API.
- Guest email addresses remain pending until the single-use verification link is confirmed. Account subscriptions require a verified address. Both paths store topic consent; hard suppression and opt-outs take precedence.
- The private subscriber directory joins guest newsletter records with verified account preferences by normalized email. It avoids duplicate audience addresses and returns registered or guest subscribers. Campaign creation selects recipients for the requested topic, then creates one recipient/outbox row per eligible address.
- The outbox worker rechecks newsletter eligibility and suppression immediately before submission. It requires an unsubscribe link, sends with a stable Resend idempotency key, persists provider acceptance separately from delivery webhook status, and retries transient failures with bounded delays. Test-mode and operational notices remain separate.
- The five-minute scheduled worker claims ordinary due rows, including campaign rows. The urgent path selects only urgent, non-campaign transactional templates. Campaign processing is not filtered out by the scheduler optimization and marketing does not occupy the urgent path.
- The admin subscriber list and marketing analytics use functions installed in the blocked newsletter migration. Their current source handles guest recipients; before the migration is applied, the old analytics function counts only registered account preferences and cannot report the integrated audience.
- Email senders and provider configuration could not be verified from this local workspace. A successful Resend API response means accepted by the provider; actual delivery remains determined by Resend events/webhooks.

## Fix and behavior change

- Added a safe error classification for missing newsletter RPCs (`PGRST202` / `42883`). The admin API now returns `EMAIL_NEWSLETTER_MIGRATION_REQUIRED`, and the dashboard explains that pending Supabase migrations must be applied. Database details and credentials are not returned to the browser.
- Updated the audience description so the eligible count is not described as registered-only; it includes verified guest subscribers with current consent.
- Preserved the existing shared newsletter campaign RPC, outbox, 5-minute schedule, bounded batches, retry behavior, Resend idempotency, unsubscribe handling, suppression, MFA, and consent rules. No alternate sending path or new scheduled function was introduced.

| Stage | Before | After |
|---|---|---|
| Admin campaign failure caused by missing RPC | Generic `EMAIL_CAMPAIGN_CREATE_FAILED` | Safe, actionable migration-required code and dashboard guidance |
| Integrated audience | Correct in the migration source but unavailable on the remote project while that migration remained unapplied | Still requires the platform owner to apply the pending migration; local eligibility logic is covered by isolated SQL tests when the database test dependency is available |
| Successful campaign request | Queued in the shared database outbox; delivery waits for the next scheduled pass | Same behavior; queued does not claim provider acceptance or final delivery |

## Files changed for this remediation

- `src/lib/email/newsletter.ts`
- `src/app/api/admin/email/route.ts`
- `src/components/admin/EmailManagementPanel.tsx`
- `tests/marketing-subscription.test.mjs`
- This report

The migration correction described above predates this remediation in the current working tree; this task did not change migration SQL.

## Validation

- Passed: `npm run test:marketing-subscription`
- Passed: `npm run test:email-system`
- Passed: `npm run test:email-scheduling`
- Passed: `node tests/email-worker-performance.test.mjs` (25 tests; mocked Resend and database)
- Passed: `npm run typecheck`
- Passed: `npm run lint`
- Passed: `npm run build` (Next.js production build)
- Not run successfully: `tests/blog-newsletter-db.mjs` needs `@electric-sql/pglite`, which is not installed in this checkout. The local PostgreSQL socket also has no running server. No dependency was added to obtain it. Therefore database integration behavior, SQL grants, guest/registered campaign delivery and full end-to-end delivery remain to be rerun in an isolated database environment.
- No live messages were sent. No remote database was queried or changed. No deployment was performed.

## Required platform-owner action

First confirm the linked project and review pending migrations. The corrected migration source must be committed and available to the Supabase CLI before applying it:

```sh
npx supabase migration list --linked
npx supabase db push --linked --dry-run
```

Review the dry-run and ensure `202611290002_blog_newsletter.sql` no longer contains the attempted index on `auth.users`. Then apply only after the platform owner reviews the pending migration list:

```sh
npx supabase db push --linked
```

The CLI may prompt for confirmation. Applying database changes is intentionally left to the owner. Confirm all pending newsletter migrations complete, then verify the admin analytics panel and create a test campaign only to an isolated test subscriber with mocked or test-provider delivery. Do not use an existing subscriber list for a test send.

Confirm these deployed settings without sharing their values: `RESEND_API_KEY`, `RESEND_FROM_EMAIL` on a verified sending domain, `EMAIL_UNSUBSCRIBE_SECRET` (at least 32 random bytes), `EMAIL_CRON_SECRET` in Netlify and Supabase Edge Function secrets, Supabase URL and public key for the Netlify scheduler, and `NEXT_PUBLIC_APP_URL=https://aiearn.chat`. Verify the existing single five-minute schedule and inspect sanitized Edge Function/Netlify logs. Resend account permissions, sending limits, domain status and webhook delivery were not verifiable here.

## Readiness

**Application-level diagnosis and error handling are ready for review. Hosted delivery is not yet verified or declared resolved.** The known remote migration failure is a deployment prerequisite. After the owner applies the corrected migration, run the isolated database suite and an isolated provider test, then inspect delivery webhook status. No deployment or external change was made.
