import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../supabase/migrations/202611030003_marketing_subscription_management.sql', import.meta.url), 'utf8');
const baseMigration = await readFile(new URL('../supabase/migrations/202611030001_email_system.sql', import.meta.url), 'utf8');
const profileRoute = await readFile(new URL('../src/app/api/profile/email-preferences/route.ts', import.meta.url), 'utf8');
const settings = await readFile(new URL('../src/components/App.tsx', import.meta.url), 'utf8');
const adminRoute = await readFile(new URL('../src/app/api/admin/email/route.ts', import.meta.url), 'utf8');
const adminPanel = await readFile(new URL('../src/components/admin/EmailManagementPanel.tsx', import.meta.url), 'utf8');
const managementPage = await readFile(new URL('../src/components/admin/ManagementPage.tsx', import.meta.url), 'utf8');
const styles = await readFile(new URL('../src/app/globals.css', import.meta.url), 'utf8');
const subscribeRoute = await readFile(new URL('../src/app/api/email/subscribe/route.ts', import.meta.url), 'utf8');
const unsubscribeRoute = await readFile(new URL('../src/app/api/email/unsubscribe/route.ts', import.meta.url), 'utf8');
const sender = await readFile(new URL('../supabase/functions/send-emails/index.ts', import.meta.url), 'utf8');
const auth = await readFile(new URL('../src/lib/admin/auth.ts', import.meta.url), 'utf8');
const newsletter = await readFile(new URL('../src/lib/email/newsletter.ts', import.meta.url), 'utf8');

test('Settings starts off, loads saved consent, and updates only after a successful server response', () => {
  assert.match(baseMigration, /marketing_opt_in boolean not null default false/);
  assert.match(settings, /checked=\{marketingOptIn\}/);
  assert.match(settings, /disabled=\{!marketingPreferencesLoaded \|\| !marketingPreferencesAvailable/);
  assert.match(settings, /Receive AI EARN product announcements, promotions, community rewards, special offers, and other marketing updates by email\./);
  assert.match(settings, /setMarketingOptIn\(data\.marketingOptIn === true\)/);
  assert.match(profileRoute, /adminRpc<.*>\('newsletter_set_account'/);
});

test('only verified accounts can enable consent and consent transitions keep timestamps and audit history', () => {
  assert.match(auth, /typeof user\.email_confirmed_at !== 'string'/);
  assert.match(migration, /if p_enabled and v_confirmed is null then raise exception 'VERIFIED_EMAIL_REQUIRED'/);
  assert.match(migration, /insert into public\.email_consent_events\(user_id, action, source\)/);
  assert.match(migration, /consent_source = v_source, unsubscribed_at = null/);
  assert.match(migration, /unsubscribed_at = pg_catalog\.now\(\)/);
  assert.match(migration, /source in \('account_settings','email_invitation','unsubscribe_link'\)/);
});

test('invitation option is opt-in, stored per campaign, previewed, and limited to fixed verified-user notices', () => {
  assert.match(adminPanel, /useState\(false\).*includeMarketingInvitation/s);
  assert.match(adminPanel, /Include Marketing Subscription Button/);
  assert.match(adminPanel, /Stay Connected with AI EARN/);
  assert.match(adminPanel, /includeMarketingInvitation\}/);
  assert.match(adminPanel, /event\.target\.value !== 'verified_users'.*setIncludeMarketingInvitation\(false\)/s);
  assert.match(adminRoute, /include_marketing_invitation: true/);
  assert.match(migration, /include_marketing_invitation boolean not null default false/);
  assert.match(migration, /v_audience = 'verified_users' and v_include_invitation/);
  assert.match(adminRoute, /body\.includeMarketingInvitation === true \|\|.*code: 'INVALID_CAMPAIGN'/s);
});

test('email management is in the super-admin tab row, renders the existing panel, and scrolls on mobile', () => {
  assert.match(managementPage, /\['Email Management', '\/admin\/email'\]/);
  assert.match(managementPage, /import \{ EmailManagementPanel \} from '@\/components\/admin\/EmailManagementPanel'/);
  assert.match(managementPage, /path === '\/admin\/email' && role === 'super_admin' && .*<EmailManagementPanel\/>/);
  assert.match(styles, /@media\(max-width:680px\)\{\.admin-nav\{flex-wrap:nowrap;overflow-x:auto/);
  assert.match(adminPanel, /Campaign history and delivery statistics/);
  assert.doesNotMatch(adminPanel, /Automated email delivery log|dashboard\?\.logs/);
  assert.doesNotMatch(adminRoute, /email_delivery_logs/);
  assert.match(adminPanel, /Send test email/);
  assert.match(adminPanel, /Marketing Email Analytics/);
  assert.match(adminPanel, /email_templates|Compose email/);
});

test('invitation links use random opaque single-purpose tokens without recipient data in the URL', () => {
  assert.match(adminRoute, /randomBytes\(32\)\.toString\('base64url'\)/);
  assert.match(adminRoute, /createHash\('sha256'\)/);
  assert.match(adminRoute, /api\/email\/subscribe.*#t=\$\{token\}/);
  assert.match(subscribeRoute, /location\.hash\.match\(\/\^#t=/);
  assert.match(subscribeRoute, /history\.replaceState/);
  assert.doesNotMatch(adminRoute, /subscribe\?u=|subscribe\?e=/);
});

test('GET invitation page is non-mutating; POST confirmation is expiring, atomic, and single use', () => {
  const getHandler = subscribeRoute.slice(subscribeRoute.indexOf('export async function GET'), subscribeRoute.indexOf('export async function POST'));
  assert.doesNotMatch(getHandler, /adminRpc|confirm_marketing_email_invitation/);
  assert.match(subscribeRoute, /action:'preview'/);
  assert.match(subscribeRoute, /confirm_marketing_email_invitation/);
  assert.match(migration, /expires_at > pg_catalog\.now\(\)/);
  assert.match(migration, /consumed_at is null/);
  assert.match(migration, /decision = case when p_confirm then 'confirmed' else 'declined' end/);
  assert.match(migration, /return pg_catalog\.jsonb_build_object\('status','already_used'\)/);
  assert.match(migration, /update public\.email_preferences set marketing_opt_in = true/);
  assert.match(migration, /and t\.consumed_at is null and t\.expires_at > pg_catalog\.now\(\)/);
});

test('consent action forms enforce same-origin requests while preserving provider one-click unsubscribe', () => {
  assert.match(subscribeRoute, /isSameOriginFormRequest\(request\)/);
  assert.match(unsubscribeRoute, /!oneClick && !isSameOriginFormRequest\(request\)/);
  assert.match(unsubscribeRoute, /form\.get\('List-Unsubscribe'\) === 'One-Click'/);
});

test('invitation page uses the requested consent copy and success state', () => {
  assert.match(subscribeRoute, /Receive product announcements, new features, community news, promotions, and special offers by email\./);
  assert.match(subscribeRoute, /Confirm Subscription/);
  assert.match(subscribeRoute, /No Thanks/);
  assert.match(subscribeRoute, /You are subscribed to AI EARN marketing updates/);
});

test('tampered, expired, reused, already-subscribed, unverified, and suppressed invitation states are handled', () => {
  assert.match(subscribeRoute, /\^\[A-Za-z0-9_-\]\{43\}\$/);
  for (const status of ['expired','already_used','already_subscribed','suppressed','unverified']) assert.match(migration, new RegExp(`'status','${status}'`));
  assert.match(subscribeRoute, /This invitation has expired\. No preference was changed\./);
  assert.match(migration, /not exists\(select 1 from public\.email_suppressions/);
});

test('confirmation attempts are rate-limited without storing raw IP addresses', () => {
  assert.match(subscribeRoute, /allowEmailAction\(request\)/);
  assert.match(migration, /attempts <= 30/);
  assert.match(migration, /window_started_at.*interval '15 minutes'/s);
  assert.match(migration, /ip_hash text primary key/);
});

test('unsubscribe GET does not revoke consent; explicit POST and RFC one-click POST do', () => {
  const getHandler = unsubscribeRoute.slice(unsubscribeRoute.indexOf('export async function GET'), unsubscribeRoute.indexOf('export async function POST'));
  assert.doesNotMatch(getHandler, /adminRpc|unsubscribe_marketing_email/);
  assert.match(unsubscribeRoute, /form\.get\('List-Unsubscribe'\) === 'One-Click'/);
  assert.match(unsubscribeRoute, /adminRpc<.*>\('unsubscribe_marketing_email'/);
  assert.match(sender, /'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'/);
  assert.match(sender, /'List-Unsubscribe': `<\$\{unsubscribeUrl\}>`/);
});

test('unsubscribe tokens are opaque, recipient-bound, idempotent, and preserve existing suppression', () => {
  assert.match(migration, /purpose text not null check \(purpose in \('subscribe_invitation','unsubscribe'\)\)/);
  assert.match(migration, /v_current_email is distinct from v_email/);
  assert.match(migration, /insert into public\.email_consent_events\(user_id, action, source, campaign_id\)/);
  assert.doesNotMatch(migration, /delete from public\.email_suppressions/);
  assert.match(unsubscribeRoute, /unsubscribe_marketing_email_legacy/);
});

test('resubscription requires a fresh explicit action and remains blocked by hard suppression', () => {
  assert.match(migration, /if p_enabled and exists\(select 1 from public\.email_suppressions/);
  assert.match(migration, /consent_source = 'email_invitation'/);
  assert.match(migration, /consent_source = v_source/);
  assert.match(migration, /marketing_opt_in = true, consent_at = pg_catalog\.now\(\)/);
});

test('analytics are server aggregates with current opt-in, unsubscribe history, unique 30-day users, and eligible audience', () => {
  for (const key of ['activeSubscribers','unsubscribedUsers','newSubscribers30Days','eligibleRecipients']) assert.match(migration, new RegExp(`'${key}'`));
  assert.match(migration, /count\(distinct e\.user_id\).*action = 'unsubscribed'/s);
  assert.match(migration, /count\(distinct e\.user_id\).*action = 'subscribed'.*interval '30 days'/s);
  assert.match(migration, /where p\.marketing_opt_in and u\.email is not null and u\.email_confirmed_at is not null/);
  assert.match(adminRoute, /adminRpc<.*>\('admin_email_marketing_analytics'/);
  assert.match(adminRoute, /Promise\.all\(\[/);
  assert.doesNotMatch(adminRoute, /admin_email_marketing_analytics'.*catch\(\(\) => 0\)/s);
  assert.match(adminPanel, /Marketing Email Analytics/);
  assert.match(adminPanel, /New Subscribers · 30 days/);
});

test('analytics API is Super Admin and MFA gated; campaign audience remains consent, verification, and suppression filtered', () => {
  const getHandler = adminRoute.slice(adminRoute.indexOf('export async function GET'), adminRoute.indexOf('export async function POST'));
  assert.match(getHandler, /isSuperAdmin\(context\)/);
  assert.match(getHandler, /!context\.aal2/);
  assert.match(baseMigration, /p_audience<>'marketing_subscribers'/);
  assert.match(baseMigration, /join public\.email_preferences p on p\.user_id=u\.id and p\.marketing_opt_in/);
  assert.match(baseMigration, /u\.email_confirmed_at is not null/);
  assert.match(baseMigration, /not exists\(select 1 from public\.email_suppressions/);
});

test('transactional delivery remains separate from marketing consent checks', () => {
  assert.match(sender, /template\.category === 'marketing'/);
  assert.match(sender, /Idempotency-Key.*aiearn-/);
  assert.match(baseMigration, /create trigger email_payment_event/);
  assert.match(baseMigration, /create trigger email_withdrawal_event/);
  assert.match(baseMigration, /create trigger email_subscription_event/);
});

test('a missing newsletter RPC is surfaced as a safe, actionable migration error', () => {
  assert.match(newsletter, /newsletterRpcUnavailable/);
  assert.match(newsletter, /PGRST202/);
  assert.match(adminRoute, /EMAIL_NEWSLETTER_MIGRATION_REQUIRED/);
  assert.match(adminPanel, /Marketing email database updates are not installed/);
  assert.doesNotMatch(adminRoute, /databaseDetails|databaseHint|service_role|SUPABASE_SERVICE_ROLE_KEY/);
});
