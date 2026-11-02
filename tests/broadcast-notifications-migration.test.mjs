import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/migrations/202611020001_broadcast_notifications.sql', import.meta.url), 'utf8');
const adminRoute = readFileSync(new URL('../src/app/api/admin/notifications/route.ts', import.meta.url), 'utf8');
const notificationRoute = readFileSync(new URL('../src/app/api/notifications/route.ts', import.meta.url), 'utf8');
const panel = readFileSync(new URL('../src/components/admin/AdminNotificationPanel.tsx', import.meta.url), 'utf8');

test('broadcast migration snapshots recipients and stores message content once', () => {
  assert.match(migration, /create table if not exists public\.broadcast_notifications/);
  assert.match(migration, /create table if not exists public\.broadcast_notification_recipients/);
  assert.match(migration, /primary key \(broadcast_id, user_id\)/);
  assert.match(migration, /audience as materialized \(select id from auth\.users\)/);
  assert.match(migration, /select v_id,audience\.id from audience/);
  assert.doesNotMatch(migration, /insert into public\.user_notifications\s*\(/i);
});

test('broadcast send is role-gated, idempotent, serialized, rate-limited, and audited', () => {
  assert.match(adminRoute, /isSuperAdmin\(context\)/);
  assert.match(adminRoute, /context\.aal2/);
  assert.match(migration, /unique \(created_by, idempotency_key\)/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /interval '5 minutes'/);
  assert.match(migration, /broadcast_notification_sent/);
  assert.match(migration, /p_expected_recipient_count<>v_count/);
});

test('notification feed exposes only snapshotted broadcasts and marks each recipient separately', () => {
  assert.match(notificationRoute, /broadcast_notification_recipients\?/);
  assert.match(notificationRoute, /user_id=eq\.\$\{userId\}/);
  assert.match(notificationRoute, /admin_mark_broadcast_notification_read/);
  assert.match(migration, /where user_id=p_user_id and broadcast_id=p_broadcast_id/);
});

test('admin UI offers private and broadcast modes and requires a recipient-count confirmation', () => {
  assert.match(panel, /Specific user/);
  assert.match(panel, /All registered users/);
  assert.match(panel, /Confirm broadcast/);
  assert.match(panel, /recipientCount/);
  assert.match(panel, /idempotencyKey/);
});
