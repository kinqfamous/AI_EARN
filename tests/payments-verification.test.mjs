import test from 'node:test';
import assert from 'node:assert/strict';
import { matchPaymentIntent, OFFICIAL_SOLANA_USDC_MINT, verifyUsdcReceipt } from '../src/lib/payments/verification.ts';

const signature = '5'.repeat(88);
const recipient = 'RecipientUsdcAta';
const baseBalance = (amount, mint = OFFICIAL_SOLANA_USDC_MINT, accountIndex = 1) => ({
  accountIndex, mint, owner: 'RecipientWallet', uiTokenAmount: { amount: String(amount), decimals: 6 },
});
const transaction = ({ pre = [], post = [baseBalance(5_000_000)], err = null, sig = signature, keys = ['sender', recipient] } = {}) => ({
  slot: 42,
  blockTime: 1_800_000_000,
  transaction: { signatures: [sig], message: { accountKeys: keys } },
  meta: { err, preTokenBalances: pre, postTokenBalances: post },
});
const verify = (tx = transaction(), finalized = true) => verifyUsdcReceipt({
  transaction: tx, expectedSignature: signature, finalized, receivingTokenAccount: recipient,
});
const intent = (id, amount, createdAt = 1_799_999_000, expiresAt = 1_800_003_000) => ({
  id, quotedAmountBaseUnits: BigInt(amount), createdAt, expiresAt,
});

test('accepts only an exact positive finalized USDC token balance increase', () => {
  assert.deepEqual(verify(), { ok: true, amountBaseUnits: 5_000_000n, slot: 42, blockTime: 1_800_000_000 });
  assert.deepEqual(verify(transaction({ pre: [baseBalance(2_000_000)], post: [baseBalance(7_000_137)] })), {
    ok: true, amountBaseUnits: 5_000_137n, slot: 42, blockTime: 1_800_000_000,
  });
});

test('rejects wrong mint and wrong destination token account', () => {
  assert.deepEqual(verify(transaction({ post: [baseBalance(5_000_000, 'WrongMint')] })), { ok: false, reason: 'WRONG_MINT' });
  assert.deepEqual(verify(transaction({ keys: ['sender', 'OtherAta'] })), { ok: false, reason: 'WRONG_DESTINATION' });
});

test('sums multiple balance entries for the receiving account as one net amount', () => {
  const tx = transaction({ post: [baseBalance(2_000_000), baseBalance(3_000_137)] });
  assert.equal(verify(tx).ok, true);
  assert.equal(verify(tx).ok && verify(tx).amountBaseUnits, 5_000_137n);
});

test('resolves recipient token accounts loaded through address lookup tables', () => {
  const tx = transaction({ post: [baseBalance(2_500_000, OFFICIAL_SOLANA_USDC_MINT, 2)], keys: ['sender', 'another-account'] });
  tx.meta.loadedAddresses = { writable: [recipient], readonly: [] };
  assert.deepEqual(verify(tx), { ok: true, amountBaseUnits: 2_500_000n, slot: 42, blockTime: 1_800_000_000 });
});

test('rejects malformed decimals, malformed amounts and a recipient without a token-balance entry', () => {
  const wrongDecimals = transaction({ post: [{ ...baseBalance(100), uiTokenAmount: { amount: '100', decimals: 9 } }] });
  assert.deepEqual(verify(wrongDecimals), { ok: false, reason: 'WRONG_MINT' });
  const malformedAmount = transaction({ post: [{ ...baseBalance(100), uiTokenAmount: { amount: '1.00', decimals: 6 } }] });
  assert.deepEqual(verify(malformedAmount), { ok: false, reason: 'INVALID_AMOUNT' });
  assert.deepEqual(verify(transaction({ post: [] })), { ok: false, reason: 'WRONG_MINT' });
});

test('rejects failed, unfinalized, missing, fake-signature, and non-positive transactions', () => {
  assert.deepEqual(verify(transaction({ err: { InstructionError: [0, 'Failed'] } })), { ok: false, reason: 'FAILED' });
  assert.deepEqual(verify(transaction(), false), { ok: false, reason: 'NOT_FINALIZED' });
  assert.deepEqual(verify(null), { ok: false, reason: 'NOT_FOUND' });
  assert.deepEqual(verify(transaction({ sig: 'different-signature' })), { ok: false, reason: 'SIGNATURE_MISMATCH' });
  assert.deepEqual(verify(transaction({ pre: [baseBalance(5_000_000)], post: [baseBalance(4_000_000)] })), { ok: false, reason: 'INVALID_AMOUNT' });
});

test('matches a single exact quote inside the blockchain-time window', () => {
  assert.deepEqual(matchPaymentIntent(5_000_137n, 1_800_000_000, 1_800_000_100, [intent('p1', 5_000_137)]), {
    status: 'VERIFIED_AWAITING_APPROVAL', intentId: 'p1',
  });
});

test('routes underpayment and overpayment to unmatched review', () => {
  const intents = [intent('p1', 5_000_137)];
  assert.deepEqual(matchPaymentIntent(5_000_136n, 1_800_000_000, 1_800_000_100, intents), { status: 'MANUAL_REVIEW', reason: 'UNMATCHED' });
  assert.deepEqual(matchPaymentIntent(5_000_138n, 1_800_000_000, 1_800_000_100, intents), { status: 'MANUAL_REVIEW', reason: 'UNMATCHED' });
});

test('routes late, ambiguous, and missing blockchain time to manual review', () => {
  assert.deepEqual(matchPaymentIntent(5_000_137n, 1_800_004_000, 1_800_004_200, [intent('p1', 5_000_137)]), { status: 'MANUAL_REVIEW', reason: 'LATE' });
  assert.deepEqual(matchPaymentIntent(5_000_137n, 1_800_000_000, 1_800_000_100, [intent('p1', 5_000_137), intent('p2', 5_000_137)]), { status: 'MANUAL_REVIEW', reason: 'AMBIGUOUS' });
  assert.deepEqual(matchPaymentIntent(5_000_137n, null, 1_800_000_100, [intent('p1', 5_000_137)]), { status: 'MANUAL_REVIEW', reason: 'LATE' });
});
