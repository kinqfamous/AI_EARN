import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/migrations/202611090002_admin_navigation_notifications.sql', import.meta.url), 'utf8');
const route = readFileSync(new URL('../src/app/api/admin/navigation-notifications/route.ts', import.meta.url), 'utf8');
const hook = readFileSync(new URL('../src/hooks/useAdminNavigationNotifications.ts', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/components/App.tsx', import.meta.url), 'utf8');
const page = readFileSync(new URL('../src/components/admin/ManagementPage.tsx', import.meta.url), 'utf8');
const badge = readFileSync(new URL('../src/components/admin/AdminNavBadge.tsx', import.meta.url), 'utf8');

test('only actionable source events create stable, idempotent notification records', () => {
  assert.match(migration, /unique \(category, event_key\)/);
  assert.match(migration, /on conflict \(category, event_key\) do nothing/i);
  assert.match(migration, /new\.status <> 'pending_review'/);
  assert.match(migration, /new\.status not in \('verified_awaiting_approval', 'manual_review'\)/);
  assert.match(migration, /new\.status <> 'pending'/);
  assert.match(migration, /new\.status <> 'settlement_failed'/);
  assert.match(migration, /after insert on public\.withdrawals/);
  assert.match(migration, /after insert on public\.crypto_payments/);
  assert.match(migration, /after insert on public\.payment_manual_review_submissions/);
  assert.match(migration, /after insert on public\.social_task_submissions/);
  assert.match(migration, /after update of status on public\.prediction_rounds/);
});

test('reads persist independently per admin and a mark operation cannot consume later events', () => {
  assert.match(migration, /primary key \(event_id, admin_user_id\)/);
  assert.match(migration, /r\.admin_user_id = p_actor_id/);
  assert.match(migration, /insert into public\.admin_notification_reads\(event_id, admin_user_id\)[\s\S]*?select e\.id, p_actor_id[\s\S]*?not exists \([\s\S]*?where r\.event_id = e\.id and r\.admin_user_id = p_actor_id[\s\S]*?on conflict \(event_id, admin_user_id\) do nothing/i);
  const markFunction = migration.split('create or replace function public.admin_mark_navigation_notifications_read')[1];
  assert.ok(markFunction);
  assert.doesNotMatch(markFunction, /update public\.(withdrawals|crypto_payments|payment_manual_review_submissions|social_task_submissions|prediction_rounds)/i);
});

test('notification storage and RPCs are inaccessible to browser roles', () => {
  assert.match(migration, /enable row level security/);
  assert.match(migration, /revoke all on public\.admin_notification_events, public\.admin_notification_reads from public, anon, authenticated/i);
  assert.match(migration, /grant execute on function public\.admin_navigation_notification_counts\(uuid\) to service_role/i);
  assert.match(migration, /grant execute on function public\.admin_mark_navigation_notifications_read\(uuid, text\) to service_role/i);
  assert.match(migration, /auth\.jwt\(\) ->> 'role'.*<> 'service_role'/);
  assert.match(route, /getManagementContext\(request\)/);
  assert.match(route, /NOTIFICATION_ACCESS_DENIED/);
  assert.match(route, /can_review/);
  assert.match(route, /role === 'super_admin'/);
});

test('both admin navigation layouts share one conservative, visibility-aware refresh state', () => {
  assert.match(hook, /60_000/);
  assert.match(hook, /document\.visibilityState === 'visible'/);
  assert.match(hook, /inFlightRef/);
  assert.match(hook, /method: 'POST'/);
  assert.match(app, /useAdminNavigationNotifications\(managementRole, pathname\)/);
  assert.match(app, /<AdminNavBadge href=\{href\} counts=\{adminNotificationCounts\}/);
  assert.match(app, /notificationCounts=\{adminNotificationCounts\}/);
  assert.match(page, /<AdminNavBadge href=\{href\} counts=\{notificationCounts\}/);
  assert.match(badge, /count > 99 \? '99\+' : count/);
});

test('the original admin overview remains the default and Operations Center is a separate page', () => {
  assert.match(page, /if \(path === '\/admin' \|\| path === '\/moderator'\) void loadOverview\(\)/);
  assert.match(page, /\{\(path === '\/admin' \|\| path === '\/moderator'\) && <>/);
  assert.match(page, /\{path === '\/admin\/operations-center' && role === 'super_admin' && <AdminOperationsCenterFrame\/>\}/);
  assert.match(page, /\['Operations Center', '\/admin\/operations-center'\]/);
  assert.match(app, /\['Operations Center', '\/admin\/operations-center'\]/);
});
