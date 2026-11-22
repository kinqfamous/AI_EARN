import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateDiamondUsdc } from '../src/lib/redemption/estimate.ts';
import { calculateWithdrawalBreakdown, remainingDailyAllowance, canSubmitWithdrawal } from '../src/lib/withdrawals/math.ts';

test('diamond estimates use the supplied rate and preserve fractional and large values', () => {
  assert.equal(estimateDiamondUsdc('1250', 100), '≈ $12.50 USDC');
  assert.equal(estimateDiamondUsdc('1250', 250), '≈ $5.00 USDC');
  assert.equal(estimateDiamondUsdc('1.50', 100), '≈ $0.02 USDC');
  assert.equal(estimateDiamondUsdc('0.10', 100), '< $0.01 USDC');
  assert.equal(estimateDiamondUsdc('900719925474099312345', 100), '≈ $9,007,199,254,740,993,123.45 USDC');
  assert.equal(estimateDiamondUsdc('0', 100), '≈ $0.00 USDC');
  assert.equal(estimateDiamondUsdc('1200', null), null);
  assert.equal(estimateDiamondUsdc('1200', 0), null);
  assert.equal(estimateDiamondUsdc('pending', 100), null);
});

test('withdrawal preview deducts the fee in USDC and keeps the full Diamond amount', () => {
  const terms = { minWithdrawalDiamonds: 100n, maxDailyWithdrawalDiamonds: 2500n, diamondsPerUsdc: 125n, feeBps: 750, processingNoticeHours: 24 };
  assert.equal(remainingDailyAllowance(terms.maxDailyWithdrawalDiamonds, 1500n), 1000n);
  assert.deepEqual(calculateWithdrawalBreakdown(1000n, terms), {
    requestedDiamonds: 1000n, grossUsdcBaseUnits: 8_000_000n, feeUsdcBaseUnits: 600_000n, netUsdcBaseUnits: 7_400_000n,
  });
  const input = { requestedDiamonds: 1000n, availableDiamonds: 1250n, alreadySubmittedToday: 1500n, terms };
  assert.equal(canSubmitWithdrawal(input).allowed, true);
  assert.equal(canSubmitWithdrawal({ ...input, requestedDiamonds: 1001n }).reason, 'DAILY_LIMIT');
  assert.equal(canSubmitWithdrawal({ ...input, requestedDiamonds: 99n }).reason, 'BELOW_MINIMUM');
});
