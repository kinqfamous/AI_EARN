/** Pure payment checks. Call only with a transaction fetched from Solana RPC. */
export const OFFICIAL_SOLANA_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDC_DECIMALS = 6;

export type TokenBalance = {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string; decimals: number };
};

export type RpcTransaction = {
  slot: number;
  blockTime: number | null;
  transaction: { signatures: string[]; message: { accountKeys: Array<string | { pubkey: string }> } };
  meta: {
    err: unknown;
    loadedAddresses?: { writable: string[]; readonly: string[] } | null;
    preTokenBalances?: TokenBalance[] | null;
    postTokenBalances?: TokenBalance[] | null;
  } | null;
};

export type TransactionCheck =
  | { ok: true; amountBaseUnits: bigint; slot: number; blockTime: number | null }
  | { ok: false; reason: 'NOT_FINALIZED' | 'NOT_FOUND' | 'SIGNATURE_MISMATCH' | 'FAILED' | 'WRONG_MINT' | 'WRONG_DESTINATION' | 'INVALID_AMOUNT' };

/** Sum the net balance change for the configured recipient token account and mint. */
export function verifyUsdcReceipt(input: {
  transaction: RpcTransaction | null;
  expectedSignature: string;
  finalized: boolean;
  receivingTokenAccount: string;
  mint?: string;
}): TransactionCheck {
  if (!input.finalized) return { ok: false, reason: 'NOT_FINALIZED' };
  const tx = input.transaction;
  if (!tx?.meta) return { ok: false, reason: 'NOT_FOUND' };
  if (!tx.transaction.signatures.includes(input.expectedSignature)) return { ok: false, reason: 'SIGNATURE_MISMATCH' };
  if (tx.meta.err !== null) return { ok: false, reason: 'FAILED' };

  const mint = input.mint ?? OFFICIAL_SOLANA_USDC_MINT;
  const allBalances = [...(tx.meta.preTokenBalances ?? []), ...(tx.meta.postTokenBalances ?? [])];
  if (!allBalances.some((balance) => balance.mint === mint && balance.uiTokenAmount.decimals === USDC_DECIMALS)) {
    return { ok: false, reason: 'WRONG_MINT' };
  }

  const indexes = new Set(allBalances.filter((balance) => balance.mint === mint).map((balance) => balance.accountIndex));
  const staticKeys = tx.transaction.message.accountKeys.map((key) => typeof key === 'string' ? key : key.pubkey);
  const accountKeys = [...staticKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])];
  const matchingIndex = [...indexes].find((index) => accountKeys[index] === input.receivingTokenAccount);
  if (matchingIndex === undefined) return { ok: false, reason: 'WRONG_DESTINATION' };

  const deltaFor = (balances: TokenBalance[] | null | undefined) => balances
    ?.filter((balance) => balance.accountIndex === matchingIndex && balance.mint === mint)
    .reduce((sum, balance) => {
      if (balance.uiTokenAmount.decimals !== USDC_DECIMALS || !/^\d+$/.test(balance.uiTokenAmount.amount)) throw new Error('Invalid USDC token balance');
      return sum + BigInt(balance.uiTokenAmount.amount);
    }, 0n) ?? 0n;

  try {
    const amountBaseUnits = deltaFor(tx.meta.postTokenBalances) - deltaFor(tx.meta.preTokenBalances);
    if (amountBaseUnits <= 0n) return { ok: false, reason: 'INVALID_AMOUNT' };
    return { ok: true, amountBaseUnits, slot: tx.slot, blockTime: tx.blockTime };
  } catch {
    return { ok: false, reason: 'INVALID_AMOUNT' };
  }
}

export type PaymentIntentForMatch = {
  id: string;
  quotedAmountBaseUnits: bigint;
  createdAt: number;
  expiresAt: number;
};

/** Exact-amount attribution is only a correlation; ambiguity and late deposits go to review. */
export function matchPaymentIntent(
  amountBaseUnits: bigint,
  blockchainTime: number | null,
  detectedAt: number,
  intents: readonly PaymentIntentForMatch[],
): { status: 'VERIFIED_AWAITING_APPROVAL'; intentId: string } | { status: 'MANUAL_REVIEW'; reason: 'LATE' | 'AMBIGUOUS' | 'UNMATCHED' } {
  if (blockchainTime === null) return { status: 'MANUAL_REVIEW', reason: 'LATE' };
  const matches = intents.filter((intent) =>
    intent.quotedAmountBaseUnits === amountBaseUnits &&
    blockchainTime >= intent.createdAt &&
    blockchainTime <= intent.expiresAt &&
    detectedAt >= intent.createdAt,
  );
  if (matches.length > 1) return { status: 'MANUAL_REVIEW', reason: 'AMBIGUOUS' };
  if (matches.length === 0) {
    const wasLate = intents.some((intent) => intent.quotedAmountBaseUnits === amountBaseUnits && blockchainTime > intent.expiresAt);
    return { status: 'MANUAL_REVIEW', reason: wasLate ? 'LATE' : 'UNMATCHED' };
  }
  return { status: 'VERIFIED_AWAITING_APPROVAL', intentId: matches[0].id };
}
