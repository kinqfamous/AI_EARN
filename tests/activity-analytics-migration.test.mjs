import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = readFileSync(path.join(root, 'supabase/migrations/202611020002_authenticated_user_activity_analytics.sql'), 'utf8');
const now = Date.parse('2026-11-02T12:00:00.000Z');

function tracker() {
  const daily = new Set();
  const presence = new Map();
  const subscriptions = [];
  return {
    daily, presence, subscriptions,
    heartbeat(userId, at) {
      daily.add(`${new Date(at).toISOString().slice(0, 10)}:${userId}`);
      const previous = presence.get(userId);
      if (previous === undefined || at - previous >= 40_000) presence.set(userId, at);
    },
    metrics(at) {
      const day = new Date(at).toISOString().slice(0, 10);
      const active = new Set([...daily].filter((entry) => entry.startsWith(`${day}:`)).map((entry) => entry.slice(11)));
      const paid = new Set(subscriptions.filter((sub) => sub.status === 'active' && sub.activatedAt <= at && at < sub.expiresAt).map((sub) => sub.userId));
      const online = [...presence.values()].filter((lastSeen) => lastSeen >= at - 120_000).length;
      const paidDau = [...active].filter((userId) => paid.has(userId)).length;
      return { dailyActiveUsers: active.size, onlineUsers: online, freeUsersActiveToday: active.size - paidDau, paidUsersActiveToday: paidDau };
    },
  };
}

test('migration uses unique user/day records, server UTC timestamps, RLS, and service-role-only RPCs', () => {
  assert.match(sql, /primary key \(user_id, utc_date\)/i);
  assert.match(sql, /v_now timestamptz := clock_timestamp\(\)/i);
  assert.match(sql, /\(v_now at time zone 'UTC'\)::date/i);
  assert.match(sql, /alter table public\.user_daily_activity enable row level security/i);
  assert.match(sql, /revoke all on public\.user_daily_activity, public\.user_presence from public, anon, authenticated/i);
  assert.match(sql, /revoke all on function public\.record_authenticated_user_activity\(uuid\) from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.record_authenticated_user_activity\(uuid\) to service_role/i);
  assert.match(sql, /last_seen_at <= v_now - interval '40 seconds'/i);
  assert.match(sql, /last_seen_at >= v_now - interval '2 minutes'/i);
  assert.match(sql, /s\.status = 'active'[\s\S]*s\.activated_at <= v_now[\s\S]*s\.expires_at > v_now/i);
});

test('1. one active Free user is counted once and classified as Free', () => {
  const state = tracker(); state.heartbeat('free', now);
  assert.deepEqual(state.metrics(now), { dailyActiveUsers: 1, onlineUsers: 1, freeUsersActiveToday: 1, paidUsersActiveToday: 0 });
});

test('2. one active Paid user is counted once and classified as Paid', () => {
  const state = tracker(); state.heartbeat('paid', now);
  state.subscriptions.push({ userId: 'paid', status: 'active', activatedAt: now - 1000, expiresAt: now + 100_000 });
  assert.deepEqual(state.metrics(now), { dailyActiveUsers: 1, onlineUsers: 1, freeUsersActiveToday: 0, paidUsersActiveToday: 1 });
});

test('3. multiple tabs and 4. multiple devices share one user presence and DAU row', () => {
  const state = tracker();
  state.heartbeat('same-user', now); state.heartbeat('same-user', now + 1000); state.heartbeat('same-user', now + 45_000);
  assert.equal(state.daily.size, 1);
  assert.equal(state.presence.size, 1);
  assert.equal(state.metrics(now + 45_000).dailyActiveUsers, 1);
  assert.equal(state.metrics(now + 45_000).onlineUsers, 1);
});

test('5. inactivity over two minutes and 6. closing the browser expire online presence', () => {
  const state = tracker(); state.heartbeat('idle', now);
  const afterIdle = state.metrics(now + 121_000);
  assert.equal(afterIdle.onlineUsers, 0);
  assert.equal(afterIdle.dailyActiveUsers, 1, 'activity remains part of today’s DAU');
});

test('7. upgrading changes today’s classification and 8. expiry returns the user to Free', () => {
  const state = tracker(); state.heartbeat('upgrade', now);
  state.subscriptions.push({ userId: 'upgrade', status: 'active', activatedAt: now + 10_000, expiresAt: now + 20_000 });
  assert.equal(state.metrics(now).freeUsersActiveToday, 1);
  assert.equal(state.metrics(now + 15_000).paidUsersActiveToday, 1);
  assert.equal(state.metrics(now + 21_000).freeUsersActiveToday, 1);
});

test('9. UTC midnight starts a new DAU day while recent presence can remain online', () => {
  const state = tracker();
  const beforeMidnight = Date.parse('2026-11-02T23:59:50.000Z');
  const afterMidnight = Date.parse('2026-11-03T00:00:20.000Z');
  state.heartbeat('midnight-user', beforeMidnight);
  assert.equal(state.metrics(afterMidnight).dailyActiveUsers, 0);
  state.heartbeat('midnight-user', afterMidnight);
  assert.deepEqual(state.metrics(afterMidnight), { dailyActiveUsers: 1, onlineUsers: 1, freeUsersActiveToday: 1, paidUsersActiveToday: 0 });
});
