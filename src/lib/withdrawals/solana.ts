import { Connection, PublicKey, type ParsedInstruction, type ParsedTransactionWithMeta } from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, getAccount, getAssociatedTokenAddressSync, getMint, TOKEN_PROGRAM_ID,
  TokenAccountNotFoundError, TokenInvalidAccountDataError,
  TokenInvalidAccountError, TokenInvalidAccountOwnerError,
} from '@solana/spl-token';

export const MAINNET_USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');

export type ValidatedDestination = Readonly<{
  wallet: string;
  tokenAccount: string;
}>;

/** Derive the recipient's native USDC ATA; it may be created as part of payout. */
export async function validateUsdcDestination(
  connection: Connection,
  address: string,
  payoutWalletAddress: string,
): Promise<ValidatedDestination> {
  const trimmed = address.trim();
  let owner: PublicKey;
  try { owner = new PublicKey(trimmed); }
  catch { throw new Error('Enter a valid Solana wallet address.'); }
  if (!PublicKey.isOnCurve(owner.toBytes())) throw new Error('Program addresses are not supported as withdrawal destinations.');
  if (owner.toBase58() !== trimmed) throw new Error('Enter a canonical Solana wallet address.');
  if (payoutWalletAddress && owner.toBase58() === payoutWalletAddress) throw new Error('The payout wallet cannot receive its own withdrawal.');
  const mint = await getMint(connection, MAINNET_USDC_MINT, 'finalized', TOKEN_PROGRAM_ID);
  if (mint.decimals !== 6) throw new Error('The configured USDC mint has unexpected decimals.');
  const tokenAccount = getAssociatedTokenAddressSync(MAINNET_USDC_MINT, owner, false, TOKEN_PROGRAM_ID);
  let account;
  try { account = await getAccount(connection, tokenAccount, 'finalized', TOKEN_PROGRAM_ID); }
  catch (error) {
    if (error instanceof TokenAccountNotFoundError) return { wallet: owner.toBase58(), tokenAccount: tokenAccount.toBase58() };
    if (error instanceof TokenInvalidAccountDataError || error instanceof TokenInvalidAccountError || error instanceof TokenInvalidAccountOwnerError) {
      throw new Error('The destination USDC account is incompatible.');
    }
    throw error;
  }
  if (!account.owner.equals(owner) || !account.mint.equals(MAINNET_USDC_MINT)) throw new Error('The destination USDC account is incompatible.');
  if (account.isFrozen) throw new Error('The destination USDC account is frozen.');
  return { wallet: owner.toBase58(), tokenAccount: tokenAccount.toBase58() };
}

export type ExpectedPayout = Readonly<{
  signature: string;
  sourceTokenAccount: string;
  destinationWallet: string;
  destinationTokenAccount: string;
  payoutAuthority: string;
  amountBaseUnits: bigint;
}>;

/** Inspect chain facts independently before authorizing a database burn. */
export function verifyFinalizedUsdcTransaction(transaction: ParsedTransactionWithMeta | null, expected: ExpectedPayout): boolean {
  if (!transaction?.meta || transaction.meta.err !== null || expected.amountBaseUnits <= 0n ||
    !transaction.transaction.signatures.includes(expected.signature)) return false;
  try {
    const expectedAta = getAssociatedTokenAddressSync(MAINNET_USDC_MINT, new PublicKey(expected.destinationWallet));
    if (expectedAta.toBase58() !== expected.destinationTokenAccount) return false;
  } catch { return false; }
  const accountKeys = transaction.transaction.message.accountKeys;
  const destinationIndex = accountKeys.findIndex((item) => item.pubkey.toBase58() === expected.destinationTokenAccount);
  if (destinationIndex < 0) return false;
  const before = transaction.meta.preTokenBalances?.find((item) => item.accountIndex === destinationIndex && item.mint === MAINNET_USDC_MINT.toBase58());
  const after = transaction.meta.postTokenBalances?.find((item) => item.accountIndex === destinationIndex && item.mint === MAINNET_USDC_MINT.toBase58());
  if (!after || (before && before.owner !== expected.destinationWallet) || after.owner !== expected.destinationWallet ||
      (before && before.uiTokenAmount.decimals !== 6) || after.uiTokenAmount.decimals !== 6) return false;
  if (
      BigInt(after.uiTokenAmount.amount) - BigInt(before?.uiTokenAmount.amount ?? '0') !== expected.amountBaseUnits) return false;
  const instructions = [
    ...transaction.transaction.message.instructions,
    ...(transaction.meta.innerInstructions ?? []).flatMap((group) => group.instructions),
  ];
  const createdAta = before !== undefined || instructions.some((instruction) => {
    if (instruction.programId.toBase58() !== ASSOCIATED_TOKEN_PROGRAM_ID.toBase58()) return false;
    const parsed = (instruction as ParsedInstruction).parsed as { type?: string; info?: Record<string, unknown> } | undefined;
    return ['create', 'createIdempotent'].includes(parsed?.type ?? '') &&
      parsed?.info?.account === expected.destinationTokenAccount &&
      parsed?.info?.wallet === expected.destinationWallet &&
      parsed?.info?.mint === MAINNET_USDC_MINT.toBase58();
  });
  if (!createdAta) return false;
  const checkedTransfer = instructions.some((instruction) => {
    const parsed = (instruction as ParsedInstruction).parsed as { type?: string; info?: Record<string, unknown> } | undefined;
    const info = parsed?.info;
    if (!info || parsed?.type !== 'transferChecked') return false;
    const tokenAmount = info.tokenAmount as { amount?: string; decimals?: number } | undefined;
    return info.source === expected.sourceTokenAccount &&
      info.destination === expected.destinationTokenAccount &&
      info.authority === expected.payoutAuthority &&
      info.mint === MAINNET_USDC_MINT.toBase58() &&
      tokenAmount?.amount === expected.amountBaseUnits.toString() && tokenAmount?.decimals === 6;
  });
  return checkedTransfer;
}

export async function isFinalizedPayout(connection: Connection, expected: ExpectedPayout): Promise<boolean> {
  const status = await connection.getSignatureStatuses([expected.signature], { searchTransactionHistory: true });
  if (status.value[0]?.confirmationStatus !== 'finalized' || status.value[0].err !== null) return false;
  const transaction = await connection.getParsedTransaction(expected.signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 });
  return verifyFinalizedUsdcTransaction(transaction, expected);
}

/** Verify a manually sent transfer before the admin endpoint burns reserved diamonds. */
export async function isFinalizedManualPayout(
  connection: Connection,
  signature: string,
  destinationWallet: string,
  destinationTokenAccount: string,
  amountBaseUnits: bigint,
): Promise<boolean> {
  if (amountBaseUnits <= 0n) return false;
  try {
    const wallet = new PublicKey(destinationWallet);
    const tokenAccount = getAssociatedTokenAddressSync(MAINNET_USDC_MINT, wallet, false, TOKEN_PROGRAM_ID);
    if (tokenAccount.toBase58() !== destinationTokenAccount) return false;
    const status = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
    if (status.value[0]?.confirmationStatus !== 'finalized' || status.value[0].err !== null) return false;
    const transaction = await connection.getParsedTransaction(signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 });
    if (!transaction?.meta || transaction.meta.err !== null || !transaction.transaction.signatures.includes(signature)) return false;
    const keys = transaction.transaction.message.accountKeys;
    const destinationIndex = keys.findIndex((item) => item.pubkey.toBase58() === destinationTokenAccount);
    if (destinationIndex < 0) return false;
    const before = transaction.meta.preTokenBalances?.find((item) => item.accountIndex === destinationIndex && item.mint === MAINNET_USDC_MINT.toBase58());
    const after = transaction.meta.postTokenBalances?.find((item) => item.accountIndex === destinationIndex && item.mint === MAINNET_USDC_MINT.toBase58());
    if (!after || (before && before.owner !== destinationWallet) || after.owner !== destinationWallet ||
        (before && before.uiTokenAmount.decimals !== 6) || after.uiTokenAmount.decimals !== 6 ||
        BigInt(after.uiTokenAmount.amount) - BigInt(before?.uiTokenAmount.amount ?? '0') !== amountBaseUnits) return false;
    const instructions = [
      ...transaction.transaction.message.instructions,
      ...(transaction.meta.innerInstructions ?? []).flatMap((group) => group.instructions),
    ];
    // A newly created ATA has no preTokenBalances entry; require the transaction
    // to create this exact native USDC ATA before accepting its post-state.
    if (!before && !instructions.some((instruction) => {
      if (!('programId' in instruction) || instruction.programId.toBase58() !== ASSOCIATED_TOKEN_PROGRAM_ID.toBase58()) return false;
      const parsed = (instruction as ParsedInstruction).parsed as { type?: string; info?: Record<string, unknown> } | undefined;
      return ['create', 'createIdempotent'].includes(parsed?.type ?? '') &&
        parsed?.info?.account === destinationTokenAccount && parsed?.info?.wallet === destinationWallet &&
        parsed?.info?.mint === MAINNET_USDC_MINT.toBase58();
    })) return false;
    return instructions.some((instruction) => {
      if (!('programId' in instruction) || instruction.programId.toBase58() !== TOKEN_PROGRAM_ID.toBase58()) return false;
      const parsed = (instruction as ParsedInstruction).parsed as { type?: string; info?: Record<string, unknown> } | undefined;
      const info = parsed?.info;
      const quantity = info?.tokenAmount as { amount?: string; decimals?: number } | undefined;
      return parsed?.type === 'transferChecked' && info?.destination === destinationTokenAccount &&
        info?.mint === MAINNET_USDC_MINT.toBase58() && quantity?.amount === amountBaseUnits.toString() && quantity.decimals === 6;
    });
  } catch { return false; }
}
