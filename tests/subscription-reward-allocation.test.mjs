import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRewardSchedule, nextRewardSlot } from '../src/lib/subscriptions/reward-allocation.ts';

const bucket = (key, kind, chats, diamonds, cap = diamonds) => ({
  key, kind, dailyChatSlots: chats, dailyDiamondBudget: diamonds, monthlyRemaining: cap,
});

test('single paid bucket distributions match approved incremental budgets', () => {
  const cases = [
    ['starter', 9, 9, { 1: 9 }], ['basic', 11, 22, { 2: 11 }],
    ['pro', 29, 86, { 2: 1, 3: 28 }], ['business', 78, 310, { 3: 2, 4: 76 }],
    ['elite', 132, 660, { 5: 132 }],
  ];
  for (const [id, chats, diamonds, expected] of cases) {
    const slots = buildRewardSchedule([bucket(id, 'paid', chats, diamonds)]);
    assert.equal(slots.length, chats);
    assert.equal(slots.reduce((sum, slot) => sum + slot.diamonds, 0), diamonds);
    assert.deepEqual(Object.fromEntries([...new Set(slots.map((slot) => slot.diamonds))]
      .sort((a, b) => a - b).map((value) => [value, slots.filter((slot) => slot.diamonds === value).length])), expected);
  }
});

test('Free and active paid buckets are interleaved without double-using a chat slot', () => {
  const slots = buildRewardSchedule([
    bucket('0-free', 'free', 10, 10), bucket('1-starter', 'paid', 9, 9), bucket('1-basic', 'paid', 11, 22),
  ]);
  assert.equal(slots.length, 30);
  assert.equal(slots.filter((slot) => slot.kind === 'free').length, 10);
  assert.equal(slots.filter((slot) => slot.bucketKey === '1-starter').length, 9);
  assert.equal(slots.filter((slot) => slot.bucketKey === '1-basic').length, 11);
  assert.equal(slots.reduce((sum, slot) => sum + slot.diamonds, 0), 41);
  assert.ok(slots.slice(0, 15).some((slot) => slot.kind === 'paid'));
  assert.ok(slots.slice(0, 15).some((slot) => slot.kind === 'free'));
});

test('slot selection honors daily and monthly remaining caps', () => {
  assert.deepEqual(nextRewardSlot([
    { ...bucket('free', 'free', 10, 10, 3), dailyEarned: 2, usedSlots: 2 },
    { ...bucket('pro', 'paid', 29, 86, 2), dailyEarned: 84, usedSlots: 28 },
  ]), { bucketKey: 'free', kind: 'free', ordinal: 3, diamonds: 1 });
  assert.equal(nextRewardSlot([{ ...bucket('pro', 'paid', 29, 86, 0), usedSlots: 0 }]), null);
});

test('same inputs produce identical deterministic schedules', () => {
  const input = [bucket('0-free', 'free', 10, 10), bucket('1-pro-b', 'paid', 29, 86), bucket('1-pro-a', 'paid', 29, 86)];
  assert.deepEqual(buildRewardSchedule(input), buildRewardSchedule(input));
});

test('invalid bucket values are rejected', () => {
  assert.throws(() => nextRewardSlot([bucket('bad', 'paid', -1, 2)]), RangeError);
});
