import { Keypair, PublicKey, Transaction } from '@solana/web3.js';
import bs58 from 'bs58';
import {
  createTransferCheckedInstruction, getAccount, getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { recordCommittedMonitoringSignal } from '../src/lib/fraud/worker-signal.mjs';
import { MAINNET_USDC_MINT, isFinalizedPayout, validateUsdcDestination } from '../src/lib/withdrawals/solana.ts';
import { mainnetConnection, supabaseServiceRequest, withdrawalServerConfig } from '../src/lib/withdrawals/server.ts';

const config = withdrawalServerConfig();
if (!config.configured) {
  process.stderr.write('Withdrawal worker configuration is incomplete. No payout was attempted.\n');
  process.exit(1);
}
const connection = mainnetConnection(config);
const reviewSignals = new Set();

const rpc = (name, body) => supabaseServiceRequest(config, `rpc/${name}`, {
  method: 'POST', body: JSON.stringify(body),
});

function payoutSigner() {
  const encoded = process.env.SOLANA_PAYOUT_SIGNING_KEY;
  if (!encoded) throw new Error('Payout signer is not configured');
  let bytes;
  try { bytes = JSON.parse(encoded); }
  catch { throw new Error('Payout signer format is invalid'); }
  if (!Array.isArray(bytes) || bytes.length !== 64 || bytes.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
    throw new Error('Payout signer must be a 64-byte JSON array');
  }
  const signer = Keypair.fromSecretKey(Uint8Array.from(bytes));
  if (signer.publicKey.toBase58() !== config.payoutWallet) throw new Error('Payout signer does not match configured public wallet');
  return signer;
}

async function processApproved(item, signer) {
  const attemptId = await rpc('prepare_withdrawal_payout', { p_withdrawal_id: item.id });
  const attempts = await supabaseServiceRequest(config,
    `withdrawal_payout_attempts?select=id,status,transaction_signature&id=eq.${attemptId}`);
  if (attempts[0]?.status !== 'preparing') return;
  try {
    const destination = await validateUsdcDestination(connection, item.destinationWallet, config.payoutWallet);
    if (destination.tokenAccount !== item.destinationTokenAccount) throw new Error('Destination token account changed');
    const amount = BigInt(item.netUsdcBaseUnits);
    const source = getAssociatedTokenAddressSync(MAINNET_USDC_MINT, signer.publicKey);
    const sourceAccount = await getAccount(connection, source, 'finalized', TOKEN_PROGRAM_ID);
    if (!sourceAccount.owner.equals(signer.publicKey) || !sourceAccount.mint.equals(MAINNET_USDC_MINT)
      || sourceAccount.isFrozen || sourceAccount.amount < amount) throw new Error('Insufficient payout USDC liquidity');
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('finalized');
    const transaction = new Transaction({ feePayer: signer.publicKey, recentBlockhash: blockhash }).add(
      createTransferCheckedInstruction(source, MAINNET_USDC_MINT,
        new PublicKey(destination.tokenAccount), signer.publicKey, amount, 6),
    );
    const estimatedFee = await connection.getFeeForMessage(transaction.compileMessage(), 'finalized');
    const solBalance = await connection.getBalance(signer.publicKey, 'finalized');
    if (estimatedFee.value === null || solBalance < estimatedFee.value + 5_000) throw new Error('Insufficient SOL for network fees');
    transaction.sign(signer);
    // Solana signatures are base58 strings, persisted before the broadcast.
    const base58Signature = transaction.signatures[0]?.signature;
    if (!base58Signature) throw new Error('Transaction signing failed');
    const durableSignature = bs58.encode(base58Signature);
    const serialized = transaction.serialize();
    await rpc('record_signed_withdrawal_payout', {
      p_attempt_id: attemptId,
      p_signature: durableSignature,
      p_signed_transaction: `\\x${serialized.toString('hex')}`,
      p_last_valid_block_height: lastValidBlockHeight,
    });
    try { await connection.sendRawTransaction(serialized, { skipPreflight: false, maxRetries: 0 }); }
    catch {
      // A network error does not prove failure. Reconciliation uses the same
      // persisted signature and signed bytes; no new payout is created here.
      await rpc('record_withdrawal_payout_outcome', {
        p_attempt_id: attemptId, p_outcome: 'uncertain',
        p_verification: { reason: 'broadcast_result_uncertain', signature: durableSignature },
      });
      reviewSignals.add(item.id);
    }
  } catch (error) {
    // Known and terminal conditions can be placed into review. Transient RPC
    // failures leave the unsigned attempt preparing so the next run retries it.
    const message = error instanceof Error ? error.message : '';
    if (/Insufficient payout USDC|Insufficient SOL|Destination token account changed|native USDC token account|destination USDC account is (incompatible|frozen)/i.test(message)) {
      try {
        await rpc('fail_withdrawal_preparation', { p_attempt_id: attemptId, p_reason: 'Payout wallet or destination cannot safely receive this request' });
        reviewSignals.add(item.id);
      }
      catch { /* A persisted or concurrently updated attempt stays for reconciliation. */ }
    } else {
      process.stderr.write(`Unsigned payout preparation will retry: ${item.id}\n`);
    }
  }
}

async function reconcile(item, payoutAddress) {
  const expected = {
    signature: item.signature,
    sourceTokenAccount: getAssociatedTokenAddressSync(MAINNET_USDC_MINT, new PublicKey(payoutAddress)).toBase58(),
    destinationWallet: item.destinationWallet,
    destinationTokenAccount: item.destinationTokenAccount,
    payoutAuthority: payoutAddress,
    amountBaseUnits: BigInt(item.netUsdcBaseUnits),
  };
  const response = await connection.getSignatureStatuses([item.signature], { searchTransactionHistory: true });
  const status = response.value[0];
  if (!status) {
    const currentHeight = await connection.getBlockHeight('finalized');
    const lastValidHeight = Number(item.lastValidBlockHeight);
    if (item.signedTransactionHex && Number.isSafeInteger(lastValidHeight) && currentHeight <= lastValidHeight) {
      // Re-send only the byte-identical signed transaction with the same
      // signature, while its blockhash is still valid.
      await connection.sendRawTransaction(Buffer.from(item.signedTransactionHex, 'hex'), { skipPreflight: false, maxRetries: 0 }).catch(() => undefined);
    }
    return;
  }
  if (status.confirmationStatus !== 'finalized') return;
  if (status.err !== null) {
    await rpc('record_withdrawal_payout_outcome', {
      p_attempt_id: item.attemptId, p_outcome: 'failed_final',
      p_verification: { reason: 'finalized_transaction_error', signature: item.signature, slot: status.slot },
    });
    reviewSignals.add(item.withdrawalId);
    return;
  }
  if (!await isFinalizedPayout(connection, expected)) {
    await rpc('record_withdrawal_payout_outcome', {
      p_attempt_id: item.attemptId, p_outcome: 'uncertain',
      p_verification: { reason: 'finalized_transaction_did_not_match_payout', signature: item.signature, slot: status.slot },
    });
    reviewSignals.add(item.withdrawalId);
    return;
  }
  if (item.status !== 'verified_finalized') {
    await rpc('record_withdrawal_payout_outcome', {
      p_attempt_id: item.attemptId, p_outcome: 'verified_finalized',
      p_verification: {
        reason: 'finalized_exact_usdc_payout', network: 'mainnet-beta',
        signature: item.signature, slot: status.slot,
        mint: MAINNET_USDC_MINT.toBase58(),
        sourceTokenAccount: expected.sourceTokenAccount,
        destinationWallet: expected.destinationWallet,
        destinationTokenAccount: expected.destinationTokenAccount,
        amountBaseUnits: expected.amountBaseUnits.toString(),
      },
    });
  }
  await rpc('finalize_verified_withdrawal', { p_withdrawal_id: item.withdrawalId, p_attempt_id: item.attemptId });
}

async function run() {
  // Reconciliation runs even while new payouts are paused, so a finalized
  // payment can still be burned exactly once.
  const unresolved = await rpc('get_withdrawal_worker_batch', { p_kind: 'unresolved', p_limit: 25 });
  for (const item of unresolved) {
    try { await reconcile(item, config.payoutWallet); }
    catch { process.stderr.write(`Withdrawal reconciliation requires review: ${item.withdrawalId}\n`); }
  }
  const aged = await rpc('get_withdrawal_worker_batch', { p_kind: 'aged', p_limit: 100 });
  for (const item of aged) process.stderr.write(`Withdrawal requires processing attention: ${item.id} (${item.status})\n`);
  if (!config.payoutEmergencyEnabled) return;
  const settings = await supabaseServiceRequest(config,
    'withdrawal_settings?select=payout_execution_enabled&id=eq.1');
  if (settings[0]?.payout_execution_enabled !== true) return;
  const signer = payoutSigner();
  const approved = await rpc('get_withdrawal_worker_batch', { p_kind: 'approved', p_limit: 25 });
  for (const item of approved) await processApproved(item, signer);
}

run().finally(async () => {
  if (reviewSignals.size) {
    await recordCommittedMonitoringSignal(config.supabaseUrl, config.serviceKey, 'withdrawal_outcome', [...reviewSignals]);
  }
}).catch(() => {
  process.stderr.write('Withdrawal worker stopped; review configuration, RPC, and database state.\n');
  process.exitCode = 1;
});
