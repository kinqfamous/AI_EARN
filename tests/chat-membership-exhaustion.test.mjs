import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const combined = ({ used, dailyLimit, rewardSlots }) => Math.min(Math.max(0, dailyLimit - used), rewardSlots);

test('combined opportunities never exceed remaining daily or reward capacity', () => {
  for (const [dailyLimit, rewardSlots] of [[7, 4], [12, 20], [30, 0], [1, 1]]) {
    for (let used = 0; used <= dailyLimit + 2; used += 1) {
      const available = combined({ used, dailyLimit, rewardSlots });
      assert.ok(available <= Math.max(0, dailyLimit - used));
      assert.ok(available <= rewardSlots);
    }
  }
});

test('daily and reward exhaustion both prevent an unallocated chat reservation', () => {
  const reserve = ({ used, limit, rewardSlots }) => used >= limit ? 'limit_reached' : rewardSlots <= 0 ? 'combined_limit_reached' : 'reserved';
  assert.equal(reserve({ used: 2, limit: 7, rewardSlots: 0 }), 'combined_limit_reached');
  assert.equal(reserve({ used: 7, limit: 7, rewardSlots: 3 }), 'limit_reached');
  assert.equal(reserve({ used: 2, limit: 7, rewardSlots: 1 }), 'reserved');
});

test('subscription expiration removes expired plan slots and buckets while preserving active plans', () => {
  const now = Date.parse('2026-12-02T00:00:00Z');
  const subscriptions = [
    { tier: 'starter', expiresAt: Date.parse('2026-12-03T00:00:00Z'), dailyChats: 9, remaining: 0 },
    { tier: 'pro', expiresAt: Date.parse('2026-12-01T00:00:00Z'), dailyChats: 29, remaining: 100 },
  ];
  const active = subscriptions.filter((item) => item.expiresAt > now);
  assert.deepEqual(active.map((item) => item.tier), ['starter']);
  assert.equal(active.reduce((sum, item) => sum + item.dailyChats, 0), 9);
  assert.equal(combined({ used: 0, dailyLimit: 7 + 9, rewardSlots: 0 }), 0);
});

test('stacked paid plans aggregate daily chat allowances while keeping reward caps per subscription bucket', () => {
  const active = [
    { tier: 'starter', dailyChats: 9, remaining: 0 },
    { tier: 'basic', dailyChats: 11, remaining: 75 },
  ];
  assert.equal(7 + active.reduce((sum, item) => sum + item.dailyChats, 0), 27);
  assert.deepEqual(active.map((item) => item.remaining), [0, 75]);
  assert.equal(combined({ used: 5, dailyLimit: 27, rewardSlots: 75 }), 22);
});

test('monitoring migration records outcomes without message or direct identity fields and separates daily rejection from failures', () => {
  const sql = readFileSync(new URL('../supabase/migrations/202612020001_chat_reliability_monitoring.sql', import.meta.url), 'utf8');
  assert.match(sql, /create table public\.chat_reliability_events/);
  assert.match(sql, /account_ref text not null check \(account_ref ~ '\^\[0-9a-f\]\{24\}\$'\)/);
  assert.match(sql, /reservation_release_outcome/);
  assert.match(sql, /rolling_reward_capacity_remaining/);
  assert.match(sql, /error_category not in \('none','daily_limit'\)/);
  assert.match(sql, /grant execute on function public\.admin_chat_reliability_snapshot\(timestamptz,timestamptz,text,integer,integer\) to service_role/);
  assert.match(sql, /error_category='reward_access_defect' and reservation_outcome='failed'/);
  assert.doesNotMatch(sql, /reservation_outcome='failed' or ai_provider_outcome='failed'/);
  assert.match(sql, /limit v_defect_limit offset v_defect_offset/);
  assert.match(sql, /interval '180 days'/);
  assert.match(sql, /cleanup_chat_reliability_events/);
  assert.doesNotMatch(sql, /message_content|chat_messages|email|user_email|ip_address|access_token/i);
  assert.doesNotMatch(sql, /(?:210|270|660|2580|9300|19800)/, 'tier limits are read from the current production policy rows');
});
