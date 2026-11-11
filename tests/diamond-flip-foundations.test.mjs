import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { diamondFee, feePercent, percentToBps, quoteWager, withdrawalEligibleAt, countdownSeconds, effectiveLaunchState } from '../src/lib/diamond-flip/rules.ts';
import { verifyFlip } from '../src/lib/diamond-flip/verify.ts';

test('10% fees and 1.8x winning payout remain exact with large integer wagers', () => {
  for (const wager of [10n, 100n, 90071992547409910n]) {
    const quote = quoteWager(wager);
    assert.equal(quote.winningPayout * 10n, wager * 18n);
    assert.equal(quote.winningPayout + quote.winningFee, wager + quote.netWager);
    assert.equal(quote.losingFee + quote.losingPoolGain, wager);
  }
  for (const amount of [0n, -10n, 1n, 11n, 10]) assert.throws(() => quoteWager(amount), RangeError);
});

test('approved wager examples reconcile wins and losses exactly', () => {
  for (const wager of [10n, 20n, 50n, 100n]) {
    const q = quoteWager(wager);
    assert.equal(q.fee, wager / 10n);
    assert.equal(q.winningFee, q.losingFee);
    assert.equal(q.potentialPoolLoss, wager * 9n / 10n);
    assert.equal(wager + q.potentialPoolLoss, q.winningPayout + q.fee);
    assert.equal(wager, q.losingPoolGain + q.fee);
  }
});

test('configurable fees round down consistently and conserve both outcomes',()=>{
 for(const bps of [0n,1n,333n,1250n,2500n,4999n,5000n,9900n]) {
  for(const w of [10n,20n,30n,100n,1000000000000n]) {
   const q=quoteWager(w,bps);assert.equal(q.fee,w*bps/10000n);assert.ok(q.netWager>0n);
   assert.equal(w+q.netWager,q.winningPayout+q.fee);assert.equal(w,q.losingPoolGain+q.fee);
  }
 }
 assert.equal(diamondFee(100n,1000n),10n);assert.equal(diamondFee(6n,1000n),0n);assert.equal(diamondFee(101n,1250n),12n);
 assert.equal(diamondFee(100n,10000n),100n);
 for(const bps of [-1n,9901n,10000n])assert.throws(()=>quoteWager(10n,bps),RangeError);
 for(const bps of [-1n,10001n,NaN,1.5])assert.throws(()=>diamondFee(100n,bps),RangeError);
 assert.equal(percentToBps('12.50'),1250);assert.equal(percentToBps('0.01'),1);assert.equal(feePercent(1250),'12.50%');
 for(const value of ['NaN','Infinity','-1','1.001','100.01'])assert.throws(()=>percentToBps(value),RangeError);
 assert.throws(()=>percentToBps('100',9900),RangeError);
});

test('cooldown uses elapsed 24 UTC hours across date, year, and DST boundaries', () => {
  for (const requested of ['2026-12-31T23:59:59.999Z', '2026-03-29T00:30:00Z', '2028-02-29T20:00:00Z']) {
    const eligible = withdrawalEligibleAt(requested);
    assert.equal(Date.parse(eligible) - Date.parse(requested), 86400000);
    assert.equal(countdownSeconds(eligible, Date.parse(eligible) - 1), 1);
    assert.equal(countdownSeconds(eligible, Date.parse(eligible)), 0);
    assert.equal(countdownSeconds(eligible, Date.parse(eligible) + 10000), 0);
    assert.equal(withdrawalEligibleAt(requested), eligible);
  }
  for (const invalid of ['2026-02-30T00:00:00Z', '2026-11-10T12:00:00', 'invalid']) {
    assert.throws(() => withdrawalEligibleAt(invalid), RangeError);
  }
});

test('shared launch schedule is server-timed, readiness-gated and respects emergency pause', () => {
  const config = { state: 'coming_soon', launchAt: '2026-11-11T12:00:00Z' };
  const at = Date.parse(config.launchAt);
  assert.equal(effectiveLaunchState(config, true, at - 1), 'coming_soon');
  assert.equal(effectiveLaunchState(config, true, at), 'active');
  assert.equal(effectiveLaunchState(config, false, at), 'paused');
  assert.equal(effectiveLaunchState({ ...config, state: 'active', launchAt: null }, true, at - 100000), 'active');
  assert.equal(effectiveLaunchState({ ...config, state: 'paused' }, true, at), 'paused');
  assert.equal(effectiveLaunchState({ ...config, launchAt: null }, true, at), 'paused');
  assert.equal(effectiveLaunchState({ ...config, launchAt: 'invalid' }, true, at), 'paused');
  assert.equal(effectiveLaunchState(config, true, NaN), 'paused');
});

test('independent HMAC evidence verifies both outcomes and detects tampering', async () => {
  const serverSeed = '12'.repeat(32);
  const roundId = '12345678-1234-4123-8123-123456789abc';
  const commitment = createHash('sha256').update(Buffer.from(serverSeed, 'hex')).digest('hex');
  const outcomes = new Set();
  for (let n = 0; n < 32; n++) {
    const clientSeed = n.toString(16).padStart(64, '0');
    const digest = createHmac('sha256', Buffer.from(serverSeed, 'hex')).update(`diamond-flip:v1:${roundId}:${clientSeed}`).digest();
    const outcome = digest[0] & 1 ? 'tails' : 'heads';
    outcomes.add(outcome);
    const proof = { roundId, commitment, serverSeed, clientSeed, outcome };
    assert.equal(await verifyFlip(proof), true);
    assert.equal(await verifyFlip({ ...proof, outcome: outcome === 'heads' ? 'tails' : 'heads' }), false);
    assert.equal(await verifyFlip({ ...proof, commitment: '00'.repeat(32) }), false);
    assert.equal(await verifyFlip({ ...proof, roundId: 'bad' }), false);
  }
  assert.equal(outcomes.size, 2);
});
