import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateUsdcBaseUnits, formatUsdcBaseUnits, parseDiamondAmount } from '../src/lib/redemption/pricing.ts';
import { reserveDiamonds, releaseReservedDiamonds, burnReservedDiamonds, outstandingDiamonds } from '../src/lib/redemption/accounting.ts';
import { canSubmitWithdrawal, calculateWithdrawalBreakdown, remainingDailyAllowance } from '../src/lib/withdrawals/math.ts';
import { Keypair, PublicKey } from '@solana/web3.js';
import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { MAINNET_USDC_MINT, validateUsdcDestination, verifyFinalizedUsdcTransaction, isFinalizedManualPayout } from '../src/lib/withdrawals/solana.ts';

const terms = { minWithdrawalDiamonds: 100n, maxDailyWithdrawalDiamonds: 10_000n, feeBps: 1_000, diamondsPerUsdc: 100n, processingNoticeHours: 24 };

test('initial rate converts the specified examples in integer USDC base units', () => {
  for (const [diamonds, usdc] of [[100n, 1n], [500n, 5n], [1_000n, 10n], [5_000n, 50n], [10_000n, 100n]]) {
    assert.equal(calculateUsdcBaseUnits(diamonds, 100n), usdc * 1_000_000n);
  }
  assert.equal(formatUsdcBaseUnits(5_000_001n), '5.000001');
  assert.equal(parseDiamondAmount('500'), 500n);
  assert.equal(parseDiamondAmount('0'), null);
  assert.equal(parseDiamondAmount('1.5'), null);
});

test('a quote calculation keeps its accepted rate snapshot', () => {
  const quotedRate = 100n;
  const laterRate = 200n;
  const quotePayout = calculateUsdcBaseUnits(500n, quotedRate);
  assert.equal(quotePayout, 5_000_000n);
  assert.equal(calculateUsdcBaseUnits(500n, laterRate), 2_500_000n);
  assert.equal(quotePayout, 5_000_000n);
});

test('reservation holds diamonds without burning and rejects overdraws', () => {
  const start = { available: 1_000n, reserved: 0n, burned: 0n };
  const pending = reserveDiamonds(start, 500n);
  assert.deepEqual(pending, { available: 500n, reserved: 500n, burned: 0n });
  assert.throws(() => reserveDiamonds(pending, 501n), /Insufficient/);
  assert.deepEqual(releaseReservedDiamonds(pending, 500n), start);
});

test('successful payout burns once from reserved diamonds', () => {
  const pending = reserveDiamonds({ available: 1_000n, reserved: 0n, burned: 0n }, 500n);
  const completed = burnReservedDiamonds(pending, 500n);
  assert.deepEqual(completed, { available: 500n, reserved: 0n, burned: 500n });
  assert.throws(() => burnReservedDiamonds(completed, 500n), /Insufficient/);
});

test('supply accounting keeps reserved diamonds outstanding until burn', () => {
  assert.equal(outstandingDiamonds({ issued: 1_000n, burned: 0n, otherPermanentRetirements: 0n, reserved: 500n }), 1_000n);
  assert.equal(outstandingDiamonds({ issued: 1_000n, burned: 500n, otherPermanentRetirements: 0n, reserved: 0n }), 500n);
  assert.throws(() => outstandingDiamonds({ issued: 1_000n, burned: 1_001n, otherPermanentRetirements: 0n, reserved: 0n }), /Inconsistent/);
});

test('withdrawal math returns the required exact gross, fee, and net amounts', () => {
  for (const [diamonds, gross, fee, net] of [
    [100n, 1_000_000n, 100_000n, 900_000n],
    [500n, 5_000_000n, 500_000n, 4_500_000n],
    [1_000n, 10_000_000n, 1_000_000n, 9_000_000n],
    [5_000n, 50_000_000n, 5_000_000n, 45_000_000n],
    [10_000n, 100_000_000n, 10_000_000n, 90_000_000n],
  ]) assert.deepEqual(calculateWithdrawalBreakdown(diamonds, terms), {
    requestedDiamonds: diamonds, grossUsdcBaseUnits: gross, feeUsdcBaseUnits: fee, netUsdcBaseUnits: net,
  });
  assert.throws(() => calculateWithdrawalBreakdown(1n, { ...terms, feeBps: 10_000 }), /Invalid/);
});

test('minimum and accumulated UTC daily limits are checked against full requested diamonds', () => {
  assert.deepEqual(canSubmitWithdrawal({ requestedDiamonds: 99n, availableDiamonds: 500n, alreadySubmittedToday: 0n, terms }), { allowed: false, reason: 'BELOW_MINIMUM' });
  assert.equal(remainingDailyAllowance(10_000n, 4_000n + 3_000n + 3_000n), 0n);
  assert.deepEqual(canSubmitWithdrawal({ requestedDiamonds: 500n, availableDiamonds: 10_000n, alreadySubmittedToday: 10_000n, terms }), { allowed: false, reason: 'DAILY_LIMIT' });
  assert.equal(canSubmitWithdrawal({ requestedDiamonds: 3_000n, availableDiamonds: 10_000n, alreadySubmittedToday: 7_000n, terms }).allowed, true);
});

test('failed and refunded requests remain included in the caller-provided daily submitted total', () => {
  const allStatusesSubmitted = 9_950n;
  assert.deepEqual(canSubmitWithdrawal({ requestedDiamonds: 100n, availableDiamonds: 2_000n, alreadySubmittedToday: allStatusesSubmitted, terms }), { allowed: false, reason: 'DAILY_LIMIT' });
});

test('wallet validation rejects malformed and program-derived destinations before making RPC calls', async () => {
  const connection = {};
  await assert.rejects(validateUsdcDestination(connection, 'not-a-solana-address', ''), /valid Solana/);
  const program = Keypair.generate().publicKey;
  const [pda] = PublicKey.findProgramAddressSync([Buffer.from('recipient')], program);
  await assert.rejects(validateUsdcDestination(connection, pda.toBase58(), ''), /Program addresses/);
});

test('finalized payout verification requires the exact mint, ATA owner, amount, authority, and signature', () => {
  const payout = Keypair.generate().publicKey;
  const recipient = Keypair.generate().publicKey;
  const source = getAssociatedTokenAddressSync(MAINNET_USDC_MINT, payout).toBase58();
  const destination = getAssociatedTokenAddressSync(MAINNET_USDC_MINT, recipient).toBase58();
  const signature = 'validated-signature';
  const tx = {
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [{ pubkey: new PublicKey(source) }, { pubkey: new PublicKey(destination) }],
        instructions: [{ program: 'spl-token', parsed: { type: 'transferChecked', info: {
          source, destination, authority: payout.toBase58(), mint: MAINNET_USDC_MINT.toBase58(),
          tokenAmount: { amount: '9000000', decimals: 6 },
        } } }],
      },
    },
    meta: { err: null, preTokenBalances: [{ accountIndex: 1, mint: MAINNET_USDC_MINT.toBase58(), owner: recipient.toBase58(), uiTokenAmount: { amount: '1000000', decimals: 6 } }],
      postTokenBalances: [{ accountIndex: 1, mint: MAINNET_USDC_MINT.toBase58(), owner: recipient.toBase58(), uiTokenAmount: { amount: '10000000', decimals: 6 } }] },
  };
  const expected = { signature, sourceTokenAccount: source, destinationWallet: recipient.toBase58(), destinationTokenAccount: destination, payoutAuthority: payout.toBase58(), amountBaseUnits: 9_000_000n };
  assert.equal(verifyFinalizedUsdcTransaction(tx, expected), true);
  assert.equal(verifyFinalizedUsdcTransaction(tx, { ...expected, amountBaseUnits: 8_000_000n }), false);
  assert.equal(verifyFinalizedUsdcTransaction(tx, { ...expected, signature: 'other-signature' }), false);
});

test('manual payout accepts exact finalized transfer into an ATA created in the payout transaction', async () => {
  const recipient = Keypair.generate().publicKey;
  const sender = Keypair.generate().publicKey;
  const destination = getAssociatedTokenAddressSync(MAINNET_USDC_MINT, recipient).toBase58();
  const source = getAssociatedTokenAddressSync(MAINNET_USDC_MINT, sender).toBase58();
  const signature = Keypair.generate().publicKey.toBase58();
  const tx = {
    transaction: {
      signatures: [signature],
      message: { accountKeys: [{ pubkey: new PublicKey(destination) }], instructions: [
        { programId: ASSOCIATED_TOKEN_PROGRAM_ID, parsed: { type: 'createIdempotent', info: { account: destination, wallet: recipient.toBase58(), mint: MAINNET_USDC_MINT.toBase58() } } },
        { programId: new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), parsed: { type: 'transferChecked', info: { source, destination, mint: MAINNET_USDC_MINT.toBase58(), tokenAmount: { amount: '1234567', decimals: 6 } } } },
      ] },
    },
    meta: { err: null, preTokenBalances: [], postTokenBalances: [{ accountIndex: 0, mint: MAINNET_USDC_MINT.toBase58(), owner: recipient.toBase58(), uiTokenAmount: { amount: '1234567', decimals: 6 } }] },
  };
  const connection = {
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: 'finalized', err: null }] }),
    getParsedTransaction: async () => tx,
  };
  assert.equal(await isFinalizedManualPayout(connection, signature, recipient.toBase58(), destination, 1_234_567n), true);
  assert.equal(await isFinalizedManualPayout(connection, signature, recipient.toBase58(), destination, 1_234_568n), false);
});
