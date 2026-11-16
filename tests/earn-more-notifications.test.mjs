import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  countUnreadOpportunities,
  earnMoreNotificationStrategies,
  opportunityKey,
} from '../src/lib/earn-more/notifications.ts';

const opportunity = (itemId, contentVersion = '1') => ({ itemId, contentVersion });

test('activity-level strategy shows at most one unread item and new rounds are fresh', () => {
  const strategy = earnMoreNotificationStrategies.predict_number;
  assert.equal(countUnreadOpportunities(strategy, [], new Set()), 0);
  assert.equal(countUnreadOpportunities(strategy, [opportunity('round-a')], new Set()), 1);
  assert.equal(countUnreadOpportunities(strategy, [opportunity('round-a'), opportunity('round-b')], new Set()), 1);
  assert.equal(countUnreadOpportunities(strategy, [opportunity('round-a'), opportunity('round-b')], new Set([
    opportunityKey(opportunity('round-a')),
  ])), 1);
  assert.equal(countUnreadOpportunities(strategy, [opportunity('round-a')], new Set([
    opportunityKey(opportunity('round-a')),
  ])), 0);
  assert.equal(countUnreadOpportunities(strategy, [opportunity('round-b')], new Set([
    opportunityKey(opportunity('round-a')),
  ])), 1);
});

test('item-level strategy counts unread available task versions individually', () => {
  const strategy = earnMoreNotificationStrategies.sponsored_tasks;
  const tasks = ['a', 'b', 'c', 'd', 'e'].map((id) => opportunity(id));
  assert.equal(countUnreadOpportunities(strategy, tasks, new Set()), 5);
  const viewed = new Set(tasks.slice(0, 2).map(opportunityKey));
  assert.equal(countUnreadOpportunities(strategy, tasks, viewed), 3);
  viewed.add(opportunityKey(tasks[2]));
  assert.equal(countUnreadOpportunities(strategy, tasks, viewed), 2);
  assert.equal(countUnreadOpportunities(strategy, tasks.slice(0, 2), viewed), 0);
  assert.equal(countUnreadOpportunities(strategy, [...tasks, opportunity('f')], viewed), 3);
  assert.equal(countUnreadOpportunities(strategy, [opportunity('a', 'version-2')], viewed), 1);
  assert.equal(countUnreadOpportunities(strategy, [tasks[0], tasks[0]], new Set()), 1);
});

test('notification persistence is user-scoped, idempotent and only marks currently open rounds', async () => {
  const [sql, correctiveSql, route, page] = await Promise.all([
    readFile(new URL('../supabase/migrations/202611080003_earn_more_activity_notifications.sql', import.meta.url), 'utf8'),
    readFile(new URL('../supabase/migrations/202611080005_prediction_bounded_queries_and_scheduler_controls.sql', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/earn-more/notifications/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/EarnMorePage.tsx', import.meta.url), 'utf8'),
  ]);
  assert.match(sql, /primary key\s*\(user_id, activity_id, item_id, content_version\)/i);
  assert.match(sql, /enable row level security/i);
  assert.match(sql, /revoke all on public\.earn_more_activity_views from public, anon, authenticated/i);
  assert.match(sql, /grant select, insert on public\.earn_more_activity_views to service_role/i);
  assert.match(sql, /where r\.status = 'open'/i);
  assert.match(sql, /r\.opens_at <= statement_timestamp\(\)/i);
  assert.match(sql, /r\.closes_at > statement_timestamp\(\)/i);
  assert.match(sql, /r\.pool < r\.max_pool/i);
  assert.match(sql, /on conflict \(user_id, activity_id, item_id, content_version\) do nothing/i);
  assert.match(sql, /revoke all on function public\.earn_more_mark_prediction_viewed\(uuid\) from public, anon, authenticated/i);
  assert.match(correctiveSql, /p_round_ids uuid\[\]/);
  assert.match(route, /p_round_ids: body\.roundIds/);
  assert.match(page, /predictionActivityViewed\.current = roundId/);
  assert.match(page, /\.then\(\(\) => \{/);
  assert.match(page, /roundIds: \[roundId\]/);
});

test('dashboard dot and activity badges use the shared server summary; landing view does not mark read', async () => {
  const [hook, dashboard, landing, route] = await Promise.all([
    readFile(new URL('../src/lib/earn-more/useNotifications.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/App.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/EarnMorePage.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/earn-more/notifications/route.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(hook, /\/api\/earn-more\/notifications/);
  assert.match(hook, /focus/);
  assert.match(hook, /visibilitychange/);
  assert.match(dashboard, /earnMoreNotifications\.hasUnreadEarnMore/);
  assert.match(dashboard, /Earn More — new activities available/);
  assert.match(landing, /unreadCount/);
  assert.match(landing, /view !== 'game'/);
  assert.match(landing, /activityId: 'predict_number'/);
  const landingRenderer = landing.slice(landing.indexOf('const renderLanding ='), landing.indexOf('if (!data) return'));
  assert.doesNotMatch(landingRenderer, /method: 'PATCH'/);
  assert.match(route, /if \(!userId\).*AUTH_REQUIRED/s);
  assert.match(route, /p_user_id: userId/);
});
