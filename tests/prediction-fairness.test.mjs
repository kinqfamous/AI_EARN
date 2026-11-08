import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { verifyRound } from '../src/lib/earn-more/verify.ts';
import { predictionOptions } from '../src/lib/earn-more/options.ts';
import { predictionLifecycle } from '../src/lib/earn-more/lifecycle.ts';
import { groupPredictionWinners } from '../src/lib/earn-more/results.ts';
import { PredictionNumberGrid } from '../src/components/PredictionNumberGrid.ts';

const seed = Buffer.from('0123456789abcdef'.repeat(4), 'hex');
const id = 'b93cc658-347f-4c32-a0af-f507c7a4c06c';
const idBytes = Buffer.from(id.replaceAll('-', ''), 'hex');
const sha = (bytes) => createHash('sha256').update(bytes).digest();
function fixture(min, max, seedBytes = seed) {
  const commitment = sha(Buffer.concat([seedBytes, idBytes])).toString('hex');
  const span = BigInt(max - min + 1), size = 1n << 256n, limit = size - size % span;
  for (let counter = 0; counter <= 10000; counter++) {
    const counterBytes = Buffer.alloc(4); counterBytes.writeInt32BE(counter);
    const sample = BigInt(`0x${sha(Buffer.concat([seedBytes, idBytes, counterBytes])).toString('hex')}`);
    if (sample < limit) return { id, seed_reveal: seedBytes.toString('hex'), seed_commitment: commitment, draw_counter: counter, winning_number: min + Number(sample % span), number_min: min, number_max: max };
  }
  throw new Error('No unbiased sample');
}
test('number button options come from the stored round, including legacy 0–9', () => {
  for (const count of [3, 5, 8, 10, 15]) assert.deepEqual(predictionOptions({ number_min: 1, number_max: count, number_options: count }), Array.from({ length: count }, (_, i) => i + 1));
  assert.deepEqual(predictionOptions({ number_min: 0, number_max: 9, number_options: 10 }), [0,1,2,3,4,5,6,7,8,9]);
  for (const count of [-1, 0, 1, 31, 1000]) assert.deepEqual(predictionOptions({ number_min: 1, number_max: count, number_options: count }), []);
  assert.deepEqual(predictionOptions({ number_min: 1, number_max: 5, number_options: 8 }), []);
});
test('round lifecycle labels delayed activation, entry closure, settlement, and completion accurately', () => {
  const opensAt = '2026-11-08T12:00:00.000Z', closesAt = '2026-11-08T13:00:00.000Z';
  assert.equal(predictionLifecycle({ status: 'scheduled', opens_at: opensAt, closes_at: closesAt }, Date.parse('2026-11-08T11:59:00Z')).countdownLabel, 'Opens in');
  const delayed = predictionLifecycle({ status: 'scheduled', opens_at: opensAt, closes_at: closesAt }, Date.parse('2026-11-08T12:01:00Z'));
  assert.equal(delayed.title, 'Opening delayed');
  assert.equal(delayed.countdownTarget, null);
  assert.equal(predictionLifecycle({ status: 'open', opens_at: opensAt, closes_at: closesAt }, Date.parse('2026-11-08T12:30:00Z')).canEnter, true);
  assert.equal(predictionLifecycle({ status: 'open', opens_at: opensAt, closes_at: closesAt }, Date.parse('2026-11-08T13:01:00Z')).title, 'Finalizing result');
  assert.equal(predictionLifecycle({ status: 'entries_closed', opens_at: opensAt, closes_at: closesAt }, Date.parse('2026-11-08T12:30:00Z')).countdownLabel, 'Results in');
  assert.equal(predictionLifecycle({ status: 'entries_closed', opens_at: opensAt, closes_at: closesAt }, Date.parse('2026-11-08T13:01:00Z')).statusLabel, 'Result pending');
  assert.equal(predictionLifecycle({ status: 'settling', opens_at: opensAt, closes_at: closesAt }, 0).title, 'Finalizing result');
  assert.equal(predictionLifecycle({ status: 'settlement_failed', opens_at: opensAt, closes_at: closesAt }, 0).statusLabel, 'Admin review required');
  assert.equal(predictionLifecycle({ status: 'completed', opens_at: opensAt, closes_at: closesAt, winning_number: 7 }, 0).title, 'Winning number: 7');
});
test('recent winner grouping combines repeat winning entries and masks usernames', () => {
  const rows = [
    { user_id: 'u1', amount: '9', claimed_at: '2026-11-08T13:01:00Z' },
    { user_id: 'u1', amount: '10', claimed_at: null },
    { user_id: 'u2', amount: '7', claimed_at: '2026-11-08T13:02:00Z' },
  ];
  assert.deepEqual(groupPredictionWinners(rows, new Map([['u1', 'PredictAlice'], ['u2', 'Bob']])), [
    { username: 'Pr***ce', amount: '19', status: 'Won' },
    { username: 'B***', amount: '7', status: 'Claimed' },
  ]);
  assert.deepEqual(groupPredictionWinners([], new Map()), []);
});
test('responsive number grid renders one selectable button per stored option', () => {
  for (const count of [3, 5, 8, 10, 15]) {
    const options = predictionOptions({ number_min: 1, number_max: count, number_options: count });
    const html = renderToStaticMarkup(createElement(PredictionNumberGrid, { options, selected: 1, onSelect: () => {} }));
    assert.deepEqual([...html.matchAll(/<button\b[^>]*>(\d+)<\/button>/g)].map((match) => Number(match[1])), options);
    assert.match(html, /class="earn-number selected"[^>]*aria-pressed="true"/);
  }
});
test('committed draw verifies across configured counts and legacy range', async () => {
  for (const count of [3, 5, 8, 10, 15]) assert.equal(await verifyRound(fixture(1, count)), true);
  assert.equal(await verifyRound(fixture(0, 9)), true);
});
test('the deterministic unbiased draw can select every permitted option', async () => {
  for (const count of [3, 5, 8, 10, 15]) {
    const seen = new Set();
    for (let index = 0; index < 1000 && seen.size < count; index++) {
      const round = fixture(1, count, sha(Buffer.from(`prediction-options-${count}-${index}`)));
      if (!seen.has(round.winning_number)) { assert.equal(await verifyRound(round), true); seen.add(round.winning_number); }
    }
    assert.equal(seen.size, count, `count ${count} omitted an option`);
  }
});
test('changed seed, commitment, counter, or result fails verification', async () => {
  const round = fixture(1, 10);
  assert.equal(await verifyRound({ ...round, seed_reveal: 'ff' + round.seed_reveal.slice(2) }), false);
  assert.equal(await verifyRound({ ...round, seed_commitment: 'ff' + round.seed_commitment.slice(2) }), false);
  assert.equal(await verifyRound({ ...round, draw_counter: round.draw_counter + 1 }), false);
  assert.equal(await verifyRound({ ...round, winning_number: round.winning_number % 10 + 1 }), false);
});
