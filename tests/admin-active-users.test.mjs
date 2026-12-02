import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/migrations/202611300001_admin_active_users.sql', import.meta.url), 'utf8');
const dashboard = readFileSync(new URL('../public/admin-operations-center/live.js', import.meta.url), 'utf8');
const route = readFileSync(new URL('../src/app/api/admin/active-users/route.ts', import.meta.url), 'utf8');

test('active user RPC enforces staff authorization, UTC metrics, distinct users and paginated safe activity rows', () => {
  assert.match(migration, /coalesce\(auth\.jwt\(\)->>'role',''\) <> 'service_role'/i);
  assert.match(migration, /admin_staff_roles[\s\S]*admin_user_is_restricted/i);
  assert.match(migration, /count\(distinct user_id\)/i);
  assert.match(migration, /utc_date between v_today-6 and v_today/i);
  assert.match(migration, /utc_date between v_today-29 and v_today/i);
  assert.match(migration, /last_seen_at desc nulls last/i);
  assert.match(migration, /interval '5 minutes'/i);
  assert.match(migration, /revoke all on function public\.admin_active_users\(uuid,text,text,text,integer,integer\) from public,anon,authenticated/i);
  assert.match(migration, /grant execute on function public\.admin_active_users\(uuid,text,text,text,integer,integer\) to service_role/i);
  assert.doesNotMatch(migration, /email|ip_address|user_agent/i);
});

test('endpoint passes only verified staff identity and validates supported page filters', () => {
  assert.match(route, /getManagementContext\(request\)/);
  assert.match(route, /p_actor_id: staff\.userId/);
  assert.match(route, /p_limit: 25, p_offset: page \* 25/);
  assert.match(route, /status: 400/);
});

test('dashboard displays recorded activity in UTC and distinguishes it from real-time presence', () => {
  assert.match(dashboard, /Last recorded authenticated activity/);
  assert.match(dashboard, /timeZone:'UTC'/);
  assert.match(dashboard, /not real-time presence/);
  assert.match(dashboard, /lastSeenAt/);
  const activePage = dashboard.match(/function activeUsersPage\(\)[\s\S]*?function loadActiveUsers/)[0];
  assert.doesNotMatch(activePage, /lastSignInAt/);
});
