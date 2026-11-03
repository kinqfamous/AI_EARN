import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../supabase/migrations/202611030001_email_system.sql', import.meta.url), 'utf8');
const marketingMigration = await readFile(new URL('../supabase/migrations/202611030003_marketing_subscription_management.sql', import.meta.url), 'utf8');
const sender = await readFile(new URL('../supabase/functions/send-emails/index.ts', import.meta.url), 'utf8');
const webhook = await readFile(new URL('../supabase/functions/resend-webhook/index.ts', import.meta.url), 'utf8');
const admin = await readFile(new URL('../src/app/api/admin/email/route.ts', import.meta.url), 'utf8');
const appUrl = await readFile(new URL('../src/lib/email/app-url.ts', import.meta.url), 'utf8');
const urlMigration = await readFile(new URL('../supabase/migrations/202611030002_email_app_url_links.sql', import.meta.url), 'utf8');

test('email schema is private and includes durable delivery, consent, and version history', () => {
  for (const table of ['email_templates','email_template_versions','email_preferences','email_campaigns','campaign_recipients','email_suppressions','email_outbox','email_delivery_logs']) {
    assert.match(migration, new RegExp(`create table if not exists public\\.${table}\\b`));
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`));
  }
  assert.match(migration, /on conflict\(event_key\) do nothing/);
  assert.match(migration, /for update skip locked/);
  assert.match(migration, /Transactional email enqueue failed for table/);
  assert.match(migration, /create trigger email_template_versions_capture after insert or update/);
});

test('verified financial and security events enqueue all requested transactional templates', () => {
  for (const template of ['payment_confirmation','account_upgrade','subscription_expiration','withdrawal_requested','withdrawal_paid','password_changed']) {
    assert.match(migration, new RegExp(`\\('${template}','transactional'`));
  }
  for (const trigger of ['email_payment_event','email_subscription_event','email_withdrawal_event','email_password_changed']) assert.match(migration, new RegExp(`create trigger ${trigger}`));
  assert.match(migration, /create or replace function public\.expire_due_subscriptions/);
});

test('marketing sends enforce consent and use idempotent provider delivery', () => {
  assert.match(migration, /p\.marketing_opt_in/);
  assert.match(migration, /p_audience<>'marketing_subscribers'/);
  assert.match(sender, /Idempotency-Key.*aiearn-/);
  assert.match(sender, /rpc\/is_email_recipient_eligible/);
  assert.match(marketingMigration, /p\.marketing_opt_in/);
  assert.match(admin, /body\.audience !== 'marketing_subscribers'/);
  assert.match(admin, /TEST_MUST_USE_YOUR_VERIFIED_ADMIN_EMAIL/);
});

test('verified-user email is limited to predefined operational notices', () => {
  assert.match(migration, /create or replace function public\.create_operational_email_notice/);
  assert.match(migration, /p_service not in \('chat','payments','subscriptions','withdrawals','account_access'\)/);
  assert.match(migration, /p_notice not in \('maintenance_scheduled','service_interruption','service_restored'\)/);
  assert.match(admin, /create_operational_email_notice/);
  assert.match(admin, /if \(body\?\.audience === 'verified_users'\)/);
});

test('provider webhook verifies signatures and deduplicates event IDs', () => {
  assert.match(webhook, /svix-signature/);
  assert.match(webhook, /crypto\.subtle\.sign\('HMAC'/);
  assert.match(migration, /email_webhook_events/);
  assert.match(migration, /email_delivery_logs_webhook_event_unique/);
});

test('email unsubscribe and dashboard links use NEXT_PUBLIC_APP_URL', () => {
  assert.match(admin, /emailAppUrl\('\/api\/email\/unsubscribe'\)/);
  assert.doesNotMatch(admin, /NEXT_PUBLIC_SITE_URL/);
  assert.match(appUrl, /process\.env\.NEXT_PUBLIC_APP_URL/);
  assert.match(sender, /Deno\.env\.get\('NEXT_PUBLIC_APP_URL'\)/);
  assert.match(sender, /new URL\('\/dashboard', appUrl\.origin\)/);
  assert.match(urlMigration, /dashboard_url/);
});
